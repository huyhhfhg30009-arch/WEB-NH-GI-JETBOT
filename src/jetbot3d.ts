import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { JetBotTelemetry } from './types.ts';

export type CameraPreset = 'orbit' | 'front' | 'top' | 'follow';
export type ChassisFinish = 'nvidia' | 'obsidian' | 'titanium';

interface PartEntry {
  group: THREE.Object3D;
  basePos: THREE.Vector3;
  explodeOffset: THREE.Vector3;
  meshes: THREE.Mesh[];
}

// Pre-allocated scratch math objects to prevent GC allocations in the render loop
const _forwardVec = new THREE.Vector3();
const _targetCamPos = new THREE.Vector3();
const _targetLookAt = new THREE.Vector3();

export class JetBotSimulator3D {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private isSoftwareGl: boolean;
  private frameId = 0;
  private disposed = false;
  private clock = new THREE.Clock();

  private robotRoot = new THREE.Group();
  private leftWheelMesh?: THREE.Object3D;
  private rightWheelMesh?: THREE.Object3D;
  private frontCasterSwivel?: THREE.Object3D;
  private rearCasterSwivel?: THREE.Object3D;
  private coolingFanRotor?: THREE.Object3D;
  private lidarTurret?: THREE.Object3D;
  private lidarPulley?: THREE.Object3D;
  private rplidarAssemblyGroup?: THREE.Group;

  private chassisMeshes: THREE.Mesh[] = [];
  private parts = new Map<string, PartEntry>();

  private explodeTarget = 0;
  private explodeCurrent = 0;
  private selectedPartKey: string | null = null;
  private cameraPreset: CameraPreset = 'orbit';
  private activeCameraTransition = false;
  private autoTurntable = true;

  // ROS RPLIDAR A1 state
  private lidarAttached = true;
  private lidarSpinAngle = 0;
  private fanSpinAngle = 0;

  // Drive simulation state
  private keyState = {
    forward: false,
    backward: false,
    left: false,
    right: false,
  };
  private linearVel = 0;
  private angularVel = 0;
  private heading = 0;
  private wheelSpinL = 0;
  private wheelSpinR = 0;

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private lastRaycastTime = 0;

  private onTelemetryUpdate?: (telemetry: JetBotTelemetry) => void;
  private onPartSelect?: (partKey: string | null) => void;

  private resizeObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    options?: {
      initialExplode?: number;
      autoTurntable?: boolean;
      lidarAttached?: boolean;
      onTelemetryUpdate?: (telemetry: JetBotTelemetry) => void;
      onPartSelect?: (partKey: string | null) => void;
    },
  ) {
    this.container = container;
    this.explodeTarget = options?.initialExplode ?? 0;
    this.autoTurntable = options?.autoTurntable ?? true;
    this.lidarAttached = options?.lidarAttached ?? true;
    this.onTelemetryUpdate = options?.onTelemetryUpdate;
    this.onPartSelect = options?.onPartSelect;

    // 1. Detect software WebGL from GPU renderer string
    this.isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 260);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.42;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2),
    );
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.className = 'w-full h-full block outline-none';
    this.container.appendChild(this.renderer.domElement);

    // 2. Scene, Fog & Bright Studio Environment Map
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x243046);
    this.scene.fog = new THREE.FogExp2(0x243046, 0.024);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmremGenerator.fromScene(
      new RoomEnvironment(),
      0.04,
    ).texture;
    this.scene.environmentIntensity = 1.35;
    pmremGenerator.dispose();

    // 3. Camera & Damped OrbitControls
    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 60);
    this.camera.position.set(2.25, 1.55, 2.45);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.58, 0);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = Math.PI / 2 + 0.08;
    this.controls.minDistance = 1.05;
    this.controls.maxDistance = 8.5;

    this.controls.addEventListener('start', () => {
      this.activeCameraTransition = false;
      this.autoTurntable = false;
      if (this.cameraPreset === 'follow') {
        this.cameraPreset = 'orbit';
      }
    });

    // 4. Build Lighting, Ground Arena & Waveshare ROS JetBot 3D Hardware
    this.setupLighting();
    this.setupArenaFloor();
    this.buildWaveshareRosJetBot();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // 5. Event Listeners
    this.renderer.domElement.addEventListener(
      'pointerdown',
      this.handlePointerDown,
    );
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.startLoop();
  }

  private setupLighting() {
    // Bright studio hemisphere fill so black PCBs, RPLIDAR turret, and tires are clearly visible
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x64748b, 1.75);
    hemiLight.position.set(0, 10, 0);
    this.scene.add(hemiLight);

    // High-clarity studio key light
    const keyLight = new THREE.DirectionalLight(0xffffff, 3.1);
    keyLight.position.set(3.6, 6.0, 3.5);
    keyLight.castShadow = !this.isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    const d = 3.2;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 14;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    // Front-left fill light to illuminate dark heatsink fins, fan blades, and CSI camera lens
    const frontFillLight = new THREE.DirectionalLight(0xf1f5f9, 1.55);
    frontFillLight.position.set(-3.0, 3.4, 3.2);
    this.scene.add(frontFillLight);

    // Back rim light for crisp silhouette separation
    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.65);
    rimLight.position.set(-3.4, 2.8, -3.0);
    this.scene.add(rimLight);

    // Under-chassis bounce light so silver DC gearmotors & chrome swivel casters shine
    const underFillLight = new THREE.DirectionalLight(0xbef264, 1.15);
    underFillLight.position.set(0, -2.5, 2.2);
    this.scene.add(underFillLight);
  }

  private setupArenaFloor() {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, 512, 512);

      ctx.strokeStyle = 'rgba(226, 232, 240, 0.14)';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 512; i += 64) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, 512);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(512, i);
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(134, 209, 0, 0.38)';
      ctx.lineWidth = 2;
      ctx.strokeRect(0, 0, 512, 512);
    }

    const gridTexture = new THREE.CanvasTexture(canvas);
    gridTexture.colorSpace = THREE.SRGBColorSpace;
    gridTexture.wrapS = THREE.RepeatWrapping;
    gridTexture.wrapT = THREE.RepeatWrapping;
    gridTexture.repeat.set(14, 14);
    gridTexture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();

    const floorGeo = new THREE.PlaneGeometry(28, 28);
    const floorMat = new THREE.MeshStandardMaterial({
      map: gridTexture,
      roughness: 0.68,
      metalness: 0.15,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = 0;
    floorMesh.receiveShadow = true;
    this.scene.add(floorMesh);

    const trackGeo = new THREE.RingGeometry(2.15, 2.35, 64);
    const trackMat = new THREE.MeshStandardMaterial({
      color: 0x86d100,
      roughness: 0.35,
      metalness: 0.25,
      transparent: true,
      opacity: 0.45,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const trackRing = new THREE.Mesh(trackGeo, trackMat);
    trackRing.rotation.x = -Math.PI / 2;
    trackRing.position.y = 0.003;
    this.scene.add(trackRing);
  }

  private registerPart(
    key: string,
    group: THREE.Object3D,
    explodeOffset: THREE.Vector3,
  ) {
    const meshes: THREE.Mesh[] = [];
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = !this.isSoftwareGl;
        mesh.receiveShadow = !this.isSoftwareGl;
        mesh.userData.partKey = key;
        meshes.push(mesh);
      }
    });
    this.parts.set(key, {
      group,
      basePos: group.position.clone(),
      explodeOffset,
      meshes,
    });
    this.robotRoot.add(group);
  }

  private createTireTreadTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#14171f';
      ctx.fillRect(0, 0, 512, 128);
      ctx.fillStyle = '#262b38';
      for (let x = 0; x < 512; x += 32) {
        // Staggered off-road S-lug blocks matching the real tires in user's photos
        ctx.fillRect(x + 3, 6, 18, 34);
        ctx.fillRect(x + 12, 46, 18, 36);
        ctx.fillRect(x + 5, 88, 18, 34);
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(4, 1);
    return tex;
  }

  private createRibbonTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, 256, 512);

      // Subtle vertical conductor traces
      ctx.fillStyle = '#e2e8f0';
      for (let x = 16; x < 240; x += 14) {
        ctx.fillRect(x, 0, 6, 512);
      }

      // Blue stiffener tabs at both ends (seen in photos)
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(0, 0, 256, 48);
      ctx.fillRect(0, 464, 256, 48);

      // Printed AWM 20706 105C 60V VW-1 markings
      ctx.save();
      ctx.translate(65, 420);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = '#334155';
      ctx.font = 'bold 16px monospace';
      ctx.fillText('AWM 20706 105C 60V VW-1', 0, 0);
      ctx.fillText('AWM 20706 105C 60V VW-1', 0, 64);
      ctx.fillText('AWM 20706 105C 60V VW-1', 0, 128);
      ctx.restore();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createRplidarCapTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#11151f';
      ctx.fillRect(0, 0, 256, 256);

      // Inner recessed ring
      ctx.strokeStyle = '#06080d';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(128, 128, 66, 0, Math.PI * 2);
      ctx.stroke();

      // RPLIDAR embossed text
      ctx.fillStyle = '#334155';
      ctx.font = 'bold 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('RPLIDAR', 128, 128);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private buildWaveshareRosJetBot() {
    this.robotRoot.position.set(0, 0, 0);
    this.scene.add(this.robotRoot);

    // Radial contact shadow on floor beneath robot
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const sCtx = shadowCanvas.getContext('2d');
    if (sCtx) {
      const grad = sCtx.createRadialGradient(64, 64, 10, 64, 64, 62);
      grad.addColorStop(0, 'rgba(0,0,0,0.72)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      sCtx.fillStyle = grad;
      sCtx.fillRect(0, 0, 128, 128);
    }
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.75, 1.75),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.68,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.004;
    this.robotRoot.add(contactShadow);

    // Calibrated PBR Materials matching the 20 uploaded photos
    const greenAnodizedMat = new THREE.MeshPhysicalMaterial({
      color: 0x38a169, // Waveshare metallic lime-emerald anodized aluminum
      roughness: 0.36,
      metalness: 0.58,
      clearcoat: 0.28,
      clearcoatRoughness: 0.25,
    });
    const blueWheelRimMat = new THREE.MeshPhysicalMaterial({
      color: 0x0284c7, // Glossy anodized metallic blue 10-spoke rims
      roughness: 0.16,
      metalness: 0.88,
      clearcoat: 0.75,
      clearcoatRoughness: 0.12,
    });
    const tireTreadTex = this.createTireTreadTexture();
    const tireRubberMat = new THREE.MeshStandardMaterial({
      color: 0x181b22,
      map: tireTreadTex,
      bumpMap: tireTreadTex,
      bumpScale: 0.015,
      roughness: 0.85,
      metalness: 0.06,
    });
    const silverMotorMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.24,
      metalness: 0.88,
    });
    const chromeSteelMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.12,
      metalness: 0.94,
    });
    const casterRollerMat = new THREE.MeshStandardMaterial({
      color: 0x57534e, // Semi-translucent gray/brown polyurethane caster wheel
      roughness: 0.55,
      metalness: 0.1,
    });
    const brassStandoffMat = new THREE.MeshStandardMaterial({
      color: 0xd97706, // Hexagonal brass standoffs & couplings
      roughness: 0.24,
      metalness: 0.9,
    });
    const blackPcbMat = new THREE.MeshStandardMaterial({
      color: 0x111827, // Matte black Waveshare expansion & Jetson PCB
      roughness: 0.42,
      metalness: 0.35,
    });
    const darkAnodizedMat = new THREE.MeshStandardMaterial({
      color: 0x161b26, // Black heatsink, fan frame, and RPLIDAR bridge
      roughness: 0.34,
      metalness: 0.65,
    });
    const lidarHousingMat = new THREE.MeshStandardMaterial({
      color: 0x141821, // Matte black polymer/alloy RPLIDAR A1 turret
      roughness: 0.45,
      metalness: 0.28,
    });

    // =========================================================================
    // PART 1: CIRCULAR GREEN ANODIZED BASE PLATE & 2 SWIVEL CASTERS ('chassis')
    // =========================================================================
    const chassisGroup = new THREE.Group();
    chassisGroup.position.set(0, 0.30, 0);

    // Circular disc shape with left & right rectangular wheel cutouts (matching top/bottom photos)
    const baseRadius = 0.72;
    const cutoutInnerX = 0.37;
    const cutoutHalfZ = 0.305;
    const zTop = Math.sqrt(
      Math.max(0.01, baseRadius * baseRadius - cutoutInnerX * cutoutInnerX),
    );
    const a1 = Math.atan2(cutoutHalfZ, zTop);
    const a2 = Math.atan2(zTop, cutoutHalfZ);

    const discShape = new THREE.Shape();
    // Front arc
    discShape.absarc(0, 0, baseRadius, a1, Math.PI - a1, false);
    // Left wheel rectangular notch
    discShape.lineTo(-cutoutInnerX, cutoutHalfZ);
    discShape.lineTo(-cutoutInnerX, -cutoutHalfZ);
    // Rear arc
    discShape.absarc(0, 0, baseRadius, Math.PI + a1, 2 * Math.PI - a1, false);
    // Right wheel rectangular notch
    discShape.lineTo(cutoutInnerX, -cutoutHalfZ);
    discShape.lineTo(cutoutInnerX, cutoutHalfZ);
    discShape.closePath();

    // Two rectangular wire pass-through slots in the center of the circular plate
    const leftSlot = new THREE.Path();
    leftSlot.moveTo(-0.18, -0.14);
    leftSlot.lineTo(-0.045, -0.14);
    leftSlot.lineTo(-0.045, 0.14);
    leftSlot.lineTo(-0.18, 0.14);
    leftSlot.closePath();
    discShape.holes.push(leftSlot);

    const rightSlot = new THREE.Path();
    rightSlot.moveTo(0.045, -0.14);
    rightSlot.lineTo(0.18, -0.14);
    rightSlot.lineTo(0.18, 0.14);
    rightSlot.lineTo(0.045, 0.14);
    rightSlot.closePath();
    discShape.holes.push(rightSlot);

    const plateGeo = new THREE.ExtrudeGeometry(discShape, {
      depth: 0.022,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.004,
      bevelSegments: 2,
      curveSegments: 48,
    });
    plateGeo.rotateX(Math.PI / 2);
    const greenDiscMesh = new THREE.Mesh(plateGeo, greenAnodizedMat);
    greenDiscMesh.position.y = 0.011;
    chassisGroup.add(greenDiscMesh);
    this.chassisMeshes.push(greenDiscMesh);

    // Silver M3 button-head screw heads across top of the green base plate
    const screwGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.008, 12);
    const screwPositions: [number, number][] = [
      [-0.31, 0.18],
      [-0.31, -0.18],
      [0.31, 0.18],
      [0.31, -0.18],
      [-0.11, 0.44],
      [0.11, 0.44],
      [-0.11, -0.44],
      [0.11, -0.44],
    ];
    for (const [sx, sz] of screwPositions) {
      const screw = new THREE.Mesh(screwGeo, chromeSteelMat);
      screw.position.set(sx, 0.016, sz);
      chassisGroup.add(screw);
    }

    // Helper to build the Front & Rear Underneath Swivel Caster Wheels (from photos 1, 3, 9)
    const createSwivelCaster = (zOffset: number) => {
      const casterRoot = new THREE.Group();
      casterRoot.position.set(0, -0.012, zOffset);

      // 4 short brass hex standoffs between green base plate and caster plate
      const cStandoffs: [number, number][] = [
        [-0.085, -0.07],
        [0.085, -0.07],
        [-0.085, 0.07],
        [0.085, 0.07],
      ];
      for (const [cx, cz] of cStandoffs) {
        const post = new THREE.Mesh(
          new THREE.CylinderGeometry(0.016, 0.016, 0.042, 6),
          brassStandoffMat,
        );
        post.position.set(cx, -0.021, cz);
        casterRoot.add(post);
      }

      // Square chrome steel caster mounting plate
      const topPlate = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.012, 0.19),
        chromeSteelMat,
      );
      topPlate.position.y = -0.048;
      casterRoot.add(topPlate);

      // Swivel fork assembly
      const swivelGroup = new THREE.Group();
      swivelGroup.position.y = -0.055;

      const swivelRing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.068, 0.068, 0.016, 20),
        chromeSteelMat,
      );
      swivelGroup.add(swivelRing);

      // Left & right curved chrome fork legs
      const forkLegGeo = new THREE.BoxGeometry(0.014, 0.135, 0.065);
      const leftFork = new THREE.Mesh(forkLegGeo, chromeSteelMat);
      leftFork.position.set(-0.052, -0.065, -0.025);
      leftFork.rotation.x = 0.22;
      const rightFork = leftFork.clone();
      rightFork.position.x = 0.052;
      swivelGroup.add(leftFork, rightFork);

      // Gray/brown polyurethane caster roller wheel
      const rollerGeo = new THREE.CylinderGeometry(0.082, 0.082, 0.072, 24);
      rollerGeo.rotateZ(Math.PI / 2);
      const roller = new THREE.Mesh(rollerGeo, casterRollerMat);
      roller.position.set(0, -0.125, -0.038);
      swivelGroup.add(roller);

      // Chrome axle bolt & nut through the caster roller
      const axleGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.135, 12);
      axleGeo.rotateZ(Math.PI / 2);
      const axle = new THREE.Mesh(axleGeo, chromeSteelMat);
      axle.position.set(0, -0.125, -0.038);
      swivelGroup.add(axle);

      casterRoot.add(swivelGroup);
      return { casterRoot, swivelGroup };
    };

    const frontCaster = createSwivelCaster(0.49);
    const rearCaster = createSwivelCaster(-0.49);
    this.frontCasterSwivel = frontCaster.swivelGroup;
    this.rearCasterSwivel = rearCaster.swivelGroup;
    chassisGroup.add(frontCaster.casterRoot, rearCaster.casterRoot);

    this.registerPart('chassis', chassisGroup, new THREE.Vector3(0, -0.18, 0));

    // =========================================================================
    // PART 2: METALLIC BLUE 10-SPOKE WHEELS & UNDERNEATH DC GEARMOTORS ('wheels')
    // =========================================================================
    const wheelsGroup = new THREE.Group();
    wheelsGroup.position.set(0, 0.30, 0);

    // Underneath Inward-Facing Silver Cylindrical 37GB DC Gearmotors + Green L-Brackets
    const createUnderMotor = (side: number) => {
      const mGroup = new THREE.Group();
      // Green Anodized L-Bracket bolted under the wheel cutout edge
      const verticalFlange = new THREE.Mesh(
        new THREE.BoxGeometry(0.016, 0.22, 0.24),
        greenAnodizedMat,
      );
      verticalFlange.position.set(side * 0.355, -0.115, 0);
      this.chassisMeshes.push(verticalFlange);

      const topFlange = new THREE.Mesh(
        new THREE.BoxGeometry(0.07, 0.014, 0.24),
        greenAnodizedMat,
      );
      topFlange.position.set(side * 0.32, -0.012, 0);
      this.chassisMeshes.push(topFlange);
      mGroup.add(verticalFlange, topFlange);

      // Silver cylindrical gearbox + motor body pointing inward toward center
      const motorBodyGeo = new THREE.CylinderGeometry(0.098, 0.098, 0.28, 28);
      motorBodyGeo.rotateZ(Math.PI / 2);
      const motorBody = new THREE.Mesh(motorBodyGeo, silverMotorMat);
      motorBody.position.set(side * 0.205, -0.12, 0);
      mGroup.add(motorBody);

      // Black magnetic encoder rear cap near x = ±0.05
      const encoderCapGeo = new THREE.CylinderGeometry(0.092, 0.092, 0.045, 24);
      encoderCapGeo.rotateZ(Math.PI / 2);
      const encoderCap = new THREE.Mesh(encoderCapGeo, blackPcbMat);
      encoderCap.position.set(side * 0.045, -0.12, 0);
      mGroup.add(encoderCap);

      // White 6-pin JST connector block on the motor encoder + wire bundle routing up through center slot
      const jstConnector = new THREE.Mesh(
        new THREE.BoxGeometry(0.025, 0.045, 0.065),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 }),
      );
      jstConnector.position.set(side * 0.055, -0.11, 0.075);
      mGroup.add(jstConnector);

      const wireCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.055, -0.10, 0.085),
        new THREE.Vector3(side * 0.09, -0.02, 0.07),
        new THREE.Vector3(side * 0.11, 0.16, 0.02),
      ]);
      const wireHarness = new THREE.Mesh(
        new THREE.TubeGeometry(wireCurve, 12, 0.014, 6, false),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.5 }),
      );
      mGroup.add(wireHarness);

      // Brass hexagonal shaft coupling connecting motor shaft to wheel
      const couplingGeo = new THREE.CylinderGeometry(0.042, 0.042, 0.14, 6);
      couplingGeo.rotateZ(Math.PI / 2);
      const coupling = new THREE.Mesh(couplingGeo, brassStandoffMat);
      coupling.position.set(side * 0.42, -0.12, 0);
      mGroup.add(coupling);

      return mGroup;
    };

    wheelsGroup.add(createUnderMotor(-1), createUnderMotor(1));

    // Metallic Blue 10-Spoke Wheels with Deep Off-Road Rubber Tires
    const createBlueSpokeWheel = (side: number) => {
      // Positioned at the motor shaft height (y = -0.02 relative to wheelsGroup at 0.30 => y = 0.28, radius = 0.28)
      const wGroup = new THREE.Group();
      wGroup.position.set(side * 0.535, -0.02, 0);

      // Outer deep-tread rubber tire
      const tireOuterGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.155, 36);
      tireOuterGeo.rotateZ(Math.PI / 2);
      const tireMesh = new THREE.Mesh(tireOuterGeo, tireRubberMat);
      wGroup.add(tireMesh);

      // 3D Raised Shoulder Lug Blocks around the tire perimeter for authentic off-road silhouette
      const lugCount = 24;
      const lugGeo = new THREE.BoxGeometry(0.16, 0.018, 0.032);
      for (let i = 0; i < lugCount; i++) {
        const angle = (i / lugCount) * Math.PI * 2;
        const lug = new THREE.Mesh(lugGeo, tireRubberMat);
        lug.position.set(0, Math.cos(angle) * 0.278, Math.sin(angle) * 0.278);
        lug.rotation.x = -angle;
        wGroup.add(lug);
      }

      // Glossy Anodized Metallic Blue Outer Rim Lip
      const rimLipGeo = new THREE.TorusGeometry(0.205, 0.016, 12, 36);
      rimLipGeo.rotateY(Math.PI / 2);
      const outerLip = new THREE.Mesh(rimLipGeo, blueWheelRimMat);
      outerLip.position.x = side * 0.072;
      wGroup.add(outerLip);

      // Inner dark barrel inside the rim
      const innerBarrelGeo = new THREE.CylinderGeometry(0.198, 0.198, 0.14, 32);
      innerBarrelGeo.rotateZ(Math.PI / 2);
      const innerBarrel = new THREE.Mesh(innerBarrelGeo, blackPcbMat);
      wGroup.add(innerBarrel);

      // Central recessed blue hub
      const centerHubGeo = new THREE.CylinderGeometry(0.062, 0.062, 0.13, 20);
      centerHubGeo.rotateZ(Math.PI / 2);
      const centerHub = new THREE.Mesh(centerHubGeo, blueWheelRimMat);
      wGroup.add(centerHub);

      // Silver M4 hex bolt head in the center of the blue wheel hub
      const hubBoltGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.148, 6);
      hubBoltGeo.rotateZ(Math.PI / 2);
      const hubBolt = new THREE.Mesh(hubBoltGeo, chromeSteelMat);
      wGroup.add(hubBolt);

      // 10-Spoke Metallic Blue Split-Star Pattern (5 pairs of angled twin spokes)
      const spokeGeo = new THREE.BoxGeometry(0.016, 0.155, 0.018);
      for (let p = 0; p < 5; p++) {
        const baseAngle = (p * Math.PI * 2) / 5;
        for (const offset of [-0.17, 0.17]) {
          const angle = baseAngle + offset;
          const spoke = new THREE.Mesh(spokeGeo, blueWheelRimMat);
          const rMid = 0.128;
          spoke.position.set(
            side * 0.062,
            Math.cos(angle) * rMid,
            Math.sin(angle) * rMid,
          );
          spoke.rotation.x = -angle;
          spoke.rotation.z = side * -0.12; // Concave dish angle toward center hub
          wGroup.add(spoke);
        }
      }

      return wGroup;
    };

    this.leftWheelMesh = createBlueSpokeWheel(-1);
    this.rightWheelMesh = createBlueSpokeWheel(1);
    wheelsGroup.add(this.leftWheelMesh, this.rightWheelMesh);

    this.registerPart('wheels', wheelsGroup, new THREE.Vector3(0, -0.25, 0.22));

    // =========================================================================
    // PART 3: WAVESHARE EXPANSION BOARD, 18650 BATTERY BOX & 2 WHIP ANTENNAS ('batteryPack')
    // =========================================================================
    const batteryGroup = new THREE.Group();
    batteryGroup.position.set(0, 0.50, -0.04);

    // 4 Lower Brass Hex Standoffs connecting green base plate (y=0.31) to expansion board (y=0.50)
    const boardCorners: [number, number][] = [
      [-0.31, -0.35],
      [0.31, -0.35],
      [-0.31, 0.35],
      [0.31, 0.35],
    ];
    for (const [bx, bz] of boardCorners) {
      const standoff = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 0.19, 6),
        brassStandoffMat,
      );
      standoff.position.set(bx, -0.095, bz);
      batteryGroup.add(standoff);
    }

    // Black 3-Cell 18650 Battery Holder Box suspended under the expansion board
    const batteryBox = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.135, 0.62),
      new THREE.MeshStandardMaterial({
        color: 0x0f141c,
        roughness: 0.55,
        metalness: 0.2,
      }),
    );
    batteryBox.position.set(0, -0.09, -0.02);
    batteryGroup.add(batteryBox);

    // Cylindrical 18650 cell contours visible inside the holder
    const cellGeo = new THREE.CylinderGeometry(0.058, 0.058, 0.58, 16);
    cellGeo.rotateZ(Math.PI / 2);
    for (const cz of [-0.18, 0, 0.18]) {
      const cell = new THREE.Mesh(
        cellGeo,
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4 }),
      );
      cell.position.set(0, -0.09, cz - 0.02);
      batteryGroup.add(cell);
    }

    // Matte Black Waveshare JetBot Expansion Board PCB
    const expPcb = new THREE.Mesh(
      new THREE.BoxGeometry(0.74, 0.022, 0.84),
      blackPcbMat,
    );
    expPcb.position.set(0, 0, 0);
    batteryGroup.add(expPcb);

    // Green 4-pin power terminal block at front-right underside (visible in photo 1)
    const greenTerminal = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.055, 0.09),
      new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.4 }),
    );
    greenTerminal.position.set(0.24, -0.03, 0.26);
    batteryGroup.add(greenTerminal);

    // 12.6V DC Power Barrel Jack on front-left of expansion board
    const dcJack = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.075, 0.13),
      darkAnodizedMat,
    );
    dcJack.position.set(-0.31, 0.045, 0.33);
    batteryGroup.add(dcJack);

    // Rear ON/OFF toggle switch & BOOT/RESET buttons (seen in top photo 2)
    const onOffSwitch = new THREE.Mesh(
      new THREE.BoxGeometry(0.09, 0.04, 0.045),
      chromeSteelMat,
    );
    onOffSwitch.position.set(-0.18, 0.03, -0.38);
    batteryGroup.add(onOffSwitch);

    for (const bz of [-0.24, -0.32]) {
      const microBtn = new THREE.Mesh(
        new THREE.BoxGeometry(0.045, 0.028, 0.035),
        chromeSteelMat,
      );
      microBtn.position.set(-0.33, 0.024, bz);
      batteryGroup.add(microBtn);
    }

    // Rear angled 0.91" I2C OLED Telemetry Screen (seen glowing purple/blue at rear of expansion board in photo 2)
    const oledCanvas = document.createElement('canvas');
    oledCanvas.width = 256;
    oledCanvas.height = 64;
    const oCtx = oledCanvas.getContext('2d');
    if (oCtx) {
      oCtx.fillStyle = '#090d16';
      oCtx.fillRect(0, 0, 256, 64);
      oCtx.strokeStyle = '#38bdf8';
      oCtx.lineWidth = 3;
      oCtx.strokeRect(2, 2, 252, 60);
      oCtx.fillStyle = '#a855f7';
      oCtx.font = 'bold 20px monospace';
      oCtx.fillText('ROS: 192.168.1.88', 12, 26);
      oCtx.fillStyle = '#4ade80';
      oCtx.font = '18px monospace';
      oCtx.fillText('BAT: 12.6V | LIDAR OK', 12, 50);
    }
    const oledTex = new THREE.CanvasTexture(oledCanvas);
    oledTex.colorSpace = THREE.SRGBColorSpace;
    const oledPanel = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.075, 0.02),
      new THREE.MeshBasicMaterial({ map: oledTex }),
    );
    oledPanel.position.set(0.05, 0.045, -0.41);
    oledPanel.rotation.x = -0.35;
    batteryGroup.add(oledPanel);

    // Dual Tall Black Whip Wi-Fi Antennas mounted at rear-left & rear-right of the green base plate
    const createWhipAntenna = (side: number) => {
      const antGroup = new THREE.Group();
      antGroup.position.set(side * 0.45, -0.18, -0.46);

      // Brass RP-SMA hexagonal connector + nut on green plate
      const smaBase = new THREE.Mesh(
        new THREE.CylinderGeometry(0.028, 0.028, 0.055, 6),
        brassStandoffMat,
      );
      smaBase.position.y = 0.025;
      antGroup.add(smaBase);

      // Lower black hinge knuckle
      const knuckle = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.032, 0.14, 16),
        lidarHousingMat,
      );
      knuckle.position.y = 0.11;
      antGroup.add(knuckle);

      // Tall tapered black whip antenna rod (extending high as in photo 1 & 3)
      const rod = new THREE.Mesh(
        new THREE.CylinderGeometry(0.015, 0.031, 0.78, 16),
        lidarHousingMat,
      );
      rod.position.y = 0.55;
      antGroup.add(rod);

      // Rounded tip cap
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.016, 12, 12),
        lidarHousingMat,
      );
      tip.position.y = 0.94;
      antGroup.add(tip);

      return antGroup;
    };

    batteryGroup.add(createWhipAntenna(-1), createWhipAntenna(1));

    this.registerPart(
      'batteryPack',
      batteryGroup,
      new THREE.Vector3(0, 0.18, -0.22),
    );

    // =========================================================================
    // PART 4: NVIDIA JETSON NANO, FINNED HEATSINK & SPINNING 40MM FAN ('jetsonBoard')
    // =========================================================================
    const jetsonGroup = new THREE.Group();
    jetsonGroup.position.set(0, 0.69, -0.04);

    // 4 Middle Brass Hex Standoffs (from expansion PCB y=0.50 to Jetson PCB y=0.69)
    for (const [bx, bz] of boardCorners) {
      const midStandoff = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 0.19, 6),
        brassStandoffMat,
      );
      midStandoff.position.set(bx, -0.095, bz);
      jetsonGroup.add(midStandoff);
    }

    // Jetson Nano Carrier Board PCB + Upper SoM Daughterboard
    const carrierPcb = new THREE.Mesh(
      new THREE.BoxGeometry(0.72, 0.02, 0.80),
      blackPcbMat,
    );
    jetsonGroup.add(carrierPcb);

    const somPcb = new THREE.Mesh(
      new THREE.BoxGeometry(0.54, 0.016, 0.52),
      new THREE.MeshStandardMaterial({ color: 0x0f5132, roughness: 0.4 }),
    );
    somPcb.position.set(0.02, 0.026, 0.02);
    jetsonGroup.add(somPcb);

    // Stacked USB 3.0 Dual Ports (with blue plastic tongues) + RJ45 Ethernet + HDMI on Left Edge (-X)
    const usbTower1 = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.13, 0.12),
      chromeSteelMat,
    );
    usbTower1.position.set(-0.29, 0.075, 0.20);
    const usbTower2 = usbTower1.clone();
    usbTower2.position.z = 0.04;
    const rj45Port = new THREE.Mesh(
      new THREE.BoxGeometry(0.15, 0.12, 0.14),
      chromeSteelMat,
    );
    rj45Port.position.set(-0.29, 0.07, -0.14);
    const hdmiPort = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.055, 0.13),
      chromeSteelMat,
    );
    hdmiPort.position.set(-0.29, 0.038, -0.30);
    jetsonGroup.add(usbTower1, usbTower2, rj45Port, hdmiPort);

    // Waveshare Vertical USB Bridge Adapter PCB on the left side (connecting Jetson USB to Expansion board)
    const usbBridge = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.22, 0.11),
      blackPcbMat,
    );
    usbBridge.position.set(-0.375, -0.04, 0.04);
    jetsonGroup.add(usbBridge);

    // 40-Pin GPIO Header on Right Edge (+X)
    const gpioHeader = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.055, 0.56),
      brassStandoffMat,
    );
    gpioHeader.position.set(0.32, 0.035, -0.02);
    jetsonGroup.add(gpioHeader);

    // Black Anodized Multi-Fin Extruded Aluminum Heatsink
    const heatsinkBase = new THREE.Mesh(
      new THREE.BoxGeometry(0.48, 0.025, 0.48),
      darkAnodizedMat,
    );
    heatsinkBase.position.set(0.02, 0.048, 0.02);
    jetsonGroup.add(heatsinkBase);

    for (let i = -3; i <= 3; i++) {
      const fin = new THREE.Mesh(
        new THREE.BoxGeometry(0.48, 0.11, 0.022),
        darkAnodizedMat,
      );
      fin.position.set(0.02, 0.11, 0.02 + i * 0.068);
      jetsonGroup.add(fin);
    }

    // Square 40×40mm Cooling Fan Mounted on Top of Heatsink (y = 0.195 relative to jetsonGroup)
    const fanGroup = new THREE.Group();
    fanGroup.position.set(0.02, 0.195, 0.02);

    const fanFrame = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.065, 0.42),
      darkAnodizedMat,
    );
    fanGroup.add(fanFrame);

    // 4 silver corner screws on the 40mm fan
    for (const [fx, fz] of [
      [-0.17, -0.17],
      [0.17, -0.17],
      [-0.17, 0.17],
      [0.17, 0.17],
    ]) {
      const fScrew = new THREE.Mesh(screwGeo, chromeSteelMat);
      fScrew.position.set(fx, 0.035, fz);
      fanGroup.add(fScrew);
    }

    // Spinning 7-blade fan rotor
    const rotorGroup = new THREE.Group();
    rotorGroup.position.y = 0.01;
    const rotorHub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.075, 0.075, 0.055, 20),
      lidarHousingMat,
    );
    rotorGroup.add(rotorHub);

    const bladeGeo = new THREE.BoxGeometry(0.11, 0.012, 0.042);
    for (let b = 0; b < 7; b++) {
      const bAngle = (b * Math.PI * 2) / 7;
      const blade = new THREE.Mesh(bladeGeo, lidarHousingMat);
      blade.position.set(Math.cos(bAngle) * 0.11, 0, Math.sin(bAngle) * 0.11);
      blade.rotation.y = -bAngle;
      blade.rotation.x = 0.42;
      rotorGroup.add(blade);
    }
    this.coolingFanRotor = rotorGroup;
    fanGroup.add(rotorGroup);
    jetsonGroup.add(fanGroup);

    // Red/Yellow/Black fan power wire loop on left side
    const fanWireCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.18, 0.19, 0.12),
      new THREE.Vector3(-0.34, 0.15, 0.18),
      new THREE.Vector3(-0.24, 0.03, 0.24),
    ]);
    const fanWire = new THREE.Mesh(
      new THREE.TubeGeometry(fanWireCurve, 12, 0.01, 6, false),
      new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.4 }),
    );
    jetsonGroup.add(fanWire);

    this.registerPart(
      'jetsonBoard',
      jetsonGroup,
      new THREE.Vector3(0, 0.52, 0),
    );

    // =========================================================================
    // PART 5: FRONT GREEN A-FRAME CAMERA TOWER, IMX219 & RIBBON CABLE ('csiCamera')
    // =========================================================================
    const cameraGroup = new THREE.Group();
    cameraGroup.position.set(0, 0.31, 0.54);

    // Bottom horizontal mounting foot on the circular green plate
    const footFlange = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.018, 0.14),
      greenAnodizedMat,
    );
    footFlange.position.set(0, 0.009, -0.03);
    cameraGroup.add(footFlange);
    this.chassisMeshes.push(footFlange);

    // 2 silver M3 screws securing the green camera stand foot
    for (const fx of [-0.095, 0.095]) {
      const fBolt = new THREE.Mesh(screwGeo, chromeSteelMat);
      fBolt.position.set(fx, 0.02, -0.03);
      cameraGroup.add(fBolt);
    }

    // Tapered Metallic Green A-Frame Upright Stand (matching photo 3 front view)
    const aFrameShape = new THREE.Shape();
    aFrameShape.moveTo(-0.14, 0);
    aFrameShape.lineTo(0.14, 0);
    aFrameShape.lineTo(0.095, 0.46);
    aFrameShape.lineTo(-0.095, 0.46);
    aFrameShape.closePath();

    const aFrameGeo = new THREE.ExtrudeGeometry(aFrameShape, {
      depth: 0.018,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    const aFrameStand = new THREE.Mesh(aFrameGeo, greenAnodizedMat);
    aFrameStand.position.set(0, 0.01, 0.02);
    aFrameStand.rotation.x = -0.08; // Slight backward lean matching photo 1
    cameraGroup.add(aFrameStand);
    this.chassisMeshes.push(aFrameStand);

    // Tilting Green Camera Cradle + Left & Right Silver Knurled Thumbscrews at top of A-frame
    const cradlePivot = new THREE.Group();
    cradlePivot.position.set(0, 0.44, -0.01);

    const cradlePlate = new THREE.Mesh(
      new THREE.BoxGeometry(0.21, 0.14, 0.02),
      greenAnodizedMat,
    );
    cradlePivot.add(cradlePlate);
    this.chassisMeshes.push(cradlePlate);

    // Left & Right Silver Knurled Thumbscrews (prominent in photo 1 & 3)
    const thumbScrewGeo = new THREE.CylinderGeometry(0.028, 0.028, 0.055, 16);
    thumbScrewGeo.rotateZ(Math.PI / 2);
    const leftThumbScrew = new THREE.Mesh(thumbScrewGeo, chromeSteelMat);
    leftThumbScrew.position.set(-0.135, 0, 0);
    const rightThumbScrew = leftThumbScrew.clone();
    rightThumbScrew.position.x = 0.135;
    cradlePivot.add(leftThumbScrew, rightThumbScrew);

    // Square Black IMX219 Camera PCB with 4 corner screws & top beige CSI connector latch
    const camPcb = new THREE.Mesh(
      new THREE.BoxGeometry(0.19, 0.19, 0.016),
      blackPcbMat,
    );
    camPcb.position.set(0, 0.01, 0.025);
    cradlePivot.add(camPcb);

    const csiLatch = new THREE.Mesh(
      new THREE.BoxGeometry(0.15, 0.032, 0.025),
      new THREE.MeshStandardMaterial({ color: 0xd6d3d1, roughness: 0.4 }),
    );
    csiLatch.position.set(0, 0.095, 0.035);
    cradlePivot.add(csiLatch);

    // Stepped Black Wide-Angle IMX219 160° Lens Barrel + Glass Optic
    const lensBase = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.11, 0.045),
      lidarHousingMat,
    );
    lensBase.position.set(0, 0, 0.05);
    const lensBarrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.058, 0.052, 0.075, 24),
      lidarHousingMat,
    );
    lensBarrel.rotateX(Math.PI / 2);
    lensBarrel.position.set(0, 0, 0.095);

    const lensHood = new THREE.Mesh(
      new THREE.CylinderGeometry(0.068, 0.062, 0.032, 24),
      lidarHousingMat,
    );
    lensHood.rotateX(Math.PI / 2);
    lensHood.position.set(0, 0, 0.135);

    const glassOptic = new THREE.Mesh(
      new THREE.SphereGeometry(0.046, 20, 16),
      new THREE.MeshPhysicalMaterial({
        color: 0x0284c7,
        roughness: 0.06,
        metalness: 0.2,
        clearcoat: 1.0,
      }),
    );
    glassOptic.scale.set(1, 1, 0.38);
    glassOptic.position.set(0, 0, 0.142);

    cradlePivot.add(lensBase, lensBarrel, lensHood, glassOptic);
    cameraGroup.add(cradlePivot);

    // High-Arc White/Blue Flat CSI Ribbon Cable (AWM 20706) looping over the top of the camera into Jetson Nano
    const ribbonTex = this.createRibbonTexture();
    const ribbonCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.54, 0.025),
      new THREE.Vector3(0, 0.67, -0.02),
      new THREE.Vector3(0, 0.62, -0.18),
      new THREE.Vector3(0, 0.42, -0.24),
      new THREE.Vector3(0.16, 0.39, -0.34),
    ]);
    const ribbonGeo = new THREE.TubeGeometry(ribbonCurve, 28, 0.048, 8, false);
    ribbonGeo.scale(1.45, 0.16, 1.0); // Flatten into a true wide ribbon strip
    const ribbonMesh = new THREE.Mesh(
      ribbonGeo,
      new THREE.MeshStandardMaterial({
        map: ribbonTex,
        roughness: 0.35,
        metalness: 0.1,
        side: THREE.DoubleSide,
      }),
    );
    cameraGroup.add(ribbonMesh);

    this.registerPart(
      'csiCamera',
      cameraGroup,
      new THREE.Vector3(0, 0.32, 0.52),
    );

    // =========================================================================
    // PART 6: REMOVABLE TOP RPLIDAR A1 360° LASER TURRET & SCAN RAYS ('rplidar')
    // =========================================================================
    const rplidarGroup = new THREE.Group();
    rplidarGroup.position.set(0, 1.02, -0.02);
    this.rplidarAssemblyGroup = rplidarGroup;

    // 4 Tall Black Hex Pillars supporting the RPLIDAR bridge above the 40mm cooling fan
    const lidarPillarCoords: [number, number][] = [
      [-0.31, -0.33],
      [0.31, -0.33],
      [-0.31, 0.28],
      [0.31, 0.28],
    ];
    for (const [px, pz] of lidarPillarCoords) {
      const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 0.32, 6),
        darkAnodizedMat,
      );
      pillar.position.set(px, -0.16, pz);
      rplidarGroup.add(pillar);
    }

    // Matte Black Bridge Plate supporting the RPLIDAR A1 module
    const bridgePlate = new THREE.Mesh(
      new THREE.BoxGeometry(0.68, 0.022, 0.68),
      darkAnodizedMat,
    );
    bridgePlate.position.set(0, 0, -0.02);
    rplidarGroup.add(bridgePlate);

    // Teardrop-shaped RPLIDAR A1 Base Chassis Housing
    const lidarBaseDeck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.33, 0.035, 36),
      lidarHousingMat,
    );
    lidarBaseDeck.position.set(-0.02, 0.028, -0.04);
    rplidarGroup.add(lidarBaseDeck);

    // Front-Right Extension Nose for the Belt Drive Pulley & Offset Silver Motor
    const pulleyNose = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.035, 0.30),
      lidarHousingMat,
    );
    pulleyNose.position.set(0.11, 0.028, 0.14);
    pulleyNose.rotation.y = -0.35;
    rplidarGroup.add(pulleyNose);

    // Offset Silver Cylindrical Drive Motor hanging underneath the front-right of the RPLIDAR base
    const lidarDriveMotor = new THREE.Mesh(
      new THREE.CylinderGeometry(0.088, 0.088, 0.13, 24),
      silverMotorMat,
    );
    lidarDriveMotor.position.set(0.14, -0.055, 0.18);
    rplidarGroup.add(lidarDriveMotor);

    // Small Spinning Drive Pulley Wheel on top of the motor shaft
    const drivePulley = new THREE.Mesh(
      new THREE.CylinderGeometry(0.068, 0.068, 0.04, 24),
      lidarHousingMat,
    );
    drivePulley.position.set(0.14, 0.058, 0.18);
    this.lidarPulley = drivePulley;
    rplidarGroup.add(drivePulley);

    // Rubber O-Ring Belt looping between main RPLIDAR turret and small drive pulley
    const beltRing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.315, 0.315, 0.014, 36, 1, true),
      tireRubberMat,
    );
    beltRing.position.set(-0.02, 0.058, -0.04);
    rplidarGroup.add(beltRing);

    // Main Rotating Black Cylindrical RPLIDAR A1 Scanner Turret (seen in photo 1 & photo 2)
    const turretGroup = new THREE.Group();
    turretGroup.position.set(-0.02, 0.125, -0.04);

    const turretCylinder = new THREE.Mesh(
      new THREE.CylinderGeometry(0.305, 0.31, 0.15, 40),
      lidarHousingMat,
    );
    turretGroup.add(turretCylinder);

    // Top Recessed Cap with 'RPLIDAR' Embossed Label
    const capTex = this.createRplidarCapTexture();
    const topCap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.30, 0.30, 0.006, 36),
      new THREE.MeshStandardMaterial({
        map: capTex,
        roughness: 0.45,
        metalness: 0.2,
      }),
    );
    topCap.position.y = 0.076;
    turretGroup.add(topCap);

    // Optical Laser Emitter / Receiver Aperture Window on the side of the spinning turret
    const apertureLens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.042, 0.042, 0.02, 20),
      new THREE.MeshBasicMaterial({ color: 0x10b981 }),
    );
    apertureLens.rotateX(Math.PI / 2);
    apertureLens.position.set(0, 0.01, 0.302);
    turretGroup.add(apertureLens);

    this.lidarTurret = turretGroup;
    rplidarGroup.add(turretGroup);
    rplidarGroup.visible = this.lidarAttached;

    this.registerPart('rplidar', rplidarGroup, new THREE.Vector3(0, 0.88, 0));
  }

  public setLidarAttached(attached: boolean) {
    this.lidarAttached = attached;
    if (this.rplidarAssemblyGroup) {
      this.rplidarAssemblyGroup.visible = attached;
    }
  }

  public isLidarAttached(): boolean {
    return this.lidarAttached;
  }

  public setExplodeRatio(ratio: number) {
    this.explodeTarget = THREE.MathUtils.clamp(ratio, 0, 1);
  }

  public setCameraPreset(preset: CameraPreset) {
    this.cameraPreset = preset;
    this.autoTurntable = preset === 'orbit';
    this.activeCameraTransition = true;
  }

  public setChassisFinish(finish: ChassisFinish) {
    const colorMap: Record<ChassisFinish, number> = {
      nvidia: 0x38a169, // Default Waveshare Anodized Metallic Green
      obsidian: 0x1e293b,
      titanium: 0x64748b,
    };
    const hex = colorMap[finish];
    for (const mesh of this.chassisMeshes) {
      const mat = mesh.material as THREE.MeshPhysicalMaterial;
      mat.color.setHex(hex);
    }
  }

  public selectPart(partKey: string | null) {
    this.selectedPartKey = partKey;
    for (const [key, entry] of this.parts.entries()) {
      const isSelected = partKey !== null && key === partKey;
      for (const mesh of entry.meshes) {
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if ('emissive' in mat) {
          mat.emissive.setHex(isSelected ? 0x3b6900 : 0x000000);
        }
      }
    }
    this.onPartSelect?.(partKey);
  }

  public setDriveInput(
    direction: 'forward' | 'backward' | 'left' | 'right',
    active: boolean,
  ) {
    this.keyState[direction] = active;
    if (active) {
      this.autoTurntable = false;
    }
  }

  public resetPose() {
    this.robotRoot.position.set(0, 0, 0);
    this.robotRoot.rotation.set(0, 0, 0);
    this.heading = 0;
    this.linearVel = 0;
    this.angularVel = 0;
    this.explodeTarget = 0;
    this.selectPart(null);
    this.setCameraPreset('orbit');
  }

  private handlePointerDown = (event: PointerEvent) => {
    const now = performance.now();
    if (now - this.lastRaycastTime < 60) return;
    this.lastRaycastTime = now;

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.robotRoot.children, true);
    for (const hit of hits) {
      const partKey = hit.object.userData?.partKey as string | undefined;
      if (partKey) {
        if (partKey === 'rplidar' && !this.lidarAttached) continue;
        this.selectPart(this.selectedPartKey === partKey ? null : partKey);
        return;
      }
    }
  };

  private handleKeyDown = (event: KeyboardEvent) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const code = event.code;
    if (code === 'KeyW' || code === 'ArrowUp') {
      this.keyState.forward = true;
      this.autoTurntable = false;
    } else if (code === 'KeyS' || code === 'ArrowDown') {
      this.keyState.backward = true;
      this.autoTurntable = false;
    } else if (code === 'KeyA' || code === 'ArrowLeft') {
      this.keyState.left = true;
      this.autoTurntable = false;
    } else if (code === 'KeyD' || code === 'ArrowRight') {
      this.keyState.right = true;
      this.autoTurntable = false;
    }
  };

  private handleKeyUp = (event: KeyboardEvent) => {
    const code = event.code;
    if (code === 'KeyW' || code === 'ArrowUp') this.keyState.forward = false;
    if (code === 'KeyS' || code === 'ArrowDown') this.keyState.backward = false;
    if (code === 'KeyA' || code === 'ArrowLeft') this.keyState.left = false;
    if (code === 'KeyD' || code === 'ArrowRight') this.keyState.right = false;
  };

  private handleResize() {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 320);
    const height = Math.max(this.container.clientHeight, 260);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private stepSimulation(dt: number) {
    // 1. Smoothly damp exploded view separation
    this.explodeCurrent = THREE.MathUtils.damp(
      this.explodeCurrent,
      this.explodeTarget,
      6.5,
      dt,
    );

    for (const entry of this.parts.values()) {
      entry.group.position
        .copy(entry.basePos)
        .addScaledVector(entry.explodeOffset, this.explodeCurrent);
    }

    // 2. Continuous Hardware Animations: 40mm Cooling Fan + RPLIDAR A1 Turret & Laser Sweep
    this.fanSpinAngle += 18.0 * dt;
    if (this.coolingFanRotor) {
      this.coolingFanRotor.rotation.y = this.fanSpinAngle;
    }

    if (this.lidarAttached) {
      this.lidarSpinAngle -= 7.5 * dt;
      if (this.lidarTurret) {
        this.lidarTurret.rotation.y = this.lidarSpinAngle;
      }
      if (this.lidarPulley) {
        this.lidarPulley.rotation.y = this.lidarSpinAngle * 3.8;
      }
    }

    // 3. Differential Drive Kinematics
    const targetLin =
      (this.keyState.forward ? 1.65 : 0) +
      (this.keyState.backward ? -1.25 : 0);
    const targetAng =
      (this.keyState.left ? 2.4 : 0) + (this.keyState.right ? -2.4 : 0);

    this.linearVel = THREE.MathUtils.damp(this.linearVel, targetLin, 5.5, dt);
    this.angularVel = THREE.MathUtils.damp(this.angularVel, targetAng, 6.5, dt);

    if (
      Math.abs(this.linearVel) > 0.005 ||
      Math.abs(this.angularVel) > 0.005
    ) {
      this.heading += this.angularVel * dt;
      this.robotRoot.rotation.y = this.heading;

      _forwardVec.set(Math.sin(this.heading), 0, Math.cos(this.heading));
      this.robotRoot.position.addScaledVector(_forwardVec, this.linearVel * dt);

      this.robotRoot.position.x = THREE.MathUtils.clamp(
        this.robotRoot.position.x,
        -8,
        8,
      );
      this.robotRoot.position.z = THREE.MathUtils.clamp(
        this.robotRoot.position.z,
        -8,
        8,
      );

      const wheelRadius = 0.28;
      const halfTrack = 0.535;
      const vL = this.linearVel - this.angularVel * halfTrack;
      const vR = this.linearVel + this.angularVel * halfTrack;

      this.wheelSpinL += (vL / wheelRadius) * dt;
      this.wheelSpinR += (vR / wheelRadius) * dt;

      if (this.leftWheelMesh) this.leftWheelMesh.rotation.x = this.wheelSpinL;
      if (this.rightWheelMesh) this.rightWheelMesh.rotation.x = this.wheelSpinR;

      // Swivel caster forks dynamically align with turn rate
      const targetSwivel = THREE.MathUtils.clamp(
        -this.angularVel * 0.35,
        -0.8,
        0.8,
      );
      if (this.frontCasterSwivel) {
        this.frontCasterSwivel.rotation.y = targetSwivel;
      }
      if (this.rearCasterSwivel) {
        this.rearCasterSwivel.rotation.y = targetSwivel;
      }
    } else if (this.autoTurntable) {
      this.heading += 0.26 * dt;
      this.robotRoot.rotation.y = this.heading;
    }

    // 4. Camera Preset Choreography
    if (this.cameraPreset === 'follow') {
      _forwardVec.set(Math.sin(this.heading), 0, Math.cos(this.heading));
      _targetCamPos
        .copy(this.robotRoot.position)
        .addScaledVector(_forwardVec, -2.55)
        .add(new THREE.Vector3(0, 1.55, 0));
      _targetLookAt
        .copy(this.robotRoot.position)
        .addScaledVector(_forwardVec, 0.55)
        .add(new THREE.Vector3(0, 0.55, 0));

      const alpha = 1 - Math.exp(-5.5 * dt);
      this.camera.position.lerp(_targetCamPos, alpha);
      this.controls.target.lerp(_targetLookAt, alpha);
    } else if (this.activeCameraTransition) {
      if (this.cameraPreset === 'front') {
        _targetCamPos
          .copy(this.robotRoot.position)
          .add(new THREE.Vector3(0, 0.85, 2.25));
        _targetLookAt
          .copy(this.robotRoot.position)
          .add(new THREE.Vector3(0, 0.56, 0));
      } else if (this.cameraPreset === 'top') {
        _targetCamPos
          .copy(this.robotRoot.position)
          .add(new THREE.Vector3(0.01, 3.1, 0.55));
        _targetLookAt
          .copy(this.robotRoot.position)
          .add(new THREE.Vector3(0, 0.55, 0));
      } else {
        _targetCamPos
          .copy(this.robotRoot.position)
          .add(new THREE.Vector3(2.25, 1.55, 2.45));
        _targetLookAt
          .copy(this.robotRoot.position)
          .add(new THREE.Vector3(0, 0.58, 0));
      }

      const alpha = 1 - Math.exp(-6.0 * dt);
      this.camera.position.lerp(_targetCamPos, alpha);
      this.controls.target.lerp(_targetLookAt, alpha);

      if (this.camera.position.distanceToSquared(_targetCamPos) < 0.004) {
        this.activeCameraTransition = false;
      }
    }

    this.controls.update();

    // 5. Emit live telemetry to UI dock
    if (this.onTelemetryUpdate) {
      const wheelRadius = 0.28;
      const halfTrack = 0.535;
      const vL = this.linearVel - this.angularVel * halfTrack;
      const vR = this.linearVel + this.angularVel * halfTrack;
      const leftRpm = Math.round(((vL / wheelRadius) * 60) / (2 * Math.PI));
      const rightRpm = Math.round(((vR / wheelRadius) * 60) / (2 * Math.PI));

      this.onTelemetryUpdate({
        linearVelocity: Number(this.linearVel.toFixed(2)),
        angularVelocity: Number(this.angularVel.toFixed(2)),
        leftRpm,
        rightRpm,
        posX: Number(this.robotRoot.position.x.toFixed(2)),
        posZ: Number(this.robotRoot.position.z.toFixed(2)),
        headingDeg: Math.round(
          ((THREE.MathUtils.radToDeg(this.heading) % 360) + 360) % 360,
        ),
        selectedPartKey: this.selectedPartKey,
      });
    }
  }

  private startLoop() {
    const tick = () => {
      if (this.disposed) return;
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.stepSimulation(dt);
      this.renderer.render(this.scene, this.camera);
      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };
    this.frameId = requestAnimationFrame(tick);
  }

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener(
      'pointerdown',
      this.handlePointerDown,
    );
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) {
      this.renderer.domElement.parentNode.removeChild(
        this.renderer.domElement,
      );
    }
  }
}
