import {
  DEFAULT_JETBOT_THUMBNAIL,
  DEFAULT_MUSIC_PLAYLIST,
  FALLBACK_SHOWCASE_PROJECTS,
  FEATURE_META,
  JETBOT_COMPONENT_SPECS,
} from './constants.ts';
import {
  JetBotSimulator3D,
  type CameraPreset,
  type ChassisFinish,
} from './jetbot3d.ts';
import {
  auth,
  googleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  testFirestoreConnection,
  fetchProjectsFromFirestore,
  saveProjectToFirestore,
  deleteProjectFromFirestore,
  subscribeToFirestoreProjects,
  fetchMusicTracksFromFirestore,
  saveMusicTrackToFirestore,
  deleteMusicTrackFromFirestore,
  subscribeToFirestoreMusicTracks,
  fetchMusicBroadcastFromFirestore,
  saveMusicBroadcastToFirestore,
  subscribeToFirestoreMusicBroadcast,
  fetchModerationConfigFromFirestore,
  saveModerationConfigToFirestore,
  subscribeToFirestoreModerationConfig,
  sanitizeSafeHttpUrl,
  sanitizeSafeThumbnailSrc,
  type User,
} from './lib/firebase.ts';
import {
  DEFAULT_MODERATION_CONFIG,
  checkProjectSubmissionModeration,
  checkReviewModeration,
  inspectProjectSensitivity,
} from './lib/moderation.ts';
import type {
  FeatureKey,
  FilterKey,
  JetBotTelemetry,
  ModerationCheckResult,
  ModerationConfig,
  MusicBroadcastState,
  MusicTrack,
  ProjectReview,
  ShowcaseProject,
  YouTubeSearchResult,
} from './types.ts';

const LOCAL_STORAGE_KEY = 'nvidia_jetbot_showcase_projects_v2';
const HOST_SESSION_STORAGE_KEY = 'nvidia_jetbot_host_session_v1';
const MUSIC_PLAYLIST_STORAGE_KEY = 'nvidia_jetbot_music_playlist_v1';
const PERSONAL_MUSIC_PREF_KEY = 'nvidia_jetbot_personal_music_pref_v1';
const MODERATION_STORAGE_KEY = 'nvidia_jetbot_moderation_config_v1';
const HOST_EMAIL = 'huyhhfhg30009@gmail.com';

interface YTPlayerInstance {
  loadVideoById: (videoId: string) => void;
  cueVideoById: (videoId: string) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  setVolume: (volume: number) => void;
  unMute?: () => void;
  getPlayerState?: () => void | number;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        elementId: string,
        options: {
          width?: string | number;
          height?: string | number;
          videoId?: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: { data: number }) => void;
            onError?: (event: { data: number }) => void;
          };
        },
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface HostSessionData {
  token: string;
  email: string;
  displayName: string;
}

const STAR_LABELS: Record<number, string> = {
  1: '1 sao · Cần cải thiện thêm',
  2: '2 sao · Đạt mức cơ bản',
  3: '3 sao · Khá tốt, đúng yêu cầu',
  4: '4 sao · Rất tốt, mô hình chi tiết',
  5: '5 sao · Xuất sắc, đồ họa & tính năng ấn tượng',
};

class JetBotShowcaseApp {
  private root: HTMLElement;
  private projects: ShowcaseProject[] = [];
  private searchQuery = '';
  private activeFilter: FilterKey = 'all';
  private currentUser: User | null = null;
  private idToken: string | null = null;
  private hostSession: HostSessionData | null = null;
  private isHostLoginModalOpen = false;

  // Host delete modal state (strictly requires authenticated HOST_EMAIL)
  private deleteTargetProject: ShowcaseProject | null = null;
  private isDeleting = false;

  private isHostAuthenticated(): boolean {
    if (
      this.hostSession &&
      this.hostSession.email.toLowerCase() === HOST_EMAIL.toLowerCase()
    ) {
      return true;
    }
    return Boolean(
      this.currentUser &&
        this.currentUser.email?.toLowerCase() === HOST_EMAIL.toLowerCase(),
    );
  }

  private getActiveUserDisplay(): { email: string; displayName: string } | null {
    if (this.hostSession) {
      return {
        email: this.hostSession.email,
        displayName: this.hostSession.displayName,
      };
    }
    if (this.currentUser) {
      return {
        email: this.currentUser.email || '',
        displayName:
          this.currentUser.displayName ||
          this.currentUser.email ||
          'Thành viên Robotics',
      };
    }
    return null;
  }

  private async getActiveBearerToken(): Promise<string | null> {
    if (this.hostSession?.token) {
      return this.hostSession.token;
    }
    if (this.currentUser) {
      try {
        return await this.currentUser.getIdToken();
      } catch {
        return this.idToken;
      }
    }
    return null;
  }

  // Hero 3D Simulator instance
  private heroSimulator: JetBotSimulator3D | null = null;
  private heroDockCollapsed = false;
  private heroExplodeRatio = 0;
  private heroCameraPreset: CameraPreset = 'orbit';
  private heroFinish: ChassisFinish = 'nvidia';
  private heroLidarAttached = true;

  // Full-Screen 3D Simulator Modal state
  private previewProject: ShowcaseProject | null = null;
  private modalSimulator: JetBotSimulator3D | null = null;
  private modalDockCollapsed = false;
  private modalExplodeRatio = 0;
  private modalCameraPreset: CameraPreset = 'orbit';
  private modalLidarAttached = true;

  // 1-5 Star Rating Modal state
  private ratingProject: ShowcaseProject | null = null;
  private selectedStars = 5;
  private isSubmittingRating = false;

  // Submission Modal & Edit Thumbnail Modal state
  private isSubmitModalOpen = false;
  private isSubmitting = false;
  private editThumbProject: ShowcaseProject | null = null;
  private isSavingThumb = false;
  private activeClipboardImageCallback:
    | ((dataUrlOrUrl: string, mode: 'upload' | 'url', label?: string) => void)
    | null = null;

  // Background Music Player & Host Music Manager state
  private musicPlaylist: MusicTrack[] = [...DEFAULT_MUSIC_PLAYLIST];
  private currentTrackIndex = 0;
  private personalCustomTrack: MusicTrack | null = null;
  private isMusicPlaying = false;
  private isShuffleEnabled = false;
  private musicVolume = 70;
  private isMusicPickerOpen = false;
  private isHostMusicModalOpen = false;
  private isSecurityModalOpen = false;
  private isModerationModalOpen = false;
  private isPersonalMode = false;
  private hostBroadcastState: MusicBroadcastState | null = null;
  private moderationConfig: ModerationConfig = {
    ...DEFAULT_MODERATION_CONFIG,
    customBannedWords: [...DEFAULT_MODERATION_CONFIG.customBannedWords],
    blockedLogs: [],
  };
  private audioEl: HTMLAudioElement | null = null;
  private ytPlayer: YTPlayerInstance | null = null;
  private ytPlayerReady = false;
  private pendingYtVideoId: string | null = null;
  private pendingYtAutoPlay = false;
  private loadedYtVideoId: string | null = null;
  private youtubeSearchQuery = '';
  private youtubeSearchResults: YouTubeSearchResult[] = [];
  private isSearchingYoutube = false;
  private youtubeSearchError = '';
  private triedFailedYtVideoIds: Set<string> = new Set();
  private lastFirestoreProjects: ShowcaseProject[] = [];
  private lastApiProjects: ShowcaseProject[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
    this.init();
  }

  private async init() {
    this.renderShell();
    this.mountHeroSimulator();
    this.setupAuthListener();
    this.initMusicPlayerEngine();
    void testFirestoreConnection();
    await Promise.all([
      this.loadModerationConfig(),
      this.loadProjects(),
      this.loadMusicPlaylist(),
    ]);

    // Real-time cloud sync across all visitors & tabs (works on Vercel & AI Studio out of the box)
    subscribeToFirestoreProjects((cloudProjects) => {
      if (cloudProjects.length > 0) {
        this.lastFirestoreProjects = cloudProjects;
        const merged = this.mergeAndDeduplicateProjects(
          this.lastFirestoreProjects,
          this.lastApiProjects,
        );
        const changed = JSON.stringify(merged) !== JSON.stringify(this.projects);
        this.projects = merged;
        this.saveLocalFallback(this.projects);
        if (changed) {
          this.refreshAllProjectViews();
        }
      }
    });

    // Periodic cross-device sync (merges both Cloud Firestore and /api/projects every 8 seconds)
    window.setInterval(() => {
      void this.loadProjects(true);
    }, 8000);

    window.addEventListener('focus', () => {
      void this.loadProjects(true);
    });

    subscribeToFirestoreModerationConfig((cloudModConfig) => {
      if (localStorage.getItem('nvidia_jetbot_moderation_reset_zero_v2') !== '1') {
        localStorage.setItem('nvidia_jetbot_moderation_reset_zero_v2', '1');
        this.moderationConfig = {
          ...cloudModConfig,
          blockedCount: 0,
          blockedLogs: [],
          updatedAt: new Date().toISOString(),
        };
        this.saveModerationConfigLocal();
        void saveModerationConfigToFirestore(this.moderationConfig);
      } else {
        this.moderationConfig = cloudModConfig;
        this.saveModerationConfigLocal();
      }
      this.refreshAllProjectViews();
      if (this.isModerationModalOpen) {
        this.renderHostModerationModalContent();
      }
    });

    subscribeToFirestoreMusicTracks((cloudTracks) => {
      if (cloudTracks.length > 0) {
        this.musicPlaylist = cloudTracks;
        try {
          localStorage.setItem(
            MUSIC_PLAYLIST_STORAGE_KEY,
            JSON.stringify(this.musicPlaylist),
          );
        } catch {
          // Ignore storage error
        }
        if (this.currentTrackIndex >= this.musicPlaylist.length) {
          this.currentTrackIndex = 0;
        }
        this.renderFloatingMusicWidget();
        if (this.isHostMusicModalOpen) {
          this.renderHostMusicModalTrackList();
        }
      }
    });

    subscribeToFirestoreMusicBroadcast((broadcast) => {
      if (!broadcast) return;
      this.hostBroadcastState = broadcast;
      if (Array.isArray(broadcast.playlist) && broadcast.playlist.length > 0) {
        this.musicPlaylist = broadcast.playlist;
        this.saveMusicPlaylistLocal();
      }

      // Keep playlist synced across all devices, but do NOT override the local playing track.
      // Host adds songs to shared pool; each device freely listens to and chooses their own song.

      this.renderFloatingMusicWidget();
      if (this.isHostMusicModalOpen) {
        this.renderHostMusicModalTrackList();
      }
    });

    // Global paste listener so pressing Ctrl+V immediately after opening the modal pastes Zalo / screenshot images without needing to click an input first
    window.addEventListener('paste', (e: ClipboardEvent) => {
      if (!this.activeClipboardImageCallback) return;
      void this.handleGlobalModalPaste(e);
    });

    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'h' || e.key === 'H') {
        if (this.previewProject) {
          this.toggleModalDock();
        } else {
          this.toggleHeroDock();
        }
      } else if (e.key === 'Escape') {
        if (this.isModerationModalOpen) {
          this.closeHostModerationModal();
        } else if (this.isSecurityModalOpen) {
          this.closeSecurityShieldModal();
        } else if (this.isHostMusicModalOpen) {
          this.closeHostMusicManagerModal();
        } else if (this.isHostLoginModalOpen) {
          this.closeHostLoginModal();
        } else if (this.editThumbProject) {
          this.closeEditThumbnailModal();
        } else if (this.deleteTargetProject) {
          this.closeDeleteConfirmModal();
        } else if (this.ratingProject) {
          this.closeRatingModal();
        } else if (this.previewProject) {
          this.closePreviewModal();
        } else if (this.isSubmitModalOpen) {
          this.closeSubmitModal();
        } else if (this.isMusicPickerOpen) {
          this.isMusicPickerOpen = false;
          this.renderFloatingMusicWidget();
        }
      }
    });
  }

  private setupAuthListener() {
    // Restore saved Host session from localStorage if present, and cryptographically verify with backend
    try {
      const saved = localStorage.getItem(HOST_SESSION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as HostSessionData;
        if (
          parsed &&
          typeof parsed.token === 'string' &&
          parsed.token.startsWith('host_session:') &&
          parsed.email?.toLowerCase() === HOST_EMAIL.toLowerCase()
        ) {
          this.hostSession = parsed;
          void this.verifyStoredHostSessionWithServer(parsed.token);
        } else {
          localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
        }
      }
    } catch {
      localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
    }

    onAuthStateChanged(auth, async (user) => {
      this.currentUser = user;
      if (user) {
        try {
          this.idToken = await user.getIdToken();
          await fetch('/api/auth/me', {
            headers: { Authorization: `Bearer ${this.idToken}` },
          });
        } catch (err) {
          console.warn('Could not sync user session:', err);
        }
      } else {
        this.idToken = null;
      }
      this.updateAuthBar();
      this.updateHeaderHostControls();
      this.refreshAllProjectViews();
    });
  }

  private async verifyStoredHostSessionWithServer(token: string) {
    try {
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 || res.status === 403) {
        // Token in localStorage was forged or expired — purge immediately
        this.hostSession = null;
        localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
        this.updateAuthBar();
        this.updateHeaderHostControls();
        this.refreshAllProjectViews();
        this.showToast(
          '🛡️ Đã tự động hủy phiên Host không hợp lệ hoặc đã hết hạn để bảo vệ an ninh.',
        );
      }
    } catch {
      // Offline or static preview
    }
  }

  private async verifyStaticFallbackHash(candidate: string): Promise<boolean> {
    try {
      const encoded = new TextEncoder().encode(candidate);
      const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
      const hashHex = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return (
        hashHex ===
        '257fe44b523ecaa75d75aa7c0ef6e9395cc8e40ffaba25aa97ab87d7215a31cc'
      );
    } catch {
      return false;
    }
  }

  private openHostLoginModal(popupErrorReason?: string) {
    this.isHostLoginModalOpen = true;
    const modal = document.getElementById('host-login-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    const currentDomain = window.location.hostname || 'your-app.vercel.app';

    modal.innerHTML = `
      <div class="nv-surface w-full max-w-md rounded-2xl p-6 sm:p-7 space-y-5 border border-white/15">
        <div class="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div class="space-y-1">
            <div class="text-xs font-semibold text-[#76B900] uppercase tracking-wide">
              Đăng nhập Quản trị viên (Host)
            </div>
            <h2 class="text-xl font-bold text-white">
              Mở khóa quyền quản lý & xóa dự án
            </h2>
          </div>
          <button
            id="close-host-login-modal-btn"
            type="button"
            class="px-3 py-1 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer shrink-0"
          >
            Đóng (Esc)
          </button>
        </div>

        ${
          popupErrorReason
            ? `
          <div class="p-3.5 rounded-xl bg-amber-950/70 border border-amber-500/40 text-xs text-amber-200 space-y-1.5">
            <div class="font-semibold text-amber-300">Lưu ý khi Deploy trên tên miền mới (${this.escapeHtml(currentDomain)}):</div>
            <div>Cửa sổ Google Popup bị chặn hoặc tên miền <strong>${this.escapeHtml(currentDomain)}</strong> chưa được thêm vào mục <em>Authorized domains</em> trên Firebase. Bạn có thể <strong>đăng nhập trực tiếp ngay bên dưới</strong> mà không cần mở cửa sổ phụ!</div>
          </div>
        `
            : `
          <p class="text-xs text-slate-300 leading-relaxed">
            Đăng nhập trực tiếp tài khoản Host (<strong class="text-white">${HOST_EMAIL}</strong>) ngay trong trang mà không cần mở cửa sổ Popup trình duyệt (hoạt động trên mọi tên miền Vercel).
          </p>
        `
        }

        <form id="host-direct-login-form" class="space-y-4" novalidate>
          <div id="host-login-error" class="hidden p-3 rounded-lg bg-rose-950/80 border border-rose-500/40 text-xs text-rose-200"></div>

          <div class="space-y-1.5">
            <label for="host-login-email" class="block text-xs font-semibold text-slate-200">
              Email tài khoản Host <span class="text-[#76B900]">*</span>
            </label>
            <input
              id="host-login-email"
              name="email"
              type="email"
              required
              autocomplete="off"
              placeholder="Nhập email tài khoản Host..."
              class="w-full px-3.5 py-2.5 text-sm bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900] font-mono-tabular"
            />
          </div>

          <div class="space-y-1.5">
            <label for="host-login-password" class="block text-xs font-semibold text-slate-200">
              Mật khẩu / Mã xác thực Host <span class="text-[#76B900]">*</span>
            </label>
            <input
              id="host-login-password"
              name="password"
              type="password"
              required
              autocomplete="new-password"
              placeholder="Nhập mật khẩu Host..."
              class="w-full px-3.5 py-2.5 text-sm bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900] font-mono-tabular"
            />
          </div>

          <button
            id="submit-host-login-btn"
            type="submit"
            class="w-full py-2.5 px-4 text-xs font-bold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors cursor-pointer"
          >
            Đăng nhập quyền Host ngay (Không cần Popup)
          </button>
        </form>

        <div class="pt-3 border-t border-white/10 space-y-2.5">
          <button
            id="try-google-popup-btn"
            type="button"
            class="w-full py-2 px-4 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/15 rounded-lg transition-colors cursor-pointer"
          >
            Hoặc mở cửa sổ đăng nhập Google OAuth
          </button>
          <div class="text-[11px] text-slate-400 leading-relaxed">
            Nếu muốn dùng cửa sổ Google OAuth trên Vercel, hãy thêm tên miền <code class="text-slate-200">${this.escapeHtml(currentDomain)}</code> vào <a href="https://console.firebase.google.com/project/canvas-moment-s3rp2/authentication/settings" target="_blank" rel="noopener noreferrer" class="text-[#76B900] underline">Firebase Authorized Domains ↗</a>.
          </div>
        </div>
      </div>
    `;

    document
      .getElementById('close-host-login-modal-btn')
      ?.addEventListener('click', () => this.closeHostLoginModal());

    modal.onclick = (e) => {
      if (e.target === modal) this.closeHostLoginModal();
    };

    document
      .getElementById('try-google-popup-btn')
      ?.addEventListener('click', () => {
        void this.tryGooglePopupSignIn();
      });

    const form = document.getElementById(
      'host-direct-login-form',
    ) as HTMLFormElement | null;
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleDirectHostLoginSubmit(form);
    });
  }

  private closeHostLoginModal() {
    this.isHostLoginModalOpen = false;
    const modal = document.getElementById('host-login-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  private async handleDirectHostLoginSubmit(form: HTMLFormElement) {
    const formData = new FormData(form);
    const email = String(formData.get('email') || '')
      .trim()
      .toLowerCase();
    const password = String(formData.get('password') || '').trim();
    const errorEl = document.getElementById('host-login-error');

    const showErr = (msg: string) => {
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.classList.remove('hidden');
      }
    };

    if (email !== HOST_EMAIL.toLowerCase()) {
      showErr(
        `Chỉ duy nhất tài khoản Host (${HOST_EMAIL}) mới có quyền đăng nhập quản trị.`,
      );
      return;
    }

    if (!password) {
      showErr('Vui lòng nhập mã xác thực Host.');
      return;
    }

    const submitBtn = document.getElementById(
      'submit-host-login-btn',
    ) as HTMLButtonElement | null;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang xác thực...';
    }

    try {
      const response = await fetch('/api/auth/host-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (response.ok) {
        const data = (await response.json()) as {
          token: string;
          user: { email: string; displayName: string };
        };
        this.hostSession = {
          token: data.token,
          email: data.user.email,
          displayName: data.user.displayName,
        };
      } else {
        const errData = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        if (
          response.status === 401 ||
          response.status === 403 ||
          response.status === 429
        ) {
          showErr(errData.error || 'Mã xác thực Host không đúng.');
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Đăng nhập quyền Host ngay (Không cần Popup)';
          }
          return;
        }
        // Fallback only if backend route is static-only (Verified via SHA-256 digest, never plaintext)
        if (await this.verifyStaticFallbackHash(password)) {
          this.hostSession = {
            token: `host_session:local.${Date.now()}`,
            email: HOST_EMAIL,
            displayName: `Host Quản Trị Viên (${HOST_EMAIL})`,
          };
        } else {
          showErr('Mã xác thực Host không chính xác.');
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Đăng nhập quyền Host ngay (Không cần Popup)';
          }
          return;
        }
      }
    } catch {
      if (await this.verifyStaticFallbackHash(password)) {
        this.hostSession = {
          token: `host_session:local.${Date.now()}`,
          email: HOST_EMAIL,
          displayName: `Host Quản Trị Viên (${HOST_EMAIL})`,
        };
      } else {
        showErr('Mã xác thực Host không chính xác.');
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Đăng nhập quyền Host ngay (Không cần Popup)';
        }
        return;
      }
    }

    try {
      localStorage.setItem(
        HOST_SESSION_STORAGE_KEY,
        JSON.stringify(this.hostSession),
      );
    } catch {
      // Ignore storage error
    }

    this.closeHostLoginModal();
    this.updateAuthBar();
    this.updateHeaderHostControls();
    this.refreshAllProjectViews();
    this.showToast(
      'Đã đăng nhập tài khoản Host thành công. Đã mở quyền xóa dự án!',
    );
  }

  private async tryGooglePopupSignIn() {
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      this.closeHostLoginModal();
      if (cred.user.email?.toLowerCase() === HOST_EMAIL.toLowerCase()) {
        this.showToast(
          'Đã đăng nhập tài khoản Host thành công. Đã mở quyền xóa dự án!',
        );
      } else {
        this.showToast('Đã đăng nhập thành công bằng tài khoản Google.');
      }
    } catch (error: unknown) {
      console.warn('Google Popup Sign-In blocked or domain unauthorized:', error);
      const errCode = (error as { code?: string })?.code || 'popup-blocked';
      this.openHostLoginModal(errCode);
    }
  }

  private handleGoogleSignIn() {
    // Open the In-App Host Login Modal directly so it works 100% reliably on Vercel without popup issues
    this.openHostLoginModal();
  }

  private async handleSignOut() {
    try {
      this.hostSession = null;
      localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
      if (this.currentUser) {
        await signOut(auth);
      }
      this.updateAuthBar();
      this.updateHeaderHostControls();
      this.refreshAllProjectViews();
      this.showToast('Đã đăng xuất tài khoản.');
    } catch (error) {
      console.error('Sign-out error:', error);
    }
  }

  private loadLocalFallback(): ShowcaseProject[] {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ShowcaseProject[];
        if (Array.isArray(parsed)) {
          return parsed;
        }
      }
    } catch {
      // Ignore storage errors
    }
    localStorage.setItem(
      LOCAL_STORAGE_KEY,
      JSON.stringify(FALLBACK_SHOWCASE_PROJECTS),
    );
    return [...FALLBACK_SHOWCASE_PROJECTS];
  }

  private saveLocalFallback(list: ShowcaseProject[]) {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // Ignore storage errors
    }
  }

  private normalizeProjectSignature(p: Pick<ShowcaseProject, 'title' | 'author'>): string {
    return `${String(p.title || '').trim().toLowerCase()}|${String(p.author || '').trim().toLowerCase()}`;
  }

  private mergeAndDeduplicateProjects(
    primaryList: ShowcaseProject[],
    secondaryList: ShowcaseProject[],
  ): ShowcaseProject[] {
    const mapBySig = new Map<string, ShowcaseProject>();

    for (const item of [...primaryList, ...secondaryList]) {
      if (!item || !item.title) continue;
      const sig = this.normalizeProjectSignature(item);
      const existing = mapBySig.get(sig);
      if (!existing) {
        mapBySig.set(sig, {
          ...item,
          reviews: Array.isArray(item.reviews) ? [...item.reviews] : [],
        });
      } else {
        // Merge reviews by reviewerName (case-insensitive) and take max likes
        const mergedReviews = [...(existing.reviews || [])];
        for (const rev of item.reviews || []) {
          const revHas = mergedReviews.some(
            (r) =>
              r.reviewerName.trim().toLowerCase() ===
              rev.reviewerName.trim().toLowerCase(),
          );
          if (!revHas) {
            mergedReviews.push(rev);
          }
        }
        mapBySig.set(sig, {
          ...existing,
          likes: Math.max(Number(existing.likes) || 0, Number(item.likes) || 0),
          thumbnailUrl: existing.thumbnailUrl || item.thumbnailUrl || null,
          reviews: mergedReviews,
        });
      }
    }

    return Array.from(mapBySig.values()).sort((a, b) => {
      const timeA = Date.parse(String(a.createdAt || '')) || 0;
      const timeB = Date.parse(String(b.createdAt || '')) || 0;
      return timeB - timeA;
    });
  }

  private async loadProjects(silent = false) {
    // Fetch BOTH Cloud Firestore and backend /api/projects in parallel so all devices see all uploaded projects
    const [firestoreResult, apiResult] = await Promise.allSettled([
      fetchProjectsFromFirestore(),
      fetch('/api/projects').then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { projects?: ShowcaseProject[] };
        return Array.isArray(data.projects) ? data.projects : [];
      }),
    ]);

    const firestoreList =
      firestoreResult.status === 'fulfilled' && Array.isArray(firestoreResult.value)
        ? firestoreResult.value
        : null;
    const apiList =
      apiResult.status === 'fulfilled' && Array.isArray(apiResult.value)
        ? apiResult.value.map((p) => ({
            ...p,
            reviews: Array.isArray(p.reviews) ? p.reviews : [],
          }))
        : null;

    if (firestoreList && firestoreList.length > 0) {
      this.lastFirestoreProjects = firestoreList;
    }
    if (apiList && apiList.length > 0) {
      this.lastApiProjects = apiList;
    }

    // Bidirectional background sync:
    // 1. Any project in /api/projects missing from Firestore -> save to Firestore
    if (apiList && apiList.length > 0 && firestoreList) {
      for (const apiProj of apiList) {
        const sig = this.normalizeProjectSignature(apiProj);
        const inFirestore = firestoreList.some(
          (fp) => fp.id === apiProj.id || this.normalizeProjectSignature(fp) === sig,
        );
        if (!inFirestore) {
          void saveProjectToFirestore(apiProj);
        }
      }
    }

    // 2. Any project in Firestore missing from /api/projects -> POST to /api/projects
    if (firestoreList && firestoreList.length > 0 && apiList) {
      for (const fsProj of firestoreList) {
        const sig = this.normalizeProjectSignature(fsProj);
        const inApi = apiList.some(
          (ap) => ap.id === fsProj.id || this.normalizeProjectSignature(ap) === sig,
        );
        if (!inApi) {
          void fetch('/api/projects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fsProj),
          }).catch(() => {});
        }
      }
    }

    const merged = this.mergeAndDeduplicateProjects(
      this.lastFirestoreProjects,
      this.lastApiProjects,
    );

    if (merged.length > 0) {
      const changed = JSON.stringify(merged) !== JSON.stringify(this.projects);
      this.projects = merged;
      this.saveLocalFallback(this.projects);
      if (!silent || changed) {
        this.refreshAllProjectViews();
      }
      return;
    }

    // 3. Fallback if both cloud stores are empty/offline on first boot
    if (!silent) {
      this.projects = this.loadLocalFallback();
      if (firestoreList && firestoreList.length === 0) {
        for (const proj of this.projects) {
          void saveProjectToFirestore(proj);
        }
      }
      this.refreshAllProjectViews();
    }
  }

  private refreshAllProjectViews() {
    this.updateStats();
    this.renderLeaderboard();
    this.renderProjectsGrid();
  }

  private getProjectRatingStats(project: ShowcaseProject): {
    avgStars: number;
    reviewCount: number;
    totalStars: number;
  } {
    const reviews = Array.isArray(project.reviews) ? project.reviews : [];
    const reviewCount = reviews.length;
    if (reviewCount === 0) {
      return { avgStars: 0, reviewCount: 0, totalStars: 0 };
    }
    const totalStars = reviews.reduce(
      (sum, r) => sum + Math.max(1, Math.min(5, Number(r.stars) || 5)),
      0,
    );
    const avgStars = Number((totalStars / reviewCount).toFixed(2));
    return { avgStars, reviewCount, totalStars };
  }

  private renderStarString(avgStars: number): string {
    const rounded = Math.round(avgStars);
    let out = '';
    for (let i = 1; i <= 5; i++) {
      out += i <= rounded ? '★' : '☆';
    }
    return out;
  }

  private isProjectFlaggedAsSensitive(project: ShowcaseProject): boolean {
    if (!this.moderationConfig.enabled) return false;
    const res = checkProjectSubmissionModeration(
      {
        title: project.title,
        author: project.author,
        webappUrl: project.webappUrl,
        thumbnailUrl: project.thumbnailUrl,
        description: project.description,
      },
      this.moderationConfig,
    );
    return res.blocked;
  }

  private getFilteredProjects(): ShowcaseProject[] {
    const query = this.searchQuery.trim().toLowerCase();
    return this.projects.filter((project) => {
      if (
        this.moderationConfig.enabled &&
        this.moderationConfig.hideFlaggedFromPublic &&
        this.isProjectFlaggedAsSensitive(project)
      ) {
        return false;
      }

      const matchesFilter =
        this.activeFilter === 'all' ||
        (Array.isArray(project.features) &&
          project.features.includes(this.activeFilter));

      if (!matchesFilter) return false;
      if (!query) return true;

      const titleMatch = project.title.toLowerCase().includes(query);
      const authorMatch = project.author.toLowerCase().includes(query);
      const descMatch = project.description.toLowerCase().includes(query);
      return titleMatch || authorMatch || descMatch;
    });
  }

  private renderShell() {
    this.root.innerHTML = `
      <div class="min-h-screen flex flex-col bg-[#0B0F19] text-slate-100">
        <!-- Strictly 3-Zone Top Navigation Bar -->
        <header class="sticky top-0 z-30 flex items-center justify-between gap-6 px-6 lg:px-12 py-4 bg-[#0B0F19]/95 border-b border-white/10">
          <a href="#" class="text-lg font-bold tracking-tight text-white font-display whitespace-nowrap shrink-0">
            NVIDIA JetBot 3D Hub
          </a>

          <nav class="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300">
            <a href="#hero-stage" class="hover:text-[#76B900] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0">Mô hình 3D & Giả lập</a>
            <a href="#leaderboard-section" class="hover:text-[#76B900] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0">Bảng xếp hạng ★</a>
            <a href="#showcase-grid" class="hover:text-[#76B900] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0">Danh sách dự án</a>
          </nav>

          <div class="flex items-center gap-2.5 shrink-0">
            <button
              id="open-security-shield-btn"
              type="button"
              title="Xem trạng thái Lá chắn Bảo mật An ninh Đa lớp (Chống Hacker / XSS / Brute-Force)"
              class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/40 transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1"
            >
              <span>🛡️</span>
              <span class="hidden sm:inline">Bảo mật</span>
            </button>
            <div id="header-host-auth-slot"></div>
            <button
              id="top-submit-btn"
              type="button"
              class="px-4 py-2 text-xs font-semibold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              + Đăng tải Webapp của bạn
            </button>
          </div>
        </header>

        <!-- Main Container -->
        <main class="flex-1 max-w-[1360px] w-full mx-auto px-6 lg:px-12 pt-8 pb-20 space-y-16">
          <!-- Hero Section with Split 2-Column Interactive 3D Stage -->
          <section id="hero-stage" class="space-y-6">
            <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
              <!-- Left Column: Proposition & Actions -->
              <div class="lg:col-span-5 nv-surface rounded-2xl p-7 lg:p-9 flex flex-col justify-between gap-6">
                <div class="space-y-4">
                  <div class="text-xs font-medium text-[#76B900] tracking-wide">
                    Cổng trưng bày dự án Robotics & Mô hình 3D học thuật
                  </div>
                  <h1 class="text-3xl sm:text-4xl lg:text-[42px] font-bold tracking-tight text-white leading-[1.15]">
                    NVIDIA JetBot 3D Showcase Hub
                  </h1>
                  <p class="text-sm sm:text-base text-slate-300 leading-relaxed">
                    Nơi quy tụ các mô hình robot tự hành <strong class="text-white font-semibold">NVIDIA JetBot 3D</strong> chân thực từ các nhóm học sinh: cho phép cộng đồng trải nghiệm trực tiếp trên tab mới, chấm điểm <strong class="text-[#76B900]">1 đến 5 sao theo tên</strong> và vinh danh trên bảng xếp hạng.
                  </p>
                </div>

                <div class="space-y-4 pt-2 border-t border-white/10">
                  <div class="flex flex-wrap items-center gap-3">
                    <button
                      id="hero-submit-btn"
                      type="button"
                      class="px-5 py-2.5 text-sm font-semibold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      + Đăng tải Webapp của bạn
                    </button>
                    <button
                      id="hero-fullscreen-sim-btn"
                      type="button"
                      class="px-4 py-2.5 text-sm font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/15 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Mở buồng lái 3D toàn màn hình
                    </button>
                  </div>

                  <!-- User Authentication Bar -->
                  <div id="auth-status-bar" class="pt-2 flex items-center justify-between gap-3 text-xs text-slate-400"></div>
                </div>
              </div>

              <!-- Right Column: Interactive Three.js 3D NVIDIA JetBot Viewport -->
              <div class="lg:col-span-7 bg-[#243046] border border-slate-400/35 shadow-xl rounded-2xl overflow-hidden relative min-h-[440px] lg:min-h-[500px] flex flex-col">
                <!-- Top Viewport HUD Row (Flex wrap so left & right badges never overlap) -->
                <div class="absolute top-3 left-3 right-3 z-10 pointer-events-none flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2 text-xs text-slate-100 bg-slate-800/95 px-3 py-1.5 rounded-lg border border-slate-400/40 shadow-md shrink-0">
                    <span class="font-semibold text-white">Waveshare JetBot ROS + RPLIDAR A1</span>
                    <span aria-hidden="true" class="text-slate-400">·</span>
                    <span id="hero-telemetry-readout" class="font-mono-tabular text-[#90E000] font-semibold">0.00 m/s · 0 RPM</span>
                  </div>

                  <div
                    id="hero-selected-part-banner"
                    class="text-xs font-medium text-[#90E000] bg-slate-800/95 px-3 py-1.5 rounded-lg border border-[#76B900]/60 shadow-md max-w-full truncate"
                  >
                    Nhấp vào linh kiện 3D hoặc dùng phím WASD để lái thử
                  </div>
                </div>

                <!-- Isolated WebGL Mount Container -->
                <div id="hero-webgl-container" class="w-full h-full flex-1 min-h-[440px] cursor-grab active:cursor-grabbing"></div>

                <!-- Unified Collapsible Bottom Control Dock (Zero backdrop-filter over WebGL) -->
                <div
                  id="hero-control-dock-wrapper"
                  class="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 w-[94%] max-w-[680px] transition-transform duration-200"
                >
                  <div class="flex justify-center mb-1">
                    <button
                      id="hero-dock-toggle-btn"
                      type="button"
                      class="px-3.5 py-1 text-[11px] font-semibold text-slate-100 bg-slate-800/95 hover:bg-slate-700 hover:text-white border border-slate-400/40 rounded-t-md cursor-pointer whitespace-nowrap shadow"
                    >
                      ▾ Thu gọn bảng điều khiển (H)
                    </button>
                  </div>
                  <div
                    id="hero-control-dock-body"
                    class="bg-slate-800/95 border border-slate-400/40 shadow-xl rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <!-- Exploded View Slider -->
                    <div class="flex items-center gap-2.5 min-w-[180px] flex-1">
                      <label for="hero-explode-slider" class="text-white font-semibold whitespace-nowrap">
                        Phân rã 3D:
                      </label>
                      <input
                        id="hero-explode-slider"
                        type="range"
                        min="0"
                        max="100"
                        value="0"
                        class="nv-slider w-full"
                      />
                      <span id="hero-explode-value" class="font-mono-tabular font-bold text-[#90E000] w-9 text-right">0%</span>
                    </div>

                    <!-- Camera Presets -->
                    <div class="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-400/35">
                      <button type="button" data-hero-cam="orbit" class="px-2.5 py-1 rounded text-xs font-semibold bg-[#76B900] text-slate-950 whitespace-nowrap cursor-pointer">Xoay 360°</button>
                      <button type="button" data-hero-cam="front" class="px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer">Camera CSI</button>
                      <button type="button" data-hero-cam="top" class="px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer">Tháp LiDAR</button>
                      <button type="button" data-hero-cam="follow" class="px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer">Lái WASD</button>
                    </div>

                    <!-- RPLIDAR A1 Turret Toggle + Chassis Finish Swatches -->
                    <div class="flex flex-wrap items-center gap-1.5 w-full justify-between pt-2.5 border-t border-slate-400/30">
                      <div class="flex items-center gap-1.5">
                        <button
                          id="hero-toggle-lidar-btn"
                          type="button"
                          class="px-3 py-1 rounded text-xs font-semibold bg-[#76B900]/25 text-[#90E000] border border-[#76B900]/70 whitespace-nowrap cursor-pointer"
                        >
                          Tháp RPLIDAR: Bật
                        </button>
                      </div>

                      <div class="flex items-center gap-1.5">
                        <button type="button" data-hero-finish="nvidia" title="Nhôm Xanh Lá Anodized (Chuẩn thực tế)" class="w-5 h-5 rounded-full bg-[#38a169] border-2 border-[#90E000] cursor-pointer"></button>
                        <button type="button" data-hero-finish="obsidian" title="Đen Không Gian" class="w-5 h-5 rounded-full bg-slate-800 border border-slate-300/60 cursor-pointer"></button>
                        <button type="button" data-hero-finish="titanium" title="Xám Titan" class="w-5 h-5 rounded-full bg-slate-300 border border-white/60 cursor-pointer"></button>
                        <button id="hero-reset-pose-btn" type="button" class="ml-1 px-2.5 py-1 text-slate-100 font-medium hover:text-white bg-slate-700/90 hover:bg-slate-600 rounded border border-slate-400/40 whitespace-nowrap cursor-pointer">Đặt lại</button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Full-Width 4-Column Quick Statistics Strip Below Hero Split -->
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div class="nv-surface rounded-xl p-5">
                <div class="text-xs text-slate-400">Tổng số dự án đã nộp</div>
                <div id="stat-total-projects" class="mt-1 text-2xl sm:text-3xl font-bold text-white font-mono-tabular">0</div>
                <div class="mt-1 text-xs text-slate-400">Đồng bộ trực tiếp trên cổng trưng bày</div>
              </div>
              <div class="nv-surface rounded-xl p-5">
                <div class="text-xs text-slate-400">Dự án có giả lập điều khiển</div>
                <div id="stat-sim-projects" class="mt-1 text-2xl sm:text-3xl font-bold text-[#76B900] font-mono-tabular">0</div>
                <div class="mt-1 text-xs text-slate-400">Hỗ trợ lái thử & kiểm tra động học</div>
              </div>
              <div class="nv-surface rounded-xl p-5">
                <div class="text-xs text-slate-400">Điểm đánh giá trung bình</div>
                <div id="stat-avg-rating" class="mt-1 text-2xl sm:text-3xl font-bold text-amber-400 font-mono-tabular">5.0 ★</div>
                <div class="mt-1 text-xs text-slate-400">Thang điểm 1 đến 5 sao cộng đồng</div>
              </div>
              <div class="nv-surface rounded-xl p-5">
                <div class="text-xs text-slate-400">Tổng lượt chấm sao theo tên</div>
                <div id="stat-total-reviews" class="mt-1 text-2xl sm:text-3xl font-bold text-white font-mono-tabular">0</div>
                <div class="mt-1 text-xs text-slate-400">Đánh giá minh bạch từ người xem</div>
              </div>
            </div>
          </section>

          <!-- Highest-Rated Projects Leaderboard Section -->
          <section id="leaderboard-section" class="space-y-6 pt-4 border-t border-white/10">
            <div class="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div class="text-xs font-semibold text-[#76B900] tracking-wide uppercase">
                  Bảng Vàng Cộng Đồng
                </div>
                <h2 class="mt-1 text-2xl sm:text-3xl font-bold text-white">
                  Bảng xếp hạng các dự án được đánh giá cao nhất
                </h2>
                <p class="mt-1 text-sm text-slate-400">
                  Xếp hạng tự động theo điểm trung bình (1–5 sao) và tổng số lượt đánh giá từ các thành viên.
                </p>
              </div>
              <div class="text-xs text-slate-400 font-mono-tabular">
                Cập nhật theo thời gian thực khi có người chấm sao mới
              </div>
            </div>

            <div id="leaderboard-container" class="space-y-3.5"></div>
          </section>

          <!-- Filter & Search Section + Project Showcase Grid -->
          <section id="showcase-grid" class="space-y-6 pt-4 border-t border-white/10">
            <div class="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-white/10 pb-5">
              <div>
                <h2 class="text-2xl sm:text-3xl font-bold text-white">
                  Danh sách các dự án NVIDIA JetBot 3D đã nộp
                </h2>
                <p class="mt-1 text-sm text-slate-400">
                  Nhấn <strong class="text-white">Trải nghiệm trực tiếp</strong> để mở webapp qua tab mới, hoặc nhấn <strong class="text-[#76B900]">★ Đánh giá (1–5 sao)</strong> để ghi tên và chấm điểm cho dự án.
                </p>
              </div>
              <div class="text-xs text-slate-400 font-mono-tabular" id="filtered-count-label">
                Hiển thị 0 dự án
              </div>
            </div>

            <!-- Search Input & Segmented Feature Filter Bar -->
            <div class="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
              <!-- Search Input -->
              <div class="relative flex-1 max-w-md">
                <input
                  id="project-search-input"
                  type="search"
                  placeholder="Tìm kiếm theo tên dự án, tên tác giả hoặc nhóm..."
                  class="w-full pl-4 pr-9 py-2.5 text-sm bg-[#161F30] text-white placeholder-slate-400 rounded-lg border border-white/10 focus:outline-none focus:border-[#76B900]"
                />
              </div>

              <!-- Interactive Segmented Filter Tabs -->
              <div
                id="feature-filter-tabs"
                class="flex items-center gap-1.5 p-1.5 bg-[#161F30] rounded-xl border border-white/10 overflow-x-auto"
              >
                <button type="button" data-filter="all" class="px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer bg-[#76B900] text-slate-950">
                  Tất cả
                </button>
                <button type="button" data-filter="model_3d" class="px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer text-slate-300 hover:text-white">
                  Đồ họa 3D chân thực
                </button>
                <button type="button" data-filter="control_sim" class="px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer text-slate-300 hover:text-white">
                  Giả lập điều khiển
                </button>
                <button type="button" data-filter="assembly_guide" class="px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer text-slate-300 hover:text-white">
                  Hướng dẫn lắp ráp
                </button>
                <button type="button" data-filter="component_specs" class="px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer text-slate-300 hover:text-white">
                  Chi tiết linh kiện
                </button>
              </div>
            </div>

            <!-- Project Cards Grid -->
            <div id="projects-grid-container" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6"></div>
          </section>
        </main>

        <!-- Quiet Footer -->
        <footer class="border-t border-white/10 py-8 px-6 lg:px-12 text-xs text-slate-400">
          <div class="max-w-[1360px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <span class="font-semibold text-slate-200">NVIDIA JetBot 3D Showcase Hub</span>
              <span aria-hidden="true"> · </span>
              <span>Nền tảng trưng bày & đánh giá dự án STEM Robotics 3D</span>
            </div>
            <div class="flex items-center gap-6">
              <a href="#hero-stage" class="hover:text-white transition-colors">Mô hình 3D</a>
              <a href="#leaderboard-section" class="hover:text-white transition-colors">Bảng xếp hạng</a>
              <a href="#showcase-grid" class="hover:text-white transition-colors">Danh sách dự án</a>
            </div>
          </div>
        </footer>

        <!-- Full-Screen 3D Simulator Modal -->
        <div
          id="live-preview-modal"
          class="fixed inset-0 z-50 hidden bg-[#0B0F19] flex-col"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- 1-5 Star Project Rating Modal (By Reviewer Name) -->
        <div
          id="rating-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- Host Delete Project Confirmation Modal -->
        <div
          id="delete-confirm-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- Validated Submission Modal -->
        <div
          id="submission-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- In-App Host Login Modal (Works on Vercel without popups) -->
        <div
          id="host-login-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- Edit Project Thumbnail Modal (Change or adjust image after project link is posted) -->
        <div
          id="edit-thumbnail-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- Host Background Music Manager Modal -->
        <div
          id="music-manager-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- Multi-Layer Security Shield Status Modal -->
        <div
          id="security-shield-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- Host Sensitive Content Moderation Filter Modal -->
        <div
          id="moderation-manager-modal"
          class="fixed inset-0 z-50 hidden bg-black/80 items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
        ></div>

        <!-- Hidden YouTube IFrame API Background Audio Mount (256x144 off-screen to satisfy YouTube minimum 200x112 viewport requirement) -->
        <div
          id="yt-hidden-player-host"
          class="fixed -left-[9999px] bottom-0 w-[256px] h-[144px] pointer-events-none overflow-hidden"
          aria-hidden="true"
        >
          <div id="yt-bg-player-frame"></div>
        </div>

        <!-- Floating Corner Mini Music Player (Bottom-Left) -->
        <div
          id="floating-music-widget"
          class="fixed bottom-4 left-4 z-40 flex flex-col items-start gap-2 max-w-[calc(100vw-2rem)]"
        ></div>

        <!-- Toast Feedback Container -->
        <div
          id="toast-container"
          class="fixed bottom-5 right-5 z-50 pointer-events-none flex flex-col gap-2"
        ></div>
      </div>
    `;

    this.bindShellEvents();
    this.updateAuthBar();
    this.updateHeaderHostControls();
    this.renderFloatingMusicWidget();
  }

  private updateHeaderHostControls() {
    const slot = document.getElementById('header-host-auth-slot');
    if (!slot) return;

    if (this.isHostAuthenticated()) {
      slot.innerHTML = `
        <div class="flex items-center gap-2">
          <button
            id="header-moderation-btn"
            type="button"
            title="Lọc bài nhạy cảm & Quản lý từ khóa cấm (Quyền Host)"
            class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-500/20 hover:bg-rose-500 text-rose-200 hover:text-white border border-rose-500/50 transition-colors cursor-pointer whitespace-nowrap"
          >
            🚫 Lọc bài nhạy cảm
          </button>
          <button
            id="header-add-music-btn"
            type="button"
            class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#76B900]/20 hover:bg-[#76B900] text-[#90E000] hover:text-slate-950 border border-[#76B900]/60 transition-colors cursor-pointer whitespace-nowrap"
          >
            🎵 + Thêm nhạc nền
          </button>
          <button
            id="header-signout-btn"
            type="button"
            class="px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer whitespace-nowrap"
          >
            Đăng xuất
          </button>
        </div>
      `;
      document
        .getElementById('header-moderation-btn')
        ?.addEventListener('click', () => this.openHostModerationModal());
      document
        .getElementById('header-add-music-btn')
        ?.addEventListener('click', () => this.openHostMusicManagerModal());
      document
        .getElementById('header-signout-btn')
        ?.addEventListener('click', () => void this.handleSignOut());
    } else if (this.getActiveUserDisplay()) {
      slot.innerHTML = '';
    } else {
      slot.innerHTML = `
        <button
          id="header-signin-btn"
          type="button"
          class="px-3 py-2 text-xs font-medium text-slate-200 hover:text-white bg-white/10 hover:bg-white/15 border border-white/20 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
        >
          Đăng nhập Host
        </button>
      `;
      document
        .getElementById('header-signin-btn')
        ?.addEventListener('click', () => this.handleGoogleSignIn());
    }
    this.renderFloatingMusicWidget();
  }

  private bindShellEvents() {
    document
      .getElementById('open-security-shield-btn')
      ?.addEventListener('click', () => void this.openSecurityShieldModal());
    document
      .getElementById('top-submit-btn')
      ?.addEventListener('click', () => this.openSubmitModal());
    document
      .getElementById('hero-submit-btn')
      ?.addEventListener('click', () => this.openSubmitModal());
    document
      .getElementById('hero-fullscreen-sim-btn')
      ?.addEventListener('click', () => {
        const defaultProj =
          this.projects[0] || FALLBACK_SHOWCASE_PROJECTS[0];
        this.openPreviewModal(defaultProj);
      });

    // Search input
    const searchInput = document.getElementById(
      'project-search-input',
    ) as HTMLInputElement | null;
    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.renderProjectsGrid();
    });

    // Filter tabs
    const filterContainer = document.getElementById('feature-filter-tabs');
    filterContainer?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest(
        'button[data-filter]',
      ) as HTMLButtonElement | null;
      if (!btn) return;
      const filter = btn.dataset.filter as FilterKey;
      this.setFilter(filter);
    });

    // Hero 3D controls
    const explodeSlider = document.getElementById(
      'hero-explode-slider',
    ) as HTMLInputElement | null;
    const explodeValue = document.getElementById('hero-explode-value');
    explodeSlider?.addEventListener('input', () => {
      const val = Number(explodeSlider.value);
      this.heroExplodeRatio = val / 100;
      if (explodeValue) explodeValue.textContent = `${val}%`;
      this.heroSimulator?.setExplodeRatio(this.heroExplodeRatio);
    });

    document
      .getElementById('hero-dock-toggle-btn')
      ?.addEventListener('click', () => this.toggleHeroDock());

    document
      .getElementById('hero-reset-pose-btn')
      ?.addEventListener('click', () => {
        this.heroExplodeRatio = 0;
        if (explodeSlider) explodeSlider.value = '0';
        if (explodeValue) explodeValue.textContent = '0%';
        this.heroSimulator?.resetPose();
        this.updateHeroCamButtons('orbit');
      });

    document
      .querySelectorAll<HTMLButtonElement>('button[data-hero-cam]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const preset = btn.dataset.heroCam as CameraPreset;
          this.heroCameraPreset = preset;
          this.heroSimulator?.setCameraPreset(preset);
          this.updateHeroCamButtons(preset);
        });
      });

    const lidarToggleBtn = document.getElementById('hero-toggle-lidar-btn');

    lidarToggleBtn?.addEventListener('click', () => {
      this.heroLidarAttached = !this.heroLidarAttached;
      this.heroSimulator?.setLidarAttached(this.heroLidarAttached);
      lidarToggleBtn.textContent = this.heroLidarAttached
        ? 'Tháp RPLIDAR: Bật'
        : 'Tháp RPLIDAR: Đã tháo';
      lidarToggleBtn.className = this.heroLidarAttached
        ? 'px-3 py-1 rounded text-xs font-semibold bg-[#76B900]/25 text-[#90E000] border border-[#76B900]/70 whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 rounded text-xs font-medium bg-slate-700/80 text-slate-200 border border-slate-400/40 whitespace-nowrap cursor-pointer';
    });

    document
      .querySelectorAll<HTMLButtonElement>('button[data-hero-finish]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const finish = btn.dataset.heroFinish as ChassisFinish;
          this.heroFinish = finish;
          this.heroSimulator?.setChassisFinish(finish);
          document
            .querySelectorAll<HTMLButtonElement>('button[data-hero-finish]')
            .forEach((b) => {
              const active = b.dataset.heroFinish === finish;
              b.className = `w-5 h-5 rounded-full cursor-pointer ${
                b.dataset.heroFinish === 'obsidian'
                  ? 'bg-slate-800'
                  : b.dataset.heroFinish === 'nvidia'
                    ? 'bg-[#38a169]'
                    : 'bg-slate-300'
              } ${active ? 'border-2 border-[#90E000]' : 'border border-slate-300/60'}`;
            });
        });
      });
  }

  private updateHeroCamButtons(activePreset: CameraPreset) {
    document
      .querySelectorAll<HTMLButtonElement>('button[data-hero-cam]')
      .forEach((btn) => {
        const isCurrent = btn.dataset.heroCam === activePreset;
        btn.className = isCurrent
          ? 'px-2.5 py-1 rounded text-xs font-semibold bg-[#76B900] text-slate-950 whitespace-nowrap cursor-pointer'
          : 'px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer';
      });
  }

  private toggleHeroDock() {
    this.heroDockCollapsed = !this.heroDockCollapsed;
    const body = document.getElementById('hero-control-dock-body');
    const btn = document.getElementById('hero-dock-toggle-btn');
    if (body && btn) {
      if (this.heroDockCollapsed) {
        body.classList.add('hidden');
        btn.textContent = '▴ Mở bảng điều khiển 3D (H)';
      } else {
        body.classList.remove('hidden');
        btn.textContent = '▾ Thu gọn bảng điều khiển (H)';
      }
    }
  }

  private mountHeroSimulator() {
    const container = document.getElementById('hero-webgl-container');
    if (!container) return;

    this.heroSimulator?.dispose();
    this.heroSimulator = new JetBotSimulator3D(container, {
      initialExplode: 0,
      autoTurntable: true,
      onTelemetryUpdate: (telemetry: JetBotTelemetry) => {
        const el = document.getElementById('hero-telemetry-readout');
        if (el) {
          const avgRpm = Math.round(
            (Math.abs(telemetry.leftRpm) + Math.abs(telemetry.rightRpm)) / 2,
          );
          el.textContent = `${telemetry.linearVelocity.toFixed(2)} m/s · ${avgRpm} RPM`;
        }
      },
      onPartSelect: (partKey: string | null) => {
        const banner = document.getElementById('hero-selected-part-banner');
        if (banner) {
          const matched = JETBOT_COMPONENT_SPECS.find(
            (s) => s.partKey === partKey,
          );
          banner.textContent = matched
            ? `Đang chọn: ${matched.name}`
            : 'Nhấp vào linh kiện 3D hoặc dùng phím WASD để lái thử';
        }
      },
    });
  }

  private updateAuthBar() {
    const container = document.getElementById('auth-status-bar');
    if (!container) return;

    const activeUser = this.getActiveUserDisplay();
    if (activeUser) {
      const name = activeUser.displayName;
      const isHost = this.isHostAuthenticated();
      container.innerHTML = `
        <div class="flex flex-wrap items-center gap-2 text-slate-300">
          <span>${isHost ? 'Tài khoản Host quản trị:' : 'Tài khoản đã đăng nhập:'} <strong class="${isHost ? 'text-[#76B900]' : 'text-white'}">${this.escapeHtml(name)}</strong></span>
          ${
            isHost
              ? `
                <button id="authbar-moderation-btn" type="button" class="px-2.5 py-1 rounded-md bg-rose-500/20 hover:bg-rose-500 text-rose-200 hover:text-white border border-rose-500/50 text-xs font-semibold transition-colors cursor-pointer">🚫 Lọc bài nhạy cảm</button>
                <button id="authbar-add-music-btn" type="button" class="px-2.5 py-1 rounded-md bg-[#76B900]/20 hover:bg-[#76B900] text-[#90E000] hover:text-slate-950 border border-[#76B900]/50 text-xs font-semibold transition-colors cursor-pointer">🎵 + Thêm nhạc nền</button>
              `
              : ''
          }
        </div>
        <button
          id="sign-out-btn"
          type="button"
          class="text-xs text-slate-400 hover:text-white underline underline-offset-4 cursor-pointer whitespace-nowrap"
        >
          Đăng xuất
        </button>
      `;
      document
        .getElementById('authbar-moderation-btn')
        ?.addEventListener('click', () => this.openHostModerationModal());
      document
        .getElementById('authbar-add-music-btn')
        ?.addEventListener('click', () => this.openHostMusicManagerModal());
      document
        .getElementById('sign-out-btn')
        ?.addEventListener('click', () => void this.handleSignOut());
    } else {
      container.innerHTML = `
        <span>Khách có thể dùng mọi tính năng · Chỉ tài khoản Host mới có quyền xóa dự án</span>
        <button
          id="google-signin-btn"
          type="button"
          class="px-3 py-1 text-xs font-medium text-white bg-white/10 hover:bg-white/15 border border-white/15 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          Đăng nhập Host
        </button>
      `;
      document
        .getElementById('google-signin-btn')
        ?.addEventListener('click', () => this.handleGoogleSignIn());
    }
  }

  private setFilter(filter: FilterKey) {
    this.activeFilter = filter;
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      '#feature-filter-tabs button[data-filter]',
    );
    buttons.forEach((btn) => {
      const isSelected = btn.dataset.filter === filter;
      btn.className = isSelected
        ? 'px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer bg-[#76B900] text-slate-950'
        : 'px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer text-slate-300 hover:text-white';
    });
    this.renderProjectsGrid();
  }

  private updateStats() {
    const total = this.projects.length;
    const simCount = this.projects.filter(
      (p) => Array.isArray(p.features) && p.features.includes('control_sim'),
    ).length;

    let allStarsSum = 0;
    let totalReviewsCount = 0;
    for (const proj of this.projects) {
      const stats = this.getProjectRatingStats(proj);
      allStarsSum += stats.totalStars;
      totalReviewsCount += stats.reviewCount;
    }
    const overallAvg =
      totalReviewsCount > 0
        ? (allStarsSum / totalReviewsCount).toFixed(1)
        : '5.0';

    const elTotal = document.getElementById('stat-total-projects');
    const elSim = document.getElementById('stat-sim-projects');
    const elAvgRating = document.getElementById('stat-avg-rating');
    const elTotalReviews = document.getElementById('stat-total-reviews');

    if (elTotal) elTotal.textContent = String(total);
    if (elSim) elSim.textContent = String(simCount);
    if (elAvgRating) elAvgRating.textContent = `${overallAvg} ★`;
    if (elTotalReviews) elTotalReviews.textContent = String(totalReviewsCount);
  }

  // =========================================================================
  // HIGHEST-RATED PROJECTS LEADERBOARD
  // =========================================================================
  private renderLeaderboard() {
    const container = document.getElementById('leaderboard-container');
    if (!container) return;

    const visibleProjects = this.projects.filter((project) => {
      if (
        this.moderationConfig.enabled &&
        this.moderationConfig.hideFlaggedFromPublic &&
        this.isProjectFlaggedAsSensitive(project)
      ) {
        return false;
      }
      return true;
    });

    const ranked = [...visibleProjects]
      .map((project) => ({
        project,
        stats: this.getProjectRatingStats(project),
      }))
      .sort((a, b) => {
        if (b.stats.avgStars !== a.stats.avgStars) {
          return b.stats.avgStars - a.stats.avgStars;
        }
        if (b.stats.reviewCount !== a.stats.reviewCount) {
          return b.stats.reviewCount - a.stats.reviewCount;
        }
        return (Number(b.project.likes) || 0) - (Number(a.project.likes) || 0);
      });

    if (ranked.length === 0) {
      container.innerHTML = `
        <div class="nv-surface rounded-xl p-8 text-center text-sm text-slate-400">
          Chưa có dự án nào trong bảng xếp hạng.
        </div>
      `;
      return;
    }

    container.innerHTML = ranked
      .map(({ project, stats }, idx) => {
        const rank = idx + 1;
        const thumbSrc = this.resolveProjectThumbnail(project.thumbnailUrl);

        const rankBadgeStyle =
          rank === 1
            ? 'bg-amber-400 text-slate-950 font-extrabold ring-2 ring-amber-300/60'
            : rank === 2
              ? 'bg-slate-200 text-slate-950 font-bold'
              : rank === 3
                ? 'bg-amber-700 text-white font-bold'
                : 'bg-[#0B0F19] text-slate-300 border border-white/15 font-semibold';

        const rowHighlight =
          rank === 1
            ? 'border-[#76B900]/60 bg-gradient-to-r from-[#161F30] via-[#161F30] to-[#76B900]/10'
            : '';

        const recentReviewers = (project.reviews || [])
          .slice(0, 3)
          .map((r) => `${r.reviewerName} (${r.stars}★)`)
          .join(' · ');

        return `
          <div class="nv-surface rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 ${rowHighlight}">
            <div class="flex items-center gap-4 min-w-0 flex-1">
              <!-- Rank Number -->
              <div class="w-10 h-10 rounded-xl flex items-center justify-center text-sm font-mono-tabular shrink-0 ${rankBadgeStyle}">
                #${rank}
              </div>

              <!-- Thumbnail -->
              <img
                src="${this.escapeHtml(thumbSrc)}"
                alt="${this.escapeHtml(project.title)}"
                referrerpolicy="no-referrer"
                loading="lazy"
                class="w-16 h-12 sm:w-20 sm:h-14 rounded-lg object-cover border border-white/10 shrink-0 bg-[#0B0F19]"
                onerror="this.onerror=null;this.src='${DEFAULT_JETBOT_THUMBNAIL}';"
              />

              <!-- Title, Author & Reviewer Names -->
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <h3 class="text-base sm:text-lg font-bold text-white truncate">
                    ${this.escapeHtml(project.title)}
                  </h3>
                  ${
                    rank === 1
                      ? '<span class="text-[11px] font-semibold text-[#76B900]">★ Dẫn đầu bảng xếp hạng</span>'
                      : ''
                  }
                </div>
                <div class="text-xs text-slate-300 truncate">
                  Tác giả / Nhóm: <span class="text-white font-medium">${this.escapeHtml(project.author)}</span>
                </div>
                <div class="text-xs text-slate-400 truncate">
                  ${
                    recentReviewers
                      ? `Người đánh giá gần đây: ${this.escapeHtml(recentReviewers)}`
                      : 'Chưa có lượt chấm sao — Hãy là người đầu tiên đánh giá!'
                  }
                </div>
              </div>
            </div>

            <!-- Right Column: Star Score Summary & Direct Actions -->
            <div class="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-4 w-full lg:w-auto pt-3 lg:pt-0 border-t lg:border-t-0 border-white/10 shrink-0">
              <div class="text-left lg:text-right">
                <div class="flex items-center lg:justify-end gap-1.5">
                  <span class="text-amber-400 text-sm tracking-tight">${this.renderStarString(stats.avgStars || 5)}</span>
                  <span class="text-lg font-bold text-white font-mono-tabular">
                    ${stats.reviewCount > 0 ? stats.avgStars.toFixed(1) : 'Mới'}
                  </span>
                  <span class="text-xs text-slate-400 font-mono-tabular">/ 5.0</span>
                </div>
                <div class="text-xs text-slate-400 font-mono-tabular">
                  ${stats.reviewCount} người đã đánh giá
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-2 shrink-0">
                <a
                  href="${this.escapeHtml(sanitizeSafeHttpUrl(project.webappUrl))}"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="px-3.5 py-2 text-xs font-semibold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors whitespace-nowrap"
                >
                  Trải nghiệm trực tiếp ↗
                </a>
                <button
                  type="button"
                  data-edit-thumb-id="${project.id}"
                  title="Đổi hoặc chỉnh sửa ảnh đại diện của dự án này"
                  class="px-3 py-2 text-xs font-semibold text-sky-300 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  🖼 Sửa ảnh
                </button>
                <button
                  type="button"
                  data-rate-id="${project.id}"
                  class="px-3.5 py-2 text-xs font-semibold text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  ★ Đánh giá (1–5 sao)
                </button>
                ${
                  this.isHostAuthenticated()
                    ? `
                  <button
                    type="button"
                    data-delete-id="${project.id}"
                    title="Quyền Host: Xóa dự án này"
                    class="px-3 py-2 text-xs font-semibold text-rose-300 bg-rose-500/15 hover:bg-rose-600 hover:text-white border border-rose-500/40 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Xóa
                  </button>
                `
                    : ''
                }
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    container
      .querySelectorAll<HTMLButtonElement>('button[data-edit-thumb-id]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.editThumbId);
          const proj = this.projects.find((p) => p.id === id);
          if (proj) {
            this.openEditThumbnailModal(proj);
          }
        });
      });

    container
      .querySelectorAll<HTMLButtonElement>('button[data-rate-id]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.rateId);
          const proj = this.projects.find((p) => p.id === id);
          if (proj) {
            this.openRatingModal(proj);
          }
        });
      });

    container
      .querySelectorAll<HTMLButtonElement>('button[data-delete-id]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.deleteId);
          const proj = this.projects.find((p) => p.id === id);
          if (proj) {
            this.openDeleteConfirmModal(proj);
          }
        });
      });
  }

  private renderProjectsGrid() {
    const container = document.getElementById('projects-grid-container');
    const countLabel = document.getElementById('filtered-count-label');
    if (!container) return;

    const filtered = this.getFilteredProjects();
    if (countLabel) {
      countLabel.textContent = `Hiển thị ${filtered.length} / ${this.projects.length} dự án`;
    }

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="col-span-full nv-surface rounded-2xl p-12 text-center space-y-4">
          <div class="text-lg font-semibold text-white">
            Không tìm thấy dự án NVIDIA JetBot 3D phù hợp
          </div>
          <p class="text-sm text-slate-400 max-w-md mx-auto">
            Thử thay đổi từ khóa tìm kiếm, đặt lại bộ lọc hoặc đăng tải dự án mới lên cổng trưng bày.
          </p>
          <div>
            <button
              id="reset-filters-btn"
              type="button"
              class="px-4 py-2 text-xs font-semibold text-slate-950 bg-[#76B900] rounded-lg hover:bg-[#86d100] transition-colors cursor-pointer"
            >
              Đặt lại bộ lọc
            </button>
          </div>
        </div>
      `;
      document
        .getElementById('reset-filters-btn')
        ?.addEventListener('click', () => {
          this.searchQuery = '';
          const searchInput = document.getElementById(
            'project-search-input',
          ) as HTMLInputElement | null;
          if (searchInput) searchInput.value = '';
          this.setFilter('all');
        });
      return;
    }

    container.innerHTML = filtered
      .map((project) => {
        const thumbSrc = this.resolveProjectThumbnail(project.thumbnailUrl);

        const featureTextList = (project.features || [])
          .map((key) => FEATURE_META[key]?.shortTag || key)
          .join(' · ');

        const stats = this.getProjectRatingStats(project);
        const recentReviews = (project.reviews || []).slice(0, 2);

        return `
          <article class="nv-surface rounded-2xl overflow-hidden flex flex-col justify-between group">
            <div>
              <!-- 4:3 Robotics Thumbnail with Measured Scrim & Resilient Fallback -->
              <div class="relative aspect-[4/3] w-full bg-[#0B0F19] overflow-hidden border-b border-white/10">
                <img
                  src="${this.escapeHtml(thumbSrc)}"
                  alt="${this.escapeHtml(project.title)}"
                  referrerpolicy="no-referrer"
                  loading="lazy"
                  class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                  onerror="this.onerror=null;this.src='${DEFAULT_JETBOT_THUMBNAIL}';"
                />
                <div class="absolute inset-0 bg-gradient-to-t from-[#0B0F19] via-transparent to-transparent opacity-80 pointer-events-none"></div>

                <!-- Edit Thumbnail Button on Top-Left of Card -->
                <button
                  type="button"
                  data-edit-thumb-id="${project.id}"
                  title="Đổi hoặc chỉnh sửa ảnh chụp màn hình của dự án này"
                  class="absolute top-3 left-3 z-10 px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-900/90 hover:bg-[#76B900] text-slate-100 hover:text-slate-950 border border-white/25 transition-colors cursor-pointer shadow"
                >
                  🖼 Sửa ảnh
                </button>

                ${
                  this.isHostAuthenticated()
                    ? `
                  <!-- Host Delete Button on Top-Right of Card -->
                  <button
                    type="button"
                    data-delete-id="${project.id}"
                    title="Quyền Host: Xóa dự án này"
                    class="absolute top-3 right-3 z-10 px-2.5 py-1 rounded-md text-xs font-semibold bg-rose-950/90 hover:bg-rose-600 text-rose-200 hover:text-white border border-rose-500/50 transition-colors cursor-pointer"
                  >
                    Xóa dự án
                  </button>
                `
                    : ''
                }

                <!-- Star Rating Overlay on Bottom-Left of Thumbnail -->
                <div class="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 text-xs">
                  <div class="px-2.5 py-1 rounded-md bg-[#0B0F19]/90 border border-white/15 flex items-center gap-1.5 font-mono-tabular">
                    <span class="text-amber-400">${this.renderStarString(stats.avgStars || 5)}</span>
                    <span class="font-bold text-white">${
                      stats.reviewCount > 0 ? stats.avgStars.toFixed(1) : 'Mới'
                    }</span>
                    <span class="text-slate-400">(${stats.reviewCount} đánh giá)</span>
                  </div>
                </div>
              </div>

              <!-- Card Content -->
              <div class="p-6 space-y-3">
                <div class="flex items-center justify-between gap-2 text-xs text-slate-400">
                  <span class="truncate font-medium text-slate-300">Tác giả: ${this.escapeHtml(project.author)}</span>
                </div>

                <h3 class="text-lg font-bold text-white leading-snug">
                  ${this.escapeHtml(project.title)}
                </h3>

                <p class="text-sm text-slate-300 line-clamp-3 leading-relaxed">
                  ${this.escapeHtml(project.description)}
                </p>

                <!-- Unboxed Feature Metadata List -->
                <div class="pt-1 text-xs text-[#76B900] leading-relaxed">
                  ${this.escapeHtml(featureTextList)}
                </div>

                <!-- Recent Named Reviewers Preview -->
                <div class="pt-2 border-t border-white/10 space-y-1 text-xs text-slate-400">
                  ${
                    recentReviews.length > 0
                      ? recentReviews
                          .map(
                            (r) => `
                        <div class="truncate">
                          <span class="text-amber-400 font-mono-tabular">${'★'.repeat(r.stars)}</span>
                          <strong class="text-slate-200">${this.escapeHtml(r.reviewerName)}</strong>${
                            r.comment
                              ? `: <span>"${this.escapeHtml(r.comment)}"</span>`
                              : ''
                          }
                        </div>
                      `,
                          )
                          .join('')
                      : '<div class="text-slate-500">Chưa có đánh giá nào — Nhấn nút Đánh giá bên dưới để chấm sao!</div>'
                  }
                </div>
              </div>
            </div>

            <!-- Action Footer: Primary "Trải nghiệm trực tiếp" + "Sửa ảnh" + "Đánh giá 1-5 sao" -->
            <div class="px-6 pb-6 pt-3 border-t border-white/5 flex flex-wrap items-center gap-2.5">
              <a
                href="${this.escapeHtml(sanitizeSafeHttpUrl(project.webappUrl))}"
                target="_blank"
                rel="noopener noreferrer"
                class="flex-1 px-3.5 py-2.5 text-xs font-semibold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors text-center whitespace-nowrap cursor-pointer"
              >
                Trải nghiệm trực tiếp ↗
              </a>
              <button
                type="button"
                data-edit-thumb-id="${project.id}"
                class="px-3 py-2.5 text-xs font-semibold text-sky-300 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                🖼 Sửa ảnh
              </button>
              <button
                type="button"
                data-rate-id="${project.id}"
                class="px-3 py-2.5 text-xs font-semibold text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                ★ Đánh giá
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    // Attach Edit Thumbnail Modal handlers
    container
      .querySelectorAll<HTMLButtonElement>('button[data-edit-thumb-id]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.editThumbId);
          const proj = this.projects.find((p) => p.id === id);
          if (proj) {
            this.openEditThumbnailModal(proj);
          }
        });
      });

    // Attach 1-5 Star Rating Modal handlers
    container
      .querySelectorAll<HTMLButtonElement>('button[data-rate-id]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.rateId);
          const proj = this.projects.find((p) => p.id === id);
          if (proj) {
            this.openRatingModal(proj);
          }
        });
      });

    // Attach Host Delete Project handlers
    container
      .querySelectorAll<HTMLButtonElement>('button[data-delete-id]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.deleteId);
          const proj = this.projects.find((p) => p.id === id);
          if (proj) {
            this.openDeleteConfirmModal(proj);
          }
        });
      });
  }

  // =========================================================================
  // HOST DELETE PROJECT CONFIRMATION MODAL
  // =========================================================================
  private openDeleteConfirmModal(project: ShowcaseProject) {
    this.deleteTargetProject = project;
    this.isDeleting = false;

    const modal = document.getElementById('delete-confirm-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    modal.innerHTML = `
      <div class="nv-surface w-full max-w-md rounded-2xl p-6 space-y-5 border border-rose-500/40">
        <div class="space-y-2">
          <div class="text-xs font-semibold text-rose-400 uppercase tracking-wide">
            Xác nhận quyền Host
          </div>
          <h3 class="text-lg font-bold text-white">
            Xóa dự án khỏi cổng trưng bày?
          </h3>
          <p class="text-sm text-slate-300 leading-relaxed">
            Bạn có chắc chắn muốn xóa dự án <strong class="text-white">"${this.escapeHtml(project.title)}"</strong> của tác giả <strong class="text-slate-200">${this.escapeHtml(project.author)}</strong> cùng toàn bộ lịch sử đánh giá sao của dự án này không?
          </p>
        </div>

        <div class="flex items-center justify-end gap-3 pt-3 border-t border-white/10">
          <button
            id="cancel-delete-project-btn"
            type="button"
            class="px-4 py-2 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer"
          >
            Hủy (Esc)
          </button>
          <button
            id="confirm-delete-project-btn"
            type="button"
            class="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded-lg transition-colors cursor-pointer"
          >
            Xác nhận xóa vĩnh viễn
          </button>
        </div>
      </div>
    `;

    document
      .getElementById('cancel-delete-project-btn')
      ?.addEventListener('click', () => this.closeDeleteConfirmModal());
    document
      .getElementById('confirm-delete-project-btn')
      ?.addEventListener('click', () => void this.handleConfirmDeleteProject());

    modal.onclick = (e) => {
      if (e.target === modal) this.closeDeleteConfirmModal();
    };
  }

  private closeDeleteConfirmModal() {
    this.deleteTargetProject = null;
    this.isDeleting = false;
    const modal = document.getElementById('delete-confirm-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  private async handleConfirmDeleteProject() {
    if (this.isDeleting || !this.deleteTargetProject) return;
    if (!this.isHostAuthenticated()) {
      this.closeDeleteConfirmModal();
      this.showToast('Chỉ tài khoản Host đã đăng nhập mới có quyền xóa dự án.');
      return;
    }

    this.isDeleting = true;

    const target = this.deleteTargetProject;
    const confirmBtn = document.getElementById(
      'confirm-delete-project-btn',
    ) as HTMLButtonElement | null;
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Đang xóa...';
    }

    try {
      const freshToken = await this.getActiveBearerToken();
      const response = await fetch(`/api/projects/${target.id}`, {
        method: 'DELETE',
        headers: freshToken
          ? {
              Authorization: `Bearer ${freshToken}`,
            }
          : {},
      });
      if (!response.ok && (response.status === 401 || response.status === 403)) {
        this.hostSession = null;
        localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
        this.updateAuthBar();
        this.updateHeaderHostControls();
        this.closeDeleteConfirmModal();
        this.showToast(
          '🛡️ Từ chối thao tác: Phiên Host không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
        );
        return;
      }
    } catch {
      // Proceed with cloud Firestore & local state removal if /api is unreachable
    }

    await deleteProjectFromFirestore(target.id);
    const targetSig = this.normalizeProjectSignature(target);
    this.lastFirestoreProjects = this.lastFirestoreProjects.filter(
      (p) => p.id !== target.id && this.normalizeProjectSignature(p) !== targetSig,
    );
    this.lastApiProjects = this.lastApiProjects.filter(
      (p) => p.id !== target.id && this.normalizeProjectSignature(p) !== targetSig,
    );
    this.projects = this.projects.filter(
      (p) => p.id !== target.id && this.normalizeProjectSignature(p) !== targetSig,
    );
    this.saveLocalFallback(this.projects);
    this.closeDeleteConfirmModal();
    this.refreshAllProjectViews();
    this.showToast(`Đã xóa dự án "${target.title}" khỏi cổng trưng bày.`);
  }

  // =========================================================================
  // 1-5 STAR RATING MODAL BY REVIEWER NAME
  // =========================================================================
  private openRatingModal(project: ShowcaseProject) {
    this.ratingProject = project;
    this.selectedStars = 5;
    this.isSubmittingRating = false;

    const modal = document.getElementById('rating-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    this.renderRatingModalContent();
  }

  private closeRatingModal() {
    this.ratingProject = null;
    const modal = document.getElementById('rating-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  private renderRatingModalContent() {
    const modal = document.getElementById('rating-modal');
    const project = this.ratingProject;
    if (!modal || !project) return;

    const stats = this.getProjectRatingStats(project);
    const reviews = Array.isArray(project.reviews) ? project.reviews : [];
    const defaultReviewerName =
      this.currentUser?.displayName || this.currentUser?.email || '';
    const isHost = this.isHostAuthenticated();

    modal.innerHTML = `
      <div class="nv-surface nv-modal-scroll w-full max-w-2xl max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7 space-y-5 my-auto border border-white/15 shadow-2xl">
        <!-- Header -->
        <div class="sticky top-0 z-20 bg-[#161F30]/95 backdrop-blur-sm flex items-start justify-between gap-4 border-b border-white/10 pb-3 -mt-1 pt-1">
          <div class="space-y-1">
            <div class="text-xs font-semibold text-[#76B900] uppercase tracking-wide">
              Đánh giá dự án (1 đến 5 sao · Mỗi tên chỉ được đánh giá 1 lần)
            </div>
            <h2 class="text-xl sm:text-2xl font-bold text-white">
              ${this.escapeHtml(project.title)}
            </h2>
            <p class="text-xs text-slate-400">
              Tác giả / Nhóm: <strong class="text-slate-200">${this.escapeHtml(project.author)}</strong> ·
              Điểm hiện tại: <strong class="text-amber-400">${
                stats.reviewCount > 0 ? `${stats.avgStars.toFixed(1)} / 5.0 ★` : 'Chưa có điểm'
              }</strong> (${stats.reviewCount} người đánh giá)
            </p>
          </div>
          <button
            id="close-rating-modal-btn"
            type="button"
            class="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer shrink-0"
          >
            Đóng (Esc)
          </button>
        </div>

        <!-- Rating Form -->
        <form id="project-rating-form" class="space-y-4 bg-[#0B0F19] p-5 rounded-xl border border-white/10" novalidate>
          <div id="rating-form-error" class="hidden p-3 rounded-lg bg-rose-950/80 border border-rose-500/40 text-xs text-rose-200 font-medium"></div>

          <div class="space-y-1.5">
            <label for="input-reviewer-name" class="block text-xs font-semibold text-slate-200">
              Tên của bạn (Lưu ý: Mỗi tên chỉ được đánh giá duy nhất 1 lần) <span class="text-[#76B900]">*</span>
            </label>
            <input
              id="input-reviewer-name"
              name="reviewerName"
              type="text"
              required
              value="${this.escapeHtml(defaultReviewerName)}"
              placeholder="VD: Nguyễn Văn An (Lớp 12A2 / CLB STEM)"
              class="w-full px-3.5 py-2.5 text-sm bg-[#161F30] text-white placeholder-slate-400 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
            />
          </div>

          <!-- Interactive 1 to 5 Star Selector -->
          <div class="space-y-2">
            <span class="block text-xs font-semibold text-slate-200">
              Chọn mức điểm từ 1 đến 5 sao <span class="text-[#76B900]">*</span>
            </span>
            <div class="flex flex-wrap items-center gap-2" id="star-selector-group">
              ${[1, 2, 3, 4, 5]
                .map(
                  (star) => `
                  <button
                    type="button"
                    data-star-value="${star}"
                    class="px-3.5 py-2 rounded-lg text-sm font-bold font-mono-tabular transition-colors cursor-pointer border ${
                      star <= this.selectedStars
                        ? 'bg-amber-400/20 text-amber-300 border-amber-400'
                        : 'bg-[#161F30] text-slate-400 border-white/10 hover:text-white'
                    }"
                  >
                    ${star} ★
                  </button>
                `,
                )
                .join('')}
              <span id="selected-star-label" class="text-xs text-amber-300 font-medium ml-1">
                ${STAR_LABELS[this.selectedStars]}
              </span>
            </div>
          </div>

          <div class="space-y-1.5">
            <label for="input-review-comment" class="block text-xs font-semibold text-slate-200">
              Nhận xét góp ý cho nhóm tác giả (Không bắt buộc)
            </label>
            <textarea
              id="input-review-comment"
              name="comment"
              rows="2"
              placeholder="Chia sẻ cảm nhận của bạn về mô hình 3D, độ mượt hoặc tính năng của dự án..."
              class="w-full px-3.5 py-2 text-sm bg-[#161F30] text-white placeholder-slate-400 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
            ></textarea>
          </div>

          <div class="flex items-center justify-end gap-3 pt-2">
            <button
              id="submit-rating-btn"
              type="submit"
              class="px-5 py-2.5 text-xs font-semibold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors cursor-pointer"
            >
              Gửi đánh giá ${this.selectedStars} sao
            </button>
          </div>
        </form>

        <!-- Existing Reviews List by Name -->
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span class="font-semibold text-slate-200 uppercase tracking-wide">
              Danh sách các thành viên đã đánh giá (${reviews.length})
            </span>
            ${
              isHost
                ? `<span class="px-2.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[11px] font-semibold">Quyền Host: Bấm "Xóa đánh giá" để gỡ lượt chấm không hợp lệ</span>`
                : `<span class="text-[11px] text-slate-400">Mỗi tên chỉ được chấm điểm 1 lần</span>`
            }
          </div>

          <div class="max-h-60 overflow-y-auto nv-modal-scroll space-y-2.5 pr-1">
            ${
              reviews.length > 0
                ? reviews
                    .map(
                      (rev) => `
                    <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 flex flex-col gap-1.5">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="text-sm font-bold text-white">${this.escapeHtml(rev.reviewerName)}</span>
                        <div class="flex items-center gap-2.5">
                          <span class="text-xs font-bold text-amber-400 font-mono-tabular">
                            ${'★'.repeat(rev.stars)}${'☆'.repeat(Math.max(0, 5 - rev.stars))} (${rev.stars}/5)
                          </span>
                          ${
                            isHost
                              ? `
                            <button
                              type="button"
                              data-host-delete-review-id="${rev.id}"
                              data-host-delete-review-name="${this.escapeHtml(rev.reviewerName)}"
                              title="Xóa đánh giá của ${this.escapeHtml(rev.reviewerName)} (Quyền Host)"
                              class="px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 text-[11px] font-semibold cursor-pointer transition-colors"
                            >
                              🗑 Xóa đánh giá
                            </button>
                          `
                              : ''
                          }
                        </div>
                      </div>
                      ${
                        rev.comment
                          ? `<p class="text-xs text-slate-300 leading-relaxed">${this.escapeHtml(rev.comment)}</p>`
                          : ''
                      }
                    </div>
                  `,
                    )
                    .join('')
                : `
                <div class="p-6 rounded-xl bg-[#0B0F19] border border-white/10 text-center text-xs text-slate-400">
                  Dự án này chưa có lượt chấm sao nào. Hãy nhập tên của bạn ở trên để mở hàng đánh giá!
                </div>
              `
            }
          </div>
        </div>
      </div>
    `;

    document
      .getElementById('close-rating-modal-btn')
      ?.addEventListener('click', () => this.closeRatingModal());

    modal.onclick = (e) => {
      if (e.target === modal) this.closeRatingModal();
    };

    const starBtns = modal.querySelectorAll<HTMLButtonElement>(
      'button[data-star-value]',
    );
    const starLabel = document.getElementById('selected-star-label');
    const submitBtn = document.getElementById('submit-rating-btn');

    const updateStarUI = (stars: number) => {
      this.selectedStars = stars;
      starBtns.forEach((b) => {
        const val = Number(b.dataset.starValue);
        b.className = `px-3.5 py-2 rounded-lg text-sm font-bold font-mono-tabular transition-colors cursor-pointer border ${
          val <= stars
            ? 'bg-amber-400/20 text-amber-300 border-amber-400'
            : 'bg-[#161F30] text-slate-400 border-white/10 hover:text-white'
        }`;
      });
      if (starLabel) starLabel.textContent = STAR_LABELS[stars] || `${stars} sao`;
      if (submitBtn) submitBtn.textContent = `Gửi đánh giá ${stars} sao`;
    };

    starBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        updateStarUI(Number(btn.dataset.starValue));
      });
    });

    // Bind Host review delete buttons
    modal
      .querySelectorAll<HTMLButtonElement>('button[data-host-delete-review-id]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const revId = Number(btn.dataset.hostDeleteReviewId);
          const revName = btn.dataset.hostDeleteReviewName || '';
          void this.handleHostDeleteReview(project, revId, revName);
        });
      });

    const form = document.getElementById(
      'project-rating-form',
    ) as HTMLFormElement | null;
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleRatingSubmit(form);
    });
  }

  private hasReviewerAlreadyRated(
    project: ShowcaseProject,
    reviewerName: string,
  ): boolean {
    const normalized = reviewerName.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!normalized || !Array.isArray(project.reviews)) return false;
    return project.reviews.some(
      (r) =>
        r.reviewerName.trim().replace(/\s+/g, ' ').toLowerCase() === normalized,
    );
  }

  private async handleRatingSubmit(form: HTMLFormElement) {
    if (this.isSubmittingRating || !this.ratingProject) return;

    const project = this.ratingProject;
    const formData = new FormData(form);
    const reviewerName = String(formData.get('reviewerName') || '')
      .trim()
      .replace(/\s+/g, ' ');
    const comment = String(formData.get('comment') || '').trim();
    const stars = this.selectedStars;

    const errorEl = document.getElementById('rating-form-error');
    const showRatingError = (msg: string) => {
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.classList.remove('hidden');
      }
    };

    if (!reviewerName) {
      showRatingError(
        'Vui lòng nhập Tên của bạn để hệ thống ghi nhận đánh giá.',
      );
      return;
    }

    // Strictly enforce: 1 reviewer name can only rate 1 time per project
    if (this.hasReviewerAlreadyRated(project, reviewerName)) {
      const dupMsg = `Tên "${reviewerName}" đã đánh giá dự án này rồi! Mỗi tên chỉ được phép đánh giá duy nhất 1 lần.`;
      showRatingError(dupMsg);
      this.showToast(`⚠ ${dupMsg}`);
      return;
    }

    // Enforce Sensitive Content Moderation Filter on Reviewer Name & Comment
    const reviewModCheck = checkReviewModeration(
      {
        reviewerName,
        comment: comment || null,
      },
      this.moderationConfig,
    );
    if (reviewModCheck.blocked) {
      this.recordBlockedContentAttempt(
        'review',
        `Đánh giá bởi "${reviewerName}"`,
        reviewModCheck,
      );
      const blockMsg = `🚫 CẤM ĐĂNG NỘI DUNG NHẠY CẢM (${reviewModCheck.category}): ${reviewModCheck.reason}`;
      showRatingError(blockMsg);
      this.showToast(`🚫 Đã chặn đánh giá chứa nội dung nhạy cảm!`);
      return;
    }

    this.isSubmittingRating = true;
    const submitBtn = document.getElementById(
      'submit-rating-btn',
    ) as HTMLButtonElement | null;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang lưu đánh giá...';
    }

    try {
      const response = await fetch(`/api/projects/${project.id}/rate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviewerName,
          stars,
          comment: comment || null,
        }),
      });

      if (
        response.status === 409 ||
        response.status === 422 ||
        response.status === 400 ||
        response.status === 429
      ) {
        const errData = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        const errMsg =
          errData.error ||
          `Không thể gửi đánh giá (Mã lỗi ${response.status}).`;
        showRatingError(errMsg);
        this.showToast(`🚫 ${errMsg}`);
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = `Gửi đánh giá ${stars} sao`;
        }
        return;
      }

      if (response.ok) {
        const data = (await response.json()) as { reviews?: ProjectReview[] };
        if (Array.isArray(data.reviews)) {
          project.reviews = data.reviews;
        } else {
          this.appendNewLocalReview(project, reviewerName, stars, comment);
        }
      } else {
        this.appendNewLocalReview(project, reviewerName, stars, comment);
      }
    } catch {
      this.appendNewLocalReview(project, reviewerName, stars, comment);
    } finally {
      this.isSubmittingRating = false;
    }

    await saveProjectToFirestore(project);
    this.saveLocalFallback(this.projects);
    this.refreshAllProjectViews();
    this.renderRatingModalContent();
    this.showToast(
      `Đã ghi nhận đánh giá ${stars}★ của "${reviewerName}" cho dự án "${project.title}"!`,
    );
  }

  private appendNewLocalReview(
    project: ShowcaseProject,
    reviewerName: string,
    stars: number,
    comment: string,
  ) {
    if (!Array.isArray(project.reviews)) {
      project.reviews = [];
    }
    if (this.hasReviewerAlreadyRated(project, reviewerName)) {
      return;
    }
    const entry: ProjectReview = {
      id: Date.now(),
      projectId: project.id,
      reviewerName,
      stars,
      comment: comment || null,
      createdAt: new Date().toISOString(),
    };
    project.reviews.unshift(entry);
  }

  private async handleHostDeleteReview(
    project: ShowcaseProject,
    reviewId: number,
    reviewerName: string,
  ) {
    if (!this.isHostAuthenticated()) {
      this.showToast('Chỉ tài khoản Host quản trị viên mới có quyền xóa đánh giá.');
      return;
    }

    // Verify with backend first so forged localStorage tokens cannot delete reviews
    try {
      const token = await this.getActiveBearerToken();
      const response = await fetch(
        `/api/projects/${project.id}/reviews/${reviewId}?reviewerName=${encodeURIComponent(reviewerName)}`,
        {
          method: 'DELETE',
          headers: token
            ? {
                Authorization: `Bearer ${token}`,
              }
            : {},
        },
      );
      if (!response.ok && (response.status === 401 || response.status === 403)) {
        this.hostSession = null;
        localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
        this.updateAuthBar();
        this.updateHeaderHostControls();
        this.renderRatingModalContent();
        this.showToast(
          '🛡️ Từ chối xóa đánh giá: Phiên Host không hợp lệ. Vui lòng đăng nhập lại.',
        );
        return;
      }
    } catch {
      // Proceed with Firestore & local state update if backend is offline
    }

    // Remove from local project reviews array (match by id or normalized reviewerName)
    const normalizedTarget = reviewerName.trim().replace(/\s+/g, ' ').toLowerCase();
    if (Array.isArray(project.reviews)) {
      project.reviews = project.reviews.filter((r) => {
        if (Number.isInteger(reviewId) && reviewId > 0 && r.id === reviewId) {
          return false;
        }
        if (
          normalizedTarget &&
          r.reviewerName.trim().replace(/\s+/g, ' ').toLowerCase() ===
            normalizedTarget
        ) {
          return false;
        }
        return true;
      });
    }

    await saveProjectToFirestore(project);
    this.saveLocalFallback(this.projects);
    this.refreshAllProjectViews();
    this.renderRatingModalContent();
    this.showToast(
      `Đã xóa đánh giá của "${reviewerName}" khỏi dự án "${project.title}".`,
    );
  }

  // =========================================================================
  // FULL-SCREEN 3D SIMULATOR MODAL
  // =========================================================================
  private openPreviewModal(project: ShowcaseProject) {
    this.previewProject = project;
    this.modalDockCollapsed = false;
    this.modalExplodeRatio = 0;
    this.modalCameraPreset = 'orbit';

    const modal = document.getElementById('live-preview-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    this.renderPreviewModalContent();
  }

  private closePreviewModal() {
    this.modalSimulator?.dispose();
    this.modalSimulator = null;
    this.previewProject = null;

    const modal = document.getElementById('live-preview-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  private renderPreviewModalContent() {
    const modal = document.getElementById('live-preview-modal');
    const project = this.previewProject;
    if (!modal || !project) return;

    this.modalSimulator?.dispose();
    this.modalSimulator = null;

    modal.innerHTML = `
      <!-- Modal Top Control Bar -->
      <div class="flex flex-wrap items-center justify-between gap-4 px-6 py-3.5 bg-slate-800 border-b border-slate-400/35 shrink-0">
        <div class="flex items-center gap-3 min-w-0">
          <div class="truncate">
            <div class="text-sm font-bold text-white truncate">Buồng lái 3D Waveshare JetBot ROS + RPLIDAR A1</div>
            <div class="text-xs text-slate-200 truncate">Sử dụng phím WASD hoặc các nút bên dưới để lái thử và phân rã linh kiện</div>
          </div>
        </div>

        <div class="flex items-center gap-3 shrink-0">
          <button
            id="close-preview-modal-btn"
            type="button"
            class="px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded-lg transition-colors whitespace-nowrap cursor-pointer shadow"
          >
            Đóng (Esc)
          </button>
        </div>
      </div>

      <!-- Modal Main Viewport Body -->
      <div class="relative flex-1 w-full h-full overflow-hidden bg-[#243046]">
        <!-- Top-Left Live Telemetry HUD -->
        <div class="absolute top-4 left-4 z-10 pointer-events-none bg-slate-800/95 border border-slate-400/40 shadow-lg rounded-xl px-4 py-3 space-y-1 text-xs">
          <div class="font-semibold text-white">Giả lập động học vi sai NVIDIA JetBot</div>
          <div id="modal-telemetry-line1" class="font-mono-tabular font-semibold text-[#90E000]">
            Vận tốc dài: 0.00 m/s · Góc hướng: 0°
          </div>
          <div id="modal-telemetry-line2" class="font-mono-tabular text-slate-100">
            Bánh trái: 0 RPM · Bánh phải: 0 RPM · Tọa độ: (0.00, 0.00)
          </div>
        </div>

        <!-- Full-Viewport Three.js Canvas Mount -->
        <div id="modal-webgl-container" class="w-full h-full cursor-grab active:cursor-grabbing"></div>

        <!-- Unified Collapsible Bottom Control Dock -->
        <div class="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 w-[94%] max-w-[860px]">
          <div class="flex justify-center mb-1">
            <button
              id="modal-dock-toggle-btn"
              type="button"
              class="px-3.5 py-1 text-[11px] font-semibold text-slate-100 bg-slate-800/95 hover:bg-slate-700 hover:text-white border border-slate-400/40 rounded-t-md cursor-pointer whitespace-nowrap shadow"
            >
              ▾ Thu gọn điều khiển (H)
            </button>
          </div>
          <div
            id="modal-control-dock-body"
            class="bg-slate-800/95 border border-slate-400/40 shadow-xl rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-4 text-xs"
          >
            <!-- On-Screen Touch/Mouse Drive Pad (WASD) -->
            <div class="flex items-center gap-1.5">
              <span class="text-slate-100 font-semibold mr-1 whitespace-nowrap">Lái thử (WASD):</span>
              <button type="button" data-drive-btn="forward" class="px-3 py-1.5 bg-slate-700 hover:bg-[#76B900] hover:text-slate-950 text-white font-semibold rounded border border-slate-400/40 cursor-pointer">▲ Tiến</button>
              <button type="button" data-drive-btn="backward" class="px-3 py-1.5 bg-slate-700 hover:bg-[#76B900] hover:text-slate-950 text-white font-semibold rounded border border-slate-400/40 cursor-pointer">▼ Lùi</button>
              <button type="button" data-drive-btn="left" class="px-3 py-1.5 bg-slate-700 hover:bg-[#76B900] hover:text-slate-950 text-white font-semibold rounded border border-slate-400/40 cursor-pointer">↺ Trái</button>
              <button type="button" data-drive-btn="right" class="px-3 py-1.5 bg-slate-700 hover:bg-[#76B900] hover:text-slate-950 text-white font-semibold rounded border border-slate-400/40 cursor-pointer">↻ Phải</button>
            </div>

            <!-- Exploded View Slider -->
            <div class="flex items-center gap-2.5 min-w-[200px] flex-1">
              <label for="modal-explode-slider" class="text-white font-semibold whitespace-nowrap">
                Phân rã linh kiện:
              </label>
              <input
                id="modal-explode-slider"
                type="range"
                min="0"
                max="100"
                value="0"
                class="nv-slider w-full"
              />
              <span id="modal-explode-value" class="font-mono-tabular font-bold text-[#90E000] w-9 text-right">0%</span>
            </div>

            <!-- RPLIDAR A1 Toggle -->
            <div class="flex items-center gap-1.5">
              <button
                id="modal-toggle-lidar-btn"
                type="button"
                class="px-3 py-1.5 rounded text-xs font-semibold bg-[#76B900]/25 text-[#90E000] border border-[#76B900]/70 whitespace-nowrap cursor-pointer"
              >
                Tháp RPLIDAR: Bật
              </button>
            </div>

            <!-- Camera Presets -->
            <div class="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-400/35">
              <button type="button" data-modal-cam="orbit" class="px-2.5 py-1 rounded text-xs font-semibold bg-[#76B900] text-slate-950 whitespace-nowrap cursor-pointer">Xoay 360°</button>
              <button type="button" data-modal-cam="front" class="px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer">Camera CSI</button>
              <button type="button" data-modal-cam="top" class="px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer">Tháp LiDAR</button>
              <button type="button" data-modal-cam="follow" class="px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer">Bám đuôi</button>
            </div>
          </div>
        </div>
      </div>
    `;

    document
      .getElementById('close-preview-modal-btn')
      ?.addEventListener('click', () => this.closePreviewModal());

    const mountEl = document.getElementById('modal-webgl-container');
    if (mountEl) {
      this.modalSimulator = new JetBotSimulator3D(mountEl, {
        initialExplode: 0,
        autoTurntable: false,
        onTelemetryUpdate: (t) => {
          const line1 = document.getElementById('modal-telemetry-line1');
          const line2 = document.getElementById('modal-telemetry-line2');
          if (line1) {
            line1.textContent = `Vận tốc dài: ${t.linearVelocity.toFixed(2)} m/s · Góc hướng: ${t.headingDeg}°`;
          }
          if (line2) {
            line2.textContent = `Bánh trái: ${t.leftRpm} RPM · Bánh phải: ${t.rightRpm} RPM · Tọa độ: (${t.posX.toFixed(2)}, ${t.posZ.toFixed(2)})`;
          }
        },
      });
    }

    document
      .getElementById('modal-dock-toggle-btn')
      ?.addEventListener('click', () => this.toggleModalDock());

    const slider = document.getElementById(
      'modal-explode-slider',
    ) as HTMLInputElement | null;
    const valEl = document.getElementById('modal-explode-value');
    slider?.addEventListener('input', () => {
      const val = Number(slider.value);
      this.modalExplodeRatio = val / 100;
      if (valEl) valEl.textContent = `${val}%`;
      this.modalSimulator?.setExplodeRatio(this.modalExplodeRatio);
    });

    const modalLidarBtn = document.getElementById('modal-toggle-lidar-btn');

    modalLidarBtn?.addEventListener('click', () => {
      this.modalLidarAttached = !this.modalLidarAttached;
      this.modalSimulator?.setLidarAttached(this.modalLidarAttached);
      modalLidarBtn.textContent = this.modalLidarAttached
        ? 'Tháp RPLIDAR: Bật'
        : 'Tháp RPLIDAR: Đã tháo';
      modalLidarBtn.className = this.modalLidarAttached
        ? 'px-3 py-1.5 rounded text-xs font-semibold bg-[#76B900]/25 text-[#90E000] border border-[#76B900]/70 whitespace-nowrap cursor-pointer'
        : 'px-3 py-1.5 rounded text-xs font-medium bg-slate-700/80 text-slate-200 border border-slate-400/40 whitespace-nowrap cursor-pointer';
    });

    document
      .querySelectorAll<HTMLButtonElement>('button[data-modal-cam]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const preset = btn.dataset.modalCam as CameraPreset;
          this.modalCameraPreset = preset;
          this.modalSimulator?.setCameraPreset(preset);
          document
            .querySelectorAll<HTMLButtonElement>('button[data-modal-cam]')
            .forEach((b) => {
              const active = b.dataset.modalCam === preset;
              b.className = active
                ? 'px-2.5 py-1 rounded text-xs font-semibold bg-[#76B900] text-slate-950 whitespace-nowrap cursor-pointer'
                : 'px-2.5 py-1 rounded text-xs font-medium text-slate-100 hover:bg-slate-700/80 hover:text-white whitespace-nowrap cursor-pointer';
            });
        });
      });

    // Hold-to-drive buttons
    document
      .querySelectorAll<HTMLButtonElement>('button[data-drive-btn]')
      .forEach((btn) => {
        const dir = btn.dataset.driveBtn as
          | 'forward'
          | 'backward'
          | 'left'
          | 'right';
        const startDrive = () => this.modalSimulator?.setDriveInput(dir, true);
        const stopDrive = () => this.modalSimulator?.setDriveInput(dir, false);
        btn.addEventListener('pointerdown', startDrive);
        btn.addEventListener('pointerup', stopDrive);
        btn.addEventListener('pointerleave', stopDrive);
      });
  }

  private toggleModalDock() {
    this.modalDockCollapsed = !this.modalDockCollapsed;
    const body = document.getElementById('modal-control-dock-body');
    const btn = document.getElementById('modal-dock-toggle-btn');
    if (body && btn) {
      if (this.modalDockCollapsed) {
        body.classList.add('hidden');
        btn.textContent = '▴ Mở điều khiển (H)';
      } else {
        body.classList.remove('hidden');
        btn.textContent = '▾ Thu gọn điều khiển (H)';
      }
    }
  }

  // =========================================================================
  // VALIDATED SUBMISSION MODAL
  // =========================================================================
  private openSubmitModal() {
    this.isSubmitModalOpen = true;
    const modal = document.getElementById('submission-modal');
    if (!modal) return;

    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    const defaultAuthor =
      this.currentUser?.displayName || this.currentUser?.email || '';

    modal.innerHTML = `
      <div class="nv-surface nv-modal-scroll w-full max-w-2xl max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7 space-y-5 my-auto border border-white/15 shadow-2xl">
        <div class="sticky top-0 z-20 bg-[#161F30]/95 backdrop-blur-sm flex items-start justify-between gap-4 border-b border-white/10 pb-3 -mt-1 pt-1">
          <div>
            <h2 class="text-lg sm:text-xl font-bold text-white">
              Đăng tải Webapp NVIDIA JetBot 3D của bạn
            </h2>
            <p class="mt-0.5 text-xs text-slate-300">
              Chia sẻ đường dẫn Webapp mô hình 3D hoặc giả lập điều khiển JetBot để mọi người cùng trải nghiệm và chấm sao.
            </p>
          </div>
          <button
            id="close-submit-modal-btn"
            type="button"
            class="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer shrink-0"
          >
            Đóng (Esc)
          </button>
        </div>

        <form id="project-submit-form" class="space-y-4" novalidate>
          <div id="submit-form-error" class="hidden p-3.5 rounded-lg bg-rose-950/80 border border-rose-500/40 text-xs text-rose-200"></div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div class="space-y-1.5">
              <label for="input-title" class="block text-xs font-semibold text-slate-200">
                Tên dự án <span class="text-[#76B900]">*</span>
              </label>
              <input
                id="input-title"
                name="title"
                type="text"
                required
                placeholder="VD: JetBot 3D SLAM & Autonomous Explorer"
                class="w-full px-3.5 py-2.5 text-sm bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
              />
            </div>

            <div class="space-y-1.5">
              <label for="input-author" class="block text-xs font-semibold text-slate-200">
                Tên tác giả / Nhóm <span class="text-[#76B900]">*</span>
              </label>
              <input
                id="input-author"
                name="author"
                type="text"
                required
                value="${this.escapeHtml(defaultAuthor)}"
                placeholder="VD: Nhóm Robotics THPT Chuyên"
                class="w-full px-3.5 py-2.5 text-sm bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
              />
            </div>
          </div>

          <div class="space-y-1.5">
            <label for="input-webapp-url" class="block text-xs font-semibold text-slate-200">
              URL của Webapp (http/https) <span class="text-[#76B900]">*</span>
            </label>
            <input
              id="input-webapp-url"
              name="webappUrl"
              type="url"
              required
              placeholder="https://your-jetbot-3d-app.vercel.app"
              class="w-full px-3.5 py-2.5 text-sm bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900] font-mono-tabular"
            />
          </div>

          <!-- Parallel Side-by-Side Image Upload & Image URL Section -->
          <div class="space-y-2.5 p-4 rounded-xl bg-[#0B0F19]/90 border border-white/15">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-semibold text-slate-200">
                Ảnh đại diện / Ảnh chụp màn hình 3D (Chọn 1 trong 2 cách song song hoặc nhấn Ctrl+V)
              </span>
              <span id="thumbnail-source-badge" class="px-2.5 py-0.5 rounded-md bg-slate-800 text-slate-300 border border-white/10 text-[11px] font-medium">
                Đang dùng: Ảnh JetBot mặc định
              </span>
            </div>

            <!-- Hidden final value submitted with form -->
            <input id="input-thumbnail-final" name="thumbnailFinal" type="hidden" value="" />

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <!-- Column 1: Direct File Upload + Zalo Clipboard Paste -->
              <div
                id="thumbnail-dropzone"
                class="p-3.5 rounded-xl bg-[#161F30]/90 border border-dashed border-[#76B900]/60 hover:border-[#76B900] transition-colors flex flex-col justify-between gap-2.5"
              >
                <div class="space-y-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-bold text-[#90E000]">
                      Cách 1: Tải từ máy / Dán từ Zalo
                    </span>
                    <span class="text-[10px] text-slate-300 bg-slate-900/80 px-1.5 py-0.5 rounded border border-white/10">
                      Ctrl+V · JPG · PNG
                    </span>
                  </div>
                  <p id="uploaded-file-name" class="text-[11px] text-slate-300 leading-relaxed">
                    Copy ảnh từ <strong class="text-white">Zalo</strong> rồi bấm <strong class="text-[#90E000]">Ctrl+V</strong> ngay tại cửa sổ này (hoặc bấm nút Dán bên dưới).
                  </p>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <label
                    for="input-thumbnail-file"
                    class="py-2 px-2.5 rounded-lg bg-[#76B900] hover:bg-[#86d100] text-slate-950 text-[11px] font-semibold text-center cursor-pointer transition-colors whitespace-nowrap"
                  >
                    📁 Chọn file từ máy
                  </label>
                  <button
                    id="paste-clipboard-img-btn"
                    type="button"
                    class="py-2 px-2.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500 text-emerald-200 hover:text-slate-950 border border-emerald-400/50 text-[11px] font-semibold text-center cursor-pointer transition-colors whitespace-nowrap"
                  >
                    📋 Dán ảnh Zalo (Ctrl+V)
                  </button>
                  <input
                    id="input-thumbnail-file"
                    type="file"
                    accept="image/*"
                    class="hidden"
                  />
                </div>
              </div>

              <!-- Column 2: Paste Image URL in Parallel -->
              <div
                id="thumbnail-url-card"
                class="p-3.5 rounded-xl bg-[#161F30]/90 border border-white/15 hover:border-slate-400/50 transition-colors flex flex-col justify-between gap-2.5"
              >
                <div class="space-y-1">
                  <label for="input-thumbnail-url" class="block text-xs font-bold text-sky-300">
                    Cách 2: Dán đường dẫn URL ảnh
                  </label>
                  <p class="text-[11px] text-slate-300 leading-relaxed">
                    Hỗ trợ link <strong class="text-white">https://</strong>, Google Drive, GitHub hoặc địa chỉ hình ảnh sao chép từ web.
                  </p>
                </div>

                <div class="flex items-center gap-1.5">
                  <input
                    id="input-thumbnail-url"
                    name="thumbnailUrl"
                    type="text"
                    placeholder="https://... hoặc link Google Drive"
                    class="w-full px-3 py-2 text-xs bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900] font-mono-tabular"
                  />
                  <button
                    id="apply-thumbnail-url-btn"
                    type="button"
                    class="px-3 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors shrink-0"
                  >
                    Áp dụng
                  </button>
                </div>
              </div>
            </div>

            <!-- Live Thumbnail Preview Bar + Edit Image Button -->
            <div
              id="thumbnail-preview-wrap"
              class="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-3"
            >
              <div class="flex items-center gap-3 min-w-0 flex-1">
                <img
                  id="thumbnail-live-preview"
                  src="${DEFAULT_JETBOT_THUMBNAIL}"
                  alt="Xem trước ảnh dự án"
                  referrerpolicy="no-referrer"
                  class="w-20 h-14 object-cover rounded-lg border border-[#76B900]/50 bg-[#0B0F19] shrink-0"
                />
                <div class="text-xs text-slate-300 space-y-0.5 min-w-0 flex-1">
                  <div id="thumbnail-preview-status" class="font-semibold text-slate-200 truncate">
                    Ảnh mặc định NVIDIA JetBot 3D (Sẵn sàng)
                  </div>
                  <div class="text-[11px] text-slate-400 truncate">
                    Sau khi tải link hoặc dán ảnh, bấm <strong class="text-sky-300">✂️ Chỉnh sửa ảnh</strong> để cắt/xoay/phóng to.
                  </div>
                </div>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button
                  id="toggle-thumb-editor-btn"
                  type="button"
                  class="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
                >
                  ✂️ Chỉnh sửa ảnh
                </button>
                <button
                  id="clear-thumbnail-btn"
                  type="button"
                  class="hidden px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
                >
                  Đặt lại mặc định
                </button>
              </div>
            </div>

            <!-- Interactive Image Adjustment / Crop Studio (Expandable) -->
            <div
              id="thumbnail-editor-panel"
              class="hidden pt-3 border-t border-white/10 space-y-3 bg-[#161F30]/80 p-3.5 rounded-xl"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-bold text-sky-300">
                  ✂️ Khung chỉnh sửa & căn chỉnh ảnh (Tỷ lệ chuẩn 4:3)
                </span>
                <div class="flex items-center gap-1.5">
                  <button
                    id="editor-rotate-btn"
                    type="button"
                    class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-white border border-white/15 text-[11px] font-semibold cursor-pointer"
                  >
                    ↻ Xoay 90°
                  </button>
                  <button
                    id="editor-reset-adjust-btn"
                    type="button"
                    class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-white/15 text-[11px] cursor-pointer"
                  >
                    Đặt lại góc
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                <div class="flex justify-center bg-[#0B0F19] p-2 rounded-lg border border-white/10">
                  <canvas
                    id="thumbnail-editor-canvas"
                    width="640"
                    height="480"
                    class="w-full max-w-[260px] aspect-[4/3] rounded border border-[#76B900]/50"
                  ></canvas>
                </div>

                <div class="space-y-2.5 text-xs">
                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Phóng to (Zoom):</span>
                      <span id="editor-zoom-val" class="font-mono-tabular text-[#90E000]">100%</span>
                    </div>
                    <input id="editor-zoom-slider" type="range" min="100" max="250" value="100" class="nv-slider w-full" />
                  </div>

                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Dịch ngang (Trái / Phải):</span>
                      <span id="editor-panx-val" class="font-mono-tabular text-slate-200">0</span>
                    </div>
                    <input id="editor-panx-slider" type="range" min="-100" max="100" value="0" class="nv-slider w-full" />
                  </div>

                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Dịch dọc (Lên / Xuống):</span>
                      <span id="editor-pany-val" class="font-mono-tabular text-slate-200">0</span>
                    </div>
                    <input id="editor-pany-slider" type="range" min="-100" max="100" value="0" class="nv-slider w-full" />
                  </div>

                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Độ sáng (Brightness):</span>
                      <span id="editor-bright-val" class="font-mono-tabular text-amber-300">100%</span>
                    </div>
                    <input id="editor-bright-slider" type="range" min="60" max="150" value="100" class="nv-slider w-full" />
                  </div>

                  <button
                    id="apply-edited-thumb-btn"
                    type="button"
                    class="w-full py-2 px-3 rounded-lg bg-[#76B900] hover:bg-[#86d100] text-slate-950 font-bold text-xs cursor-pointer transition-colors"
                  >
                    ✓ Áp dụng ảnh đã chỉnh sửa
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="space-y-1.5">
            <label for="input-description" class="block text-xs font-semibold text-slate-200">
              Mô tả điểm nổi bật của Webapp <span class="text-[#76B900]">*</span>
            </label>
            <textarea
              id="input-description"
              name="description"
              rows="3"
              required
              placeholder="Giới thiệu các tính năng chính: độ chi tiết của mô hình 3D, khả năng điều khiển hay tài liệu lắp đặt..."
              class="w-full px-3.5 py-2.5 text-sm bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
            ></textarea>
          </div>

          <div class="space-y-2">
            <span class="block text-xs font-semibold text-slate-200">
              Các tính năng tích hợp trong Webapp <span class="text-[#76B900]">*</span>
            </span>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              ${(Object.keys(FEATURE_META) as FeatureKey[])
                .map((key, idx) => {
                  const meta = FEATURE_META[key];
                  return `
                  <label class="flex items-start gap-2.5 p-3 rounded-lg bg-[#0B0F19] border border-white/10 hover:border-[#76B900]/50 cursor-pointer">
                    <input
                      type="checkbox"
                      name="features"
                      value="${key}"
                      ${idx < 2 ? 'checked' : ''}
                      class="mt-0.5 accent-[#76B900]"
                    />
                    <div class="text-xs">
                      <div class="font-semibold text-white">${this.escapeHtml(meta.label)}</div>
                      <div class="text-slate-400 mt-0.5">${this.escapeHtml(meta.description)}</div>
                    </div>
                  </label>
                `;
                })
                .join('')}
            </div>
          </div>

          <div class="sticky bottom-0 z-20 bg-[#161F30]/95 backdrop-blur-sm pt-3 pb-1 border-t border-white/10 flex items-center justify-end gap-3">
            <button
              id="cancel-submit-btn"
              type="button"
              class="px-4 py-2.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer"
            >
              Hủy
            </button>
            <button
              id="confirm-submit-btn"
              type="submit"
              class="px-5 py-2.5 text-xs font-semibold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors cursor-pointer"
            >
              Đăng tải dự án lên Hub
            </button>
          </div>
        </form>
      </div>
    `;

    document
      .getElementById('close-submit-modal-btn')
      ?.addEventListener('click', () => this.closeSubmitModal());
    document
      .getElementById('cancel-submit-btn')
      ?.addEventListener('click', () => this.closeSubmitModal());

    modal.onclick = (e) => {
      if (e.target === modal) this.closeSubmitModal();
    };

    this.bindThumbnailPickerAndEditor(modal);

    const form = document.getElementById(
      'project-submit-form',
    ) as HTMLFormElement | null;
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleProjectSubmit(form);
    });
  }

  private closeSubmitModal() {
    this.isSubmitModalOpen = false;
    this.activeClipboardImageCallback = null;
    const modal = document.getElementById('submission-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  private async handleGlobalModalPaste(e: ClipboardEvent) {
    if (!this.activeClipboardImageCallback) return;
    const cbData = e.clipboardData;
    if (!cbData) return;

    // 1. Check clipboardData.files (Zalo PC / Windows Snipping Tool / macOS Screenshot)
    if (cbData.files && cbData.files.length > 0) {
      for (let i = 0; i < cbData.files.length; i++) {
        const file = cbData.files[i];
        if (
          file.type.startsWith('image/') ||
          /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name) ||
          file.type === ''
        ) {
          e.preventDefault();
          try {
            const dataUrl = await this.compressImageFileToDataUrl(file);
            this.activeClipboardImageCallback(
              dataUrl,
              'upload',
              file.name || 'Ảnh dán từ Zalo / Clipboard',
            );
            this.showToast('📋 Đã dán ảnh trực tiếp từ Zalo / Clipboard!');
            return;
          } catch {
            // Continue checking other items
          }
        }
      }
    }

    // 2. Check clipboardData.items (Zalo Web / Browser Copy Image)
    if (cbData.items && cbData.items.length > 0) {
      for (let i = 0; i < cbData.items.length; i++) {
        const item = cbData.items[i];
        if (item.kind === 'file' || item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            try {
              const dataUrl = await this.compressImageFileToDataUrl(file);
              this.activeClipboardImageCallback(
                dataUrl,
                'upload',
                'Ảnh dán từ Zalo / Clipboard',
              );
              this.showToast('📋 Đã dán ảnh trực tiếp từ Zalo / Clipboard!');
              return;
            } catch {
              // Continue
            }
          }
        }
      }
    }

    // 3. Check text/html for <img src="..."> (when copying an image element from Zalo Web or browser)
    const htmlData = cbData.getData('text/html');
    if (htmlData) {
      const imgMatch = htmlData.match(/<img[^>]+src=["']([^"']+)["']/i);
      if (imgMatch?.[1]) {
        const extractedSrc = imgMatch[1].trim();
        if (extractedSrc && !extractedSrc.startsWith('file://')) {
          e.preventDefault();
          this.activeClipboardImageCallback(
            extractedSrc,
            extractedSrc.startsWith('data:image/') ? 'upload' : 'url',
            'Ảnh dán từ Zalo / Web',
          );
          this.showToast('📋 Đã nhận diện và dán ảnh từ Zalo / Web!');
          return;
        }
      }
    }

    // 4. If user pressed Ctrl+V while NOT focused inside a normal text field (or inside the thumbnail URL input), check text/plain for an image URL or data:image
    const activeEl = document.activeElement as HTMLElement | null;
    const isOtherTextInput =
      activeEl &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') &&
      activeEl.id !== 'input-thumbnail-url';

    if (!isOtherTextInput) {
      const plainText = cbData.getData('text/plain')?.trim() || '';
      if (
        plainText &&
        (/^data:image\//i.test(plainText) ||
          /^https?:\/\/.+/i.test(plainText))
      ) {
        e.preventDefault();
        this.activeClipboardImageCallback(
          plainText,
          plainText.startsWith('data:image/') ? 'upload' : 'url',
          'Đường dẫn ảnh dán từ Clipboard',
        );
        this.showToast('📋 Đã dán đường dẫn ảnh từ Clipboard!');
      }
    }
  }

  private async readImageFromSystemClipboard(
    onSuccess: (dataUrlOrUrl: string, mode: 'upload' | 'url', label?: string) => void,
  ) {
    try {
      if (navigator.clipboard && 'read' in navigator.clipboard) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((t) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            const file = new File([blob], 'zalo-clipboard.png', {
              type: imageType,
            });
            const dataUrl = await this.compressImageFileToDataUrl(file);
            onSuccess(dataUrl, 'upload', 'Ảnh dán từ Zalo / Clipboard');
            this.showToast('📋 Đã dán ảnh vừa Copy từ Zalo thành công!');
            return;
          }
        }
      }
      if (navigator.clipboard && 'readText' in navigator.clipboard) {
        const text = (await navigator.clipboard.readText()).trim();
        if (text) {
          onSuccess(
            text,
            text.startsWith('data:image/') ? 'upload' : 'url',
            'Link ảnh từ Clipboard',
          );
          this.showToast('📋 Đã dán đường dẫn ảnh từ bộ nhớ tạm!');
          return;
        }
      }
      this.showToast(
        'Hãy bấm chuột phải vào ảnh trên Zalo chọn "Copy Image" rồi nhấn phím Ctrl + V ngay trên cửa sổ này!',
      );
    } catch {
      this.showToast(
        'Mẹo nhanh: Bạn chỉ cần bấm tổ hợp phím Ctrl + V ngay trên bàn phím để dán ảnh vừa Copy từ Zalo!',
      );
    }
  }

  private bindThumbnailPickerAndEditor(
    container: HTMLElement,
    initialThumbUrl?: string | null,
  ) {
    const thumbFinalInput = container.querySelector<HTMLInputElement>(
      '#input-thumbnail-final',
    );
    const thumbInput = container.querySelector<HTMLInputElement>(
      '#input-thumbnail-url',
    );
    const applyUrlBtn = container.querySelector<HTMLButtonElement>(
      '#apply-thumbnail-url-btn',
    );
    const pasteBtn = container.querySelector<HTMLButtonElement>(
      '#paste-clipboard-img-btn',
    );
    const thumbFileInput = container.querySelector<HTMLInputElement>(
      '#input-thumbnail-file',
    );
    const dropzone = container.querySelector<HTMLElement>('#thumbnail-dropzone');
    const uploadedFileName = container.querySelector<HTMLElement>(
      '#uploaded-file-name',
    );
    const sourceBadge = container.querySelector<HTMLElement>(
      '#thumbnail-source-badge',
    );
    const previewImg = container.querySelector<HTMLImageElement>(
      '#thumbnail-live-preview',
    );
    const previewStatus = container.querySelector<HTMLElement>(
      '#thumbnail-preview-status',
    );
    const clearThumbBtn = container.querySelector<HTMLButtonElement>(
      '#clear-thumbnail-btn',
    );

    // Interactive Image Editor elements
    const toggleEditorBtn = container.querySelector<HTMLButtonElement>(
      '#toggle-thumb-editor-btn',
    );
    const editorPanel = container.querySelector<HTMLElement>(
      '#thumbnail-editor-panel',
    );
    const editorCanvas = container.querySelector<HTMLCanvasElement>(
      '#thumbnail-editor-canvas',
    );
    const zoomSlider = container.querySelector<HTMLInputElement>(
      '#editor-zoom-slider',
    );
    const zoomVal = container.querySelector<HTMLElement>('#editor-zoom-val');
    const panXSlider = container.querySelector<HTMLInputElement>(
      '#editor-panx-slider',
    );
    const panXVal = container.querySelector<HTMLElement>('#editor-panx-val');
    const panYSlider = container.querySelector<HTMLInputElement>(
      '#editor-pany-slider',
    );
    const panYVal = container.querySelector<HTMLElement>('#editor-pany-val');
    const brightSlider = container.querySelector<HTMLInputElement>(
      '#editor-bright-slider',
    );
    const brightVal = container.querySelector<HTMLElement>(
      '#editor-bright-val',
    );
    const rotateBtn = container.querySelector<HTMLButtonElement>(
      '#editor-rotate-btn',
    );
    const resetAdjustBtn = container.querySelector<HTMLButtonElement>(
      '#editor-reset-adjust-btn',
    );
    const applyEditedBtn = container.querySelector<HTMLButtonElement>(
      '#apply-edited-thumb-btn',
    );

    let editorBaseImage: HTMLImageElement | null = null;
    let rotationDeg = 0;

    const renderEditorCanvas = () => {
      if (!editorCanvas || !editorBaseImage) return;
      const ctx = editorCanvas.getContext('2d');
      if (!ctx) return;

      const cw = editorCanvas.width;
      const ch = editorCanvas.height;
      const zoom = Number(zoomSlider?.value || 100) / 100;
      const panX = Number(panXSlider?.value || 0);
      const panY = Number(panYSlider?.value || 0);
      const brightness = Number(brightSlider?.value || 100);

      if (zoomVal) zoomVal.textContent = `${Math.round(zoom * 100)}%`;
      if (panXVal) panXVal.textContent = `${panX}`;
      if (panYVal) panYVal.textContent = `${panY}`;
      if (brightVal) brightVal.textContent = `${brightness}%`;

      ctx.save();
      ctx.fillStyle = '#0B0F19';
      ctx.fillRect(0, 0, cw, ch);
      ctx.filter = `brightness(${brightness}%)`;

      ctx.translate(cw / 2 + (panX * cw) / 200, ch / 2 + (panY * ch) / 200);
      ctx.rotate((rotationDeg * Math.PI) / 180);
      ctx.scale(zoom, zoom);

      const iw = editorBaseImage.naturalWidth || editorBaseImage.width || cw;
      const ih = editorBaseImage.naturalHeight || editorBaseImage.height || ch;
      const coverScale = Math.max(cw / iw, ch / ih);
      const drawW = iw * coverScale;
      const drawH = ih * coverScale;

      ctx.drawImage(editorBaseImage, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();
    };

    const loadEditorSource = (src: string) => {
      const img = new Image();
      if (!src.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        editorBaseImage = img;
        renderEditorCanvas();
      };
      img.onerror = () => {
        // Fallback without crossOrigin if external host blocks CORS headers
        const fallbackImg = new Image();
        fallbackImg.onload = () => {
          editorBaseImage = fallbackImg;
          renderEditorCanvas();
        };
        fallbackImg.src = src;
      };
      img.src = src;
    };

    const resetEditorSliders = () => {
      rotationDeg = 0;
      if (zoomSlider) zoomSlider.value = '100';
      if (panXSlider) panXSlider.value = '0';
      if (panYSlider) panYSlider.value = '0';
      if (brightSlider) brightSlider.value = '100';
      renderEditorCanvas();
    };

    const applyThumbnailSource = (
      rawVal: string,
      mode: 'upload' | 'url' | 'default',
      labelDetail?: string,
    ) => {
      if (!previewImg || !previewStatus || !thumbFinalInput) return;

      if (mode === 'default' || !rawVal.trim()) {
        thumbFinalInput.value = '';
        previewImg.onload = null;
        previewImg.onerror = null;
        previewImg.src = DEFAULT_JETBOT_THUMBNAIL;
        loadEditorSource(DEFAULT_JETBOT_THUMBNAIL);
        previewStatus.textContent = 'Ảnh mặc định NVIDIA JetBot 3D (Sẵn sàng)';
        previewStatus.className = 'font-semibold text-slate-200 truncate';
        if (sourceBadge) {
          sourceBadge.textContent = 'Đang dùng: Ảnh JetBot mặc định';
          sourceBadge.className =
            'px-2.5 py-0.5 rounded-md bg-slate-800 text-slate-300 border border-white/10 text-[11px] font-medium';
        }
        clearThumbBtn?.classList.add('hidden');
        return;
      }

      const normalized = this.normalizeImageUrl(rawVal);
      thumbFinalInput.value = normalized;
      clearThumbBtn?.classList.remove('hidden');

      if (mode === 'url' && thumbInput && thumbInput.value.trim() !== rawVal.trim()) {
        thumbInput.value = rawVal.trim();
      }

      if (sourceBadge) {
        if (mode === 'upload') {
          sourceBadge.textContent = '✓ Đang dùng: Ảnh tải trực tiếp / Zalo';
          sourceBadge.className =
            'px-2.5 py-0.5 rounded-md bg-[#76B900]/25 text-[#90E000] border border-[#76B900]/60 text-[11px] font-semibold';
        } else {
          sourceBadge.textContent = '✓ Đang dùng: Đường dẫn URL ảnh';
          sourceBadge.className =
            'px-2.5 py-0.5 rounded-md bg-sky-500/25 text-sky-300 border border-sky-400/60 text-[11px] font-semibold';
        }
      }

      previewStatus.textContent = 'Đang tải xem trước ảnh...';
      previewStatus.className = 'font-semibold text-amber-300 truncate';

      previewImg.onload = () => {
        previewStatus.textContent =
          mode === 'upload'
            ? `✓ ${labelDetail || 'Ảnh đã sẵn sàng'} — Bấm "✂️ Chỉnh sửa ảnh" nếu muốn cắt/xoay`
            : '✓ Đường dẫn URL ảnh hợp lệ — Bấm "✂️ Chỉnh sửa ảnh" nếu muốn căn khung';
        previewStatus.className = 'font-semibold text-[#90E000] truncate';
        loadEditorSource(normalized);
      };
      previewImg.onerror = () => {
        previewStatus.textContent =
          '⚠ Không tải được ảnh từ URL này — Hệ thống sẽ dùng ảnh dự phòng nếu giữ nguyên';
        previewStatus.className = 'font-semibold text-amber-400 truncate';
        previewImg.src = DEFAULT_JETBOT_THUMBNAIL;
      };
      previewImg.src = normalized;
    };

    // Register global Ctrl+V callback for this modal
    this.activeClipboardImageCallback = (dataUrlOrUrl, mode, label) => {
      if (mode === 'upload' && uploadedFileName) {
        uploadedFileName.innerHTML = `Đã dán: <strong class="text-[#90E000]">${this.escapeHtml(label || 'Ảnh từ Zalo / Clipboard')}</strong>`;
      }
      resetEditorSliders();
      applyThumbnailSource(dataUrlOrUrl, mode, label);
    };

    const handleSelectedFile = async (file: File) => {
      if (
        !file.type.startsWith('image/') &&
        !/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)
      ) {
        this.showToast('Vui lòng chọn file định dạng hình ảnh (JPG, PNG, WEBP).');
        return;
      }
      try {
        if (uploadedFileName) {
          uploadedFileName.textContent = `Đang xử lý ảnh: ${file.name}...`;
        }
        const compressedDataUrl = await this.compressImageFileToDataUrl(file);
        if (uploadedFileName) {
          uploadedFileName.innerHTML = `Đã chọn: <strong class="text-[#90E000]">${this.escapeHtml(file.name)}</strong>`;
        }
        resetEditorSliders();
        applyThumbnailSource(compressedDataUrl, 'upload', file.name);
      } catch {
        this.showToast('Không thể đọc file ảnh đã chọn.');
      }
    };

    thumbFileInput?.addEventListener('change', () => {
      const file = thumbFileInput.files?.[0];
      if (file) {
        void handleSelectedFile(file);
      }
    });

    pasteBtn?.addEventListener('click', () => {
      void this.readImageFromSystemClipboard((dataUrlOrUrl, mode, label) => {
        if (mode === 'upload' && uploadedFileName) {
          uploadedFileName.innerHTML = `Đã dán: <strong class="text-[#90E000]">${this.escapeHtml(label || 'Ảnh từ Zalo')}</strong>`;
        }
        resetEditorSliders();
        applyThumbnailSource(dataUrlOrUrl, mode, label);
      });
    });

    dropzone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('border-[#90E000]', 'bg-[#76B900]/10');
    });
    dropzone?.addEventListener('dragleave', () => {
      dropzone.classList.remove('border-[#90E000]', 'bg-[#76B900]/10');
    });
    dropzone?.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('border-[#90E000]', 'bg-[#76B900]/10');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void handleSelectedFile(file);
      }
    });

    const triggerUrlApply = () => {
      const val = thumbInput?.value.trim() || '';
      if (val) {
        resetEditorSliders();
        applyThumbnailSource(val, 'url');
      } else if (!thumbFinalInput?.value.startsWith('data:image/')) {
        applyThumbnailSource('', 'default');
      }
    };

    thumbInput?.addEventListener('input', triggerUrlApply);
    applyUrlBtn?.addEventListener('click', triggerUrlApply);

    clearThumbBtn?.addEventListener('click', () => {
      if (thumbInput) thumbInput.value = '';
      if (thumbFileInput) thumbFileInput.value = '';
      if (uploadedFileName) {
        uploadedFileName.innerHTML =
          'Copy ảnh từ <strong class="text-white">Zalo</strong> rồi bấm <strong class="text-[#90E000]">Ctrl+V</strong> ngay tại cửa sổ này (hoặc bấm nút Dán bên dưới).';
      }
      resetEditorSliders();
      applyThumbnailSource('', 'default');
    });

    // Interactive Image Editor events
    toggleEditorBtn?.addEventListener('click', () => {
      if (!editorPanel) return;
      const isHidden = editorPanel.classList.contains('hidden');
      if (isHidden) {
        editorPanel.classList.remove('hidden');
        const currentSrc =
          thumbFinalInput?.value.trim() || DEFAULT_JETBOT_THUMBNAIL;
        loadEditorSource(currentSrc);
        setTimeout(() => {
          editorPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 50);
      } else {
        editorPanel.classList.add('hidden');
      }
    });

    zoomSlider?.addEventListener('input', renderEditorCanvas);
    panXSlider?.addEventListener('input', renderEditorCanvas);
    panYSlider?.addEventListener('input', renderEditorCanvas);
    brightSlider?.addEventListener('input', renderEditorCanvas);

    rotateBtn?.addEventListener('click', () => {
      rotationDeg = (rotationDeg + 90) % 360;
      renderEditorCanvas();
    });

    resetAdjustBtn?.addEventListener('click', resetEditorSliders);

    applyEditedBtn?.addEventListener('click', () => {
      if (!editorCanvas) return;
      try {
        const editedDataUrl = editorCanvas.toDataURL('image/jpeg', 0.85);
        applyThumbnailSource(
          editedDataUrl,
          'upload',
          'Ảnh đã cắt & căn chỉnh 4:3',
        );
        editorPanel?.classList.add('hidden');
        this.showToast('✂️ Đã áp dụng ảnh chỉnh sửa thành công!');
      } catch {
        this.showToast(
          'Ảnh từ link ngoài chặn xuất trực tiếp. Bạn hãy Copy ảnh đó rồi nhấn Ctrl+V để chỉnh sửa tự do nhé!',
        );
      }
    });

    // Initialize with existing thumbnail if editing an existing project
    if (initialThumbUrl && initialThumbUrl.trim()) {
      const isData = initialThumbUrl.startsWith('data:image/');
      if (!isData && thumbInput) {
        thumbInput.value = initialThumbUrl;
      }
      applyThumbnailSource(
        initialThumbUrl,
        isData ? 'upload' : 'url',
        isData ? 'Ảnh hiện tại của dự án' : undefined,
      );
    } else {
      loadEditorSource(DEFAULT_JETBOT_THUMBNAIL);
    }
  }

  // =========================================================================
  // EDIT PROJECT THUMBNAIL MODAL (AFTER PROJECT LINK HAS BEEN UPLOADED)
  // =========================================================================
  private openEditThumbnailModal(project: ShowcaseProject) {
    this.editThumbProject = project;
    this.isSavingThumb = false;

    const modal = document.getElementById('edit-thumbnail-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    modal.innerHTML = `
      <div class="nv-surface nv-modal-scroll w-full max-w-2xl max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7 space-y-5 my-auto border border-white/15 shadow-2xl">
        <div class="sticky top-0 z-20 bg-[#161F30]/95 backdrop-blur-sm flex items-start justify-between gap-4 border-b border-white/10 pb-3 -mt-1 pt-1">
          <div class="space-y-1">
            <div class="text-xs font-semibold text-sky-300 uppercase tracking-wide">
              Chỉnh sửa / Thay đổi ảnh đại diện dự án
            </div>
            <h2 class="text-lg sm:text-xl font-bold text-white">
              ${this.escapeHtml(project.title)}
            </h2>
            <p class="text-xs text-slate-300">
              Bạn có thể nhấn <strong class="text-[#90E000]">Ctrl + V</strong> ngay bây giờ để dán ảnh vừa Copy từ <strong class="text-white">Zalo</strong>, chọn ảnh từ máy, dán URL mới hoặc cắt/xoay ảnh.
            </p>
          </div>
          <button
            id="close-edit-thumb-modal-btn"
            type="button"
            class="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer shrink-0"
          >
            Đóng (Esc)
          </button>
        </div>

        <form id="edit-thumb-form" class="space-y-4" novalidate>
          <div class="space-y-2.5 p-4 rounded-xl bg-[#0B0F19]/90 border border-white/15">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-semibold text-slate-200">
                Chọn nguồn ảnh mới hoặc chỉnh sửa ảnh hiện tại
              </span>
              <span id="thumbnail-source-badge" class="px-2.5 py-0.5 rounded-md bg-slate-800 text-slate-300 border border-white/10 text-[11px] font-medium">
                Đang dùng: Ảnh hiện tại
              </span>
            </div>

            <input id="input-thumbnail-final" name="thumbnailFinal" type="hidden" value="" />

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <!-- Column 1: Direct File Upload + Zalo Clipboard Paste -->
              <div
                id="thumbnail-dropzone"
                class="p-3.5 rounded-xl bg-[#161F30]/90 border border-dashed border-[#76B900]/60 hover:border-[#76B900] transition-colors flex flex-col justify-between gap-2.5"
              >
                <div class="space-y-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-bold text-[#90E000]">
                      Cách 1: Tải từ máy / Dán từ Zalo
                    </span>
                    <span class="text-[10px] text-slate-300 bg-slate-900/80 px-1.5 py-0.5 rounded border border-white/10">
                      Ctrl+V · JPG · PNG
                    </span>
                  </div>
                  <p id="uploaded-file-name" class="text-[11px] text-slate-300 leading-relaxed">
                    Copy ảnh từ <strong class="text-white">Zalo</strong> rồi bấm <strong class="text-[#90E000]">Ctrl+V</strong> ngay tại cửa sổ này (hoặc bấm nút Dán bên dưới).
                  </p>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <label
                    for="input-thumbnail-file"
                    class="py-2 px-2.5 rounded-lg bg-[#76B900] hover:bg-[#86d100] text-slate-950 text-[11px] font-semibold text-center cursor-pointer transition-colors whitespace-nowrap"
                  >
                    📁 Chọn file từ máy
                  </label>
                  <button
                    id="paste-clipboard-img-btn"
                    type="button"
                    class="py-2 px-2.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500 text-emerald-200 hover:text-slate-950 border border-emerald-400/50 text-[11px] font-semibold text-center cursor-pointer transition-colors whitespace-nowrap"
                  >
                    📋 Dán ảnh Zalo (Ctrl+V)
                  </button>
                  <input
                    id="input-thumbnail-file"
                    type="file"
                    accept="image/*"
                    class="hidden"
                  />
                </div>
              </div>

              <!-- Column 2: Paste Image URL in Parallel -->
              <div
                id="thumbnail-url-card"
                class="p-3.5 rounded-xl bg-[#161F30]/90 border border-white/15 hover:border-slate-400/50 transition-colors flex flex-col justify-between gap-2.5"
              >
                <div class="space-y-1">
                  <label for="input-thumbnail-url" class="block text-xs font-bold text-sky-300">
                    Cách 2: Dán đường dẫn URL ảnh
                  </label>
                  <p class="text-[11px] text-slate-300 leading-relaxed">
                    Hỗ trợ link <strong class="text-white">https://</strong>, Google Drive, GitHub hoặc địa chỉ hình ảnh sao chép từ web.
                  </p>
                </div>

                <div class="flex items-center gap-1.5">
                  <input
                    id="input-thumbnail-url"
                    name="thumbnailUrl"
                    type="text"
                    placeholder="https://... hoặc link Google Drive"
                    class="w-full px-3 py-2 text-xs bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900] font-mono-tabular"
                  />
                  <button
                    id="apply-thumbnail-url-btn"
                    type="button"
                    class="px-3 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors shrink-0"
                  >
                    Áp dụng
                  </button>
                </div>
              </div>
            </div>

            <!-- Live Thumbnail Preview Bar + Edit Image Button -->
            <div
              id="thumbnail-preview-wrap"
              class="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-3"
            >
              <div class="flex items-center gap-3 min-w-0 flex-1">
                <img
                  id="thumbnail-live-preview"
                  src="${this.escapeHtml(this.resolveProjectThumbnail(project.thumbnailUrl))}"
                  alt="Xem trước ảnh dự án"
                  referrerpolicy="no-referrer"
                  class="w-20 h-14 object-cover rounded-lg border border-[#76B900]/50 bg-[#0B0F19] shrink-0"
                />
                <div class="text-xs text-slate-300 space-y-0.5 min-w-0 flex-1">
                  <div id="thumbnail-preview-status" class="font-semibold text-slate-200 truncate">
                    Đang hiển thị ảnh của dự án
                  </div>
                  <div class="text-[11px] text-slate-400 truncate">
                    Bấm <strong class="text-sky-300">✂️ Chỉnh sửa ảnh</strong> bên phải để cắt/xoay/phóng to khung hình.
                  </div>
                </div>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button
                  id="toggle-thumb-editor-btn"
                  type="button"
                  class="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
                >
                  ✂️ Chỉnh sửa ảnh
                </button>
                <button
                  id="clear-thumbnail-btn"
                  type="button"
                  class="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
                >
                  Đặt lại mặc định
                </button>
              </div>
            </div>

            <!-- Interactive Image Adjustment / Crop Studio -->
            <div
              id="thumbnail-editor-panel"
              class="pt-3 border-t border-white/10 space-y-3 bg-[#161F30]/80 p-3.5 rounded-xl"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-bold text-sky-300">
                  ✂️ Khung chỉnh sửa & căn chỉnh ảnh (Tỷ lệ chuẩn 4:3)
                </span>
                <div class="flex items-center gap-1.5">
                  <button
                    id="editor-rotate-btn"
                    type="button"
                    class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-white border border-white/15 text-[11px] font-semibold cursor-pointer"
                  >
                    ↻ Xoay 90°
                  </button>
                  <button
                    id="editor-reset-adjust-btn"
                    type="button"
                    class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-white/15 text-[11px] cursor-pointer"
                  >
                    Đặt lại góc
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                <div class="flex justify-center bg-[#0B0F19] p-2 rounded-lg border border-white/10">
                  <canvas
                    id="thumbnail-editor-canvas"
                    width="640"
                    height="480"
                    class="w-full max-w-[260px] aspect-[4/3] rounded border border-[#76B900]/50"
                  ></canvas>
                </div>

                <div class="space-y-2.5 text-xs">
                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Phóng to (Zoom):</span>
                      <span id="editor-zoom-val" class="font-mono-tabular text-[#90E000]">100%</span>
                    </div>
                    <input id="editor-zoom-slider" type="range" min="100" max="250" value="100" class="nv-slider w-full" />
                  </div>

                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Dịch ngang (Trái / Phải):</span>
                      <span id="editor-panx-val" class="font-mono-tabular text-slate-200">0</span>
                    </div>
                    <input id="editor-panx-slider" type="range" min="-100" max="100" value="0" class="nv-slider w-full" />
                  </div>

                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Dịch dọc (Lên / Xuống):</span>
                      <span id="editor-pany-val" class="font-mono-tabular text-slate-200">0</span>
                    </div>
                    <input id="editor-pany-slider" type="range" min="-100" max="100" value="0" class="nv-slider w-full" />
                  </div>

                  <div class="space-y-1">
                    <div class="flex justify-between text-slate-300">
                      <span>Độ sáng (Brightness):</span>
                      <span id="editor-bright-val" class="font-mono-tabular text-amber-300">100%</span>
                    </div>
                    <input id="editor-bright-slider" type="range" min="60" max="150" value="100" class="nv-slider w-full" />
                  </div>

                  <button
                    id="apply-edited-thumb-btn"
                    type="button"
                    class="w-full py-2 px-3 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer transition-colors"
                  >
                    ✓ Áp dụng khung cắt này vào xem trước
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="sticky bottom-0 z-20 bg-[#161F30]/95 backdrop-blur-sm pt-3 pb-1 border-t border-white/10 flex items-center justify-end gap-3">
            <button
              id="cancel-edit-thumb-btn"
              type="button"
              class="px-4 py-2.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer"
            >
              Hủy
            </button>
            <button
              id="save-edit-thumb-btn"
              type="submit"
              class="px-5 py-2.5 text-xs font-semibold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors cursor-pointer"
            >
              Lưu ảnh đại diện mới
            </button>
          </div>
        </form>
      </div>
    `;

    document
      .getElementById('close-edit-thumb-modal-btn')
      ?.addEventListener('click', () => this.closeEditThumbnailModal());
    document
      .getElementById('cancel-edit-thumb-btn')
      ?.addEventListener('click', () => this.closeEditThumbnailModal());

    modal.onclick = (e) => {
      if (e.target === modal) this.closeEditThumbnailModal();
    };

    this.bindThumbnailPickerAndEditor(modal, project.thumbnailUrl);

    const form = document.getElementById(
      'edit-thumb-form',
    ) as HTMLFormElement | null;
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleSaveEditedProjectThumbnail(form);
    });
  }

  private closeEditThumbnailModal() {
    this.editThumbProject = null;
    this.isSavingThumb = false;
    this.activeClipboardImageCallback = null;
    const modal = document.getElementById('edit-thumbnail-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  private async handleSaveEditedProjectThumbnail(form: HTMLFormElement) {
    if (this.isSavingThumb || !this.editThumbProject) return;

    const target = this.editThumbProject;
    const formData = new FormData(form);
    const finalThumb = String(formData.get('thumbnailFinal') || '').trim();
    const rawThumbnailUrl = String(formData.get('thumbnailUrl') || '').trim();
    const newThumbnailUrl =
      this.normalizeImageUrl(finalThumb || rawThumbnailUrl) || null;

    this.isSavingThumb = true;
    const saveBtn = document.getElementById(
      'save-edit-thumb-btn',
    ) as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Đang lưu ảnh...';
    }

    try {
      await fetch(`/api/projects/${target.id}/thumbnail`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thumbnailUrl: newThumbnailUrl }),
      });
    } catch {
      // Proceed with Firestore & local update even if SQL backend is unreachable
    } finally {
      this.isSavingThumb = false;
    }

    target.thumbnailUrl = newThumbnailUrl;
    await saveProjectToFirestore(target);
    this.saveLocalFallback(this.projects);
    this.refreshAllProjectViews();
    this.closeEditThumbnailModal();
    this.showToast(`Đã cập nhật ảnh đại diện cho dự án "${target.title}"!`);
  }

  private normalizeImageUrl(rawUrl: string | null | undefined): string {
    if (!rawUrl) return '';
    let url = String(rawUrl).trim();
    if (!url) return '';

    // Support base64 data URLs (e.g. from Google Images or local file upload)
    if (/^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(url)) {
      return url;
    }

    // Rewrite legacy /public/assets/... or /src/assets/images/... paths so production builds on Vercel work
    if (url.startsWith('/public/')) {
      return url.replace(/^\/public\//, '/');
    }
    if (url.startsWith('/src/assets/images/')) {
      return DEFAULT_JETBOT_THUMBNAIL;
    }
    if (url.startsWith('/')) {
      return url;
    }

    // Auto-prepend https:// if user pasted a domain without protocol
    if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    }

    // Convert Google Drive share links into direct image URLs
    const gdriveFileMatch = url.match(
      /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i,
    );
    if (gdriveFileMatch?.[1]) {
      return `https://lh3.googleusercontent.com/d/${gdriveFileMatch[1]}=w1200`;
    }
    const gdriveOpenMatch = url.match(
      /drive\.google\.com\/(?:open|uc)\?.*?id=([a-zA-Z0-9_-]+)/i,
    );
    if (gdriveOpenMatch?.[1]) {
      return `https://lh3.googleusercontent.com/d/${gdriveOpenMatch[1]}=w1200`;
    }

    // Convert GitHub blob image links into raw.githubusercontent.com direct links
    const githubBlobMatch = url.match(
      /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i,
    );
    if (githubBlobMatch) {
      return `https://raw.githubusercontent.com/${githubBlobMatch[1]}/${githubBlobMatch[2]}/${githubBlobMatch[3]}`;
    }

    return url;
  }

  private resolveProjectThumbnail(thumbnailUrl: string | null | undefined): string {
    const normalized = this.normalizeImageUrl(thumbnailUrl);
    const safeSrc = sanitizeSafeThumbnailSrc(normalized);
    return safeSrc || DEFAULT_JETBOT_THUMBNAIL;
  }

  private compressImageFileToDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('File read error'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Image decode error'));
        img.onload = () => {
          const maxW = 900;
          const maxH = 600;
          let { width, height } = img;
          if (width > maxW || height > maxH) {
            const ratio = Math.min(maxW / width, maxH / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(String(reader.result));
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  private async handleProjectSubmit(form: HTMLFormElement) {
    if (this.isSubmitting) return;

    const formData = new FormData(form);
    const title = String(formData.get('title') || '').trim();
    const author = String(formData.get('author') || '').trim();
    let webappUrl = String(formData.get('webappUrl') || '').trim();
    const finalThumb = String(formData.get('thumbnailFinal') || '').trim();
    const rawThumbnailUrl = String(formData.get('thumbnailUrl') || '').trim();
    const thumbnailUrl = this.normalizeImageUrl(finalThumb || rawThumbnailUrl);
    const description = String(formData.get('description') || '').trim();
    const features = formData
      .getAll('features')
      .map((v) => String(v) as FeatureKey);

    const errorEl = document.getElementById('submit-form-error');
    const showError = (msg: string) => {
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.classList.remove('hidden');
      }
    };

    if (!title || !author || !webappUrl || !description) {
      showError(
        'Vui lòng điền đầy đủ các trường bắt buộc: Tên dự án, Tên tác giả/Nhóm, URL Webapp và Mô tả.',
      );
      return;
    }

    if (!/^https?:\/\//i.test(webappUrl)) {
      webappUrl = `https://${webappUrl}`;
    }

    if (features.length === 0) {
      showError(
        'Vui lòng tích chọn ít nhất 1 tính năng có trong Webapp của bạn.',
      );
      return;
    }

    // Strictly forbid & block uploading projects with sensitive content
    const modCheck = checkProjectSubmissionModeration(
      {
        title,
        author,
        webappUrl,
        thumbnailUrl: thumbnailUrl || null,
        description,
      },
      this.moderationConfig,
    );
    if (modCheck.blocked) {
      this.recordBlockedContentAttempt(
        'project',
        `${title} (${author})`,
        modCheck,
      );
      const blockMsg = `🚫 CẤM TẢI LÊN NỘI DUNG NHẠY CẢM [${modCheck.category}]: ${modCheck.reason} Hệ thống nghiêm cấm đăng tải các bài có nội dung nhạy cảm.`;
      showError(blockMsg);
      this.showToast(
        `🚫 Cấm đăng tải: Phát hiện nội dung nhạy cảm tại "${modCheck.fieldLabel}"!`,
      );
      return;
    }

    this.isSubmitting = true;
    const submitBtn = document.getElementById(
      'confirm-submit-btn',
    ) as HTMLButtonElement | null;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang kiểm duyệt & lưu dự án...';
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      const freshToken = await this.getActiveBearerToken();
      if (freshToken) {
        headers.Authorization = `Bearer ${freshToken}`;
      }

      const response = await fetch('/api/projects', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title,
          author,
          webappUrl,
          thumbnailUrl: thumbnailUrl || null,
          description,
          features,
        }),
      });

      if (
        response.status === 400 ||
        response.status === 422 ||
        response.status === 429
      ) {
        const errData = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        const errMsg =
          errData.error ||
          'Bài đăng bị từ chối do chứa nội dung nhạy cảm hoặc không hợp lệ.';
        showError(errMsg);
        this.showToast(`🚫 ${errMsg}`);
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Xác nhận đăng tải lên Hub';
        }
        return;
      }

      if (response.ok) {
        const data = (await response.json()) as { project: ShowcaseProject };
        const createdProj: ShowcaseProject = {
          ...data.project,
          reviews: data.project.reviews || [],
        };
        this.lastApiProjects.unshift(createdProj);
        this.lastFirestoreProjects.unshift(createdProj);
        this.projects = this.mergeAndDeduplicateProjects(
          this.lastFirestoreProjects,
          this.lastApiProjects,
        );
        await saveProjectToFirestore(createdProj);
      } else {
        throw new Error('Fallback to cloud Firestore persistence');
      }
    } catch {
      const cloudProject: ShowcaseProject = {
        id: Date.now(),
        title,
        author,
        webappUrl,
        thumbnailUrl: thumbnailUrl || null,
        description,
        features,
        likes: 1,
        reviews: [],
        createdAt: new Date().toISOString(),
      };
      this.lastFirestoreProjects.unshift(cloudProject);
      this.projects = this.mergeAndDeduplicateProjects(
        this.lastFirestoreProjects,
        this.lastApiProjects,
      );
      await saveProjectToFirestore(cloudProject);
    } finally {
      this.isSubmitting = false;
    }

    this.saveLocalFallback(this.projects);
    this.refreshAllProjectViews();
    this.closeSubmitModal();
    this.showToast(`Đã đăng tải dự án "${title}" thành công!`);
  }

  private showToast(message: string) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className =
      'px-4 py-3 rounded-xl bg-[#161F30] border border-[#76B900] text-xs font-medium text-white shadow-lg transition-opacity duration-200';
    toast.textContent = message;
    container.appendChild(toast);

    window.setTimeout(() => {
      toast.style.opacity = '0';
      window.setTimeout(() => toast.remove(), 200);
    }, 3600);
  }

  // =========================================================================
  // BACKGROUND MUSIC PLAYER (YOUTUBE IFRAME API + WEB AUDIO + HOST MANAGER)
  // =========================================================================
  private async loadMusicPlaylist() {
    // Restore visitor's personal preference (selected track index, volume, personal custom song, personal mode)
    try {
      const savedPref = localStorage.getItem(PERSONAL_MUSIC_PREF_KEY);
      if (savedPref) {
        const pref = JSON.parse(savedPref) as {
          trackIndex?: number;
          volume?: number;
          shuffle?: boolean;
          isPersonalMode?: boolean;
          personalCustomTrack?: MusicTrack | null;
        };
        if (typeof pref.trackIndex === 'number' && pref.trackIndex >= 0) {
          this.currentTrackIndex = pref.trackIndex;
        }
        if (typeof pref.volume === 'number' && pref.volume >= 0 && pref.volume <= 100) {
          this.musicVolume = pref.volume;
        }
        if (typeof pref.shuffle === 'boolean') {
          this.isShuffleEnabled = pref.shuffle;
        }
        if (typeof pref.isPersonalMode === 'boolean') {
          this.isPersonalMode = pref.isPersonalMode;
        }
        if (pref.personalCustomTrack && pref.personalCustomTrack.url) {
          this.personalCustomTrack = pref.personalCustomTrack;
        }
      }
    } catch {
      // Ignore storage error
    }

    // 1. Try Cloud Firestore Broadcast first (ensures instant cross-device sync from Host)
    const broadcast = await fetchMusicBroadcastFromFirestore();
    if (broadcast) {
      this.hostBroadcastState = broadcast;
      if (Array.isArray(broadcast.playlist) && broadcast.playlist.length > 0) {
        this.musicPlaylist = broadcast.playlist;
        this.saveMusicPlaylistLocal();
      }
      if (!this.isPersonalMode) {
        const matchedIdx = this.musicPlaylist.findIndex(
          (t) => t.id === broadcast.currentTrackId,
        );
        if (matchedIdx !== -1) {
          this.currentTrackIndex = matchedIdx;
        }
      }
      this.renderFloatingMusicWidget();
      return;
    }

    // 2. Try Cloud Firestore Tracks
    const cloudTracks = await fetchMusicTracksFromFirestore();
    if (cloudTracks && cloudTracks.length > 0) {
      this.musicPlaylist = cloudTracks;
      this.saveMusicPlaylistLocal();
      if (this.currentTrackIndex >= this.musicPlaylist.length) {
        this.currentTrackIndex = 0;
      }
      this.renderFloatingMusicWidget();
      return;
    }

    // 3. Try backend /api/music/broadcast
    try {
      const res = await fetch('/api/music/broadcast');
      if (res.ok) {
        const data = (await res.json()) as {
          broadcast?: MusicBroadcastState;
          tracks?: MusicTrack[];
        };
        if (data.broadcast) {
          this.hostBroadcastState = data.broadcast;
        }
        if (Array.isArray(data.tracks) && data.tracks.length > 0) {
          this.musicPlaylist = data.tracks;
          this.saveMusicPlaylistLocal();
          if (data.broadcast) {
            void saveMusicBroadcastToFirestore(data.broadcast);
          }
          if (!this.isPersonalMode && data.broadcast) {
            const matchedIdx = this.musicPlaylist.findIndex(
              (t) => t.id === data.broadcast?.currentTrackId,
            );
            if (matchedIdx !== -1) {
              this.currentTrackIndex = matchedIdx;
            }
          }
          this.renderFloatingMusicWidget();
          return;
        }
      }
    } catch {
      // Fallback to localStorage or default playlist
    }

    // 4. Fallback to localStorage or DEFAULT_MUSIC_PLAYLIST and seed Firestore
    try {
      const raw = localStorage.getItem(MUSIC_PLAYLIST_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as MusicTrack[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          this.musicPlaylist = parsed;
        }
      }
    } catch {
      // Ignore storage error
    }

    if (cloudTracks && cloudTracks.length === 0) {
      for (const t of this.musicPlaylist) {
        void saveMusicTrackToFirestore(t);
      }
    }
    if (this.currentTrackIndex >= this.musicPlaylist.length) {
      this.currentTrackIndex = 0;
    }
    this.renderFloatingMusicWidget();
  }

  private saveMusicPlaylistLocal() {
    try {
      localStorage.setItem(
        MUSIC_PLAYLIST_STORAGE_KEY,
        JSON.stringify(this.musicPlaylist),
      );
    } catch {
      // Ignore storage error
    }
  }

  private savePersonalMusicPreference() {
    try {
      localStorage.setItem(
        PERSONAL_MUSIC_PREF_KEY,
        JSON.stringify({
          trackIndex: this.currentTrackIndex,
          volume: this.musicVolume,
          shuffle: this.isShuffleEnabled,
          isPersonalMode: this.isPersonalMode,
          personalCustomTrack: this.personalCustomTrack,
        }),
      );
    } catch {
      // Ignore storage error
    }
  }

  private broadcastCurrentTrackToAllDevices() {
    if (!this.isHostAuthenticated()) return;
    const current = this.getActiveMusicTrack();
    const state: MusicBroadcastState = {
      currentTrackId: current.id,
      currentTrack: { ...current },
      playlist: [...this.musicPlaylist],
      isPlaying: this.isMusicPlaying,
      updatedAt: new Date().toISOString(),
      broadcastBy: HOST_EMAIL,
    };
    this.hostBroadcastState = state;
    void saveMusicBroadcastToFirestore(state);
    void (async () => {
      try {
        const token = await this.getActiveBearerToken();
        if (token) {
          await fetch('/api/music/broadcast', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              currentTrackId: current.id,
              isPlaying: this.isMusicPlaying,
            }),
          });
        }
      } catch {
        // Ignore network warning
      }
    })();
  }

  private extractYouTubeId(rawUrl: string, allowBareId = false): string | null {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;

    // Match watch?v=, youtu.be/, embed/, shorts/, live/
    const patterns = [
      /(?:youtube\.com\/watch\?.*v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/|youtube\.com\/live\/|youtube-nocookie\.com\/embed\/)([a-zA-Z0-9_-]{11})/i,
      /^https?:\/\/[^/]*youtube[^/]*\/.*[?&]v=([a-zA-Z0-9_-]{11})/i,
    ];
    for (const pattern of patterns) {
      const m = trimmed.match(pattern);
      if (m?.[1]) return m[1];
    }

    // Only accept bare 11-char ID when explicitly allowed (e.g. direct ID field, never in song name search)
    if (allowBareId && /^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
      return trimmed;
    }
    return null;
  }

  private async fetchYouTubeMetadata(
    videoId: string,
  ): Promise<{ title: string; author: string } | null> {
    try {
      const res = await fetch(
        `https://noembed.com/embed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      );
      if (!res.ok) return null;
      const data = (await res.json()) as {
        title?: string;
        author_name?: string;
      };
      if (data && data.title) {
        return {
          title: data.title.trim(),
          author: (data.author_name || 'YouTube Music').trim(),
        };
      }
    } catch {
      // Ignore network error
    }
    return null;
  }

  private broadcastPlaylistToFirestore() {
    if (!this.isHostAuthenticated()) return;
    const current = this.getActiveMusicTrack();
    const state: MusicBroadcastState = {
      currentTrackId: current.id,
      currentTrack: { ...current },
      playlist: [...this.musicPlaylist],
      isPlaying: this.isMusicPlaying,
      updatedAt: new Date().toISOString(),
      broadcastBy: HOST_EMAIL,
    };
    this.hostBroadcastState = state;
    void saveMusicBroadcastToFirestore(state);
  }

  private sortEmbedFriendlyResults(items: YouTubeSearchResult[]): YouTubeSearchResult[] {
    const scoreItem = (item: YouTubeSearchResult): number => {
      const t = (item.title || '').toLowerCase();
      const c = (item.channel || '').toLowerCase();
      let s = 0;
      if (/(lyrics|lyric|lời bài hát|vietsub|audio|official audio|topic|lofi|chill|remix|cover|acoustic)/i.test(t)) {
        s += 3;
      }
      if (c.includes('- topic')) s += 2;
      if (/(official music video|official video|m\/v|\bmv\b)/i.test(t) || c.endsWith('vevo')) {
        s -= 2;
      }
      return s;
    };
    return [...items].sort((a, b) => scoreItem(b) - scoreItem(a));
  }

  private async fetchYouTubeSearchWithFallbacks(
    rawQuery: string,
  ): Promise<YouTubeSearchResult[]> {
    const q = rawQuery.trim();
    if (!q) return [];

    // 1. Check if user pasted a direct YouTube URL
    const directYtId = this.extractYouTubeId(q, false);
    if (directYtId) {
      let title = `Video YouTube (${directYtId})`;
      let channel = 'YouTube Video';
      const meta = await this.fetchYouTubeMetadata(directYtId);
      if (meta) {
        title = meta.title;
        channel = meta.author;
      }
      return [
        {
          videoId: directYtId,
          title,
          channel,
          thumbnail: `https://img.youtube.com/vi/${directYtId}/hqdefault.jpg`,
          duration: '',
          url: `https://www.youtube.com/watch?v=${directYtId}`,
        },
      ];
    }

    // 2. Check sensitive content moderation on client
    const modCheck = checkProjectSubmissionModeration(
      {
        title: q,
        author: 'Search',
        webappUrl: 'https://youtube.com',
        description: q,
      },
      this.moderationConfig,
    );
    if (modCheck.blocked) {
      throw new Error(modCheck.reason);
    }

    // 3. Primary: Backend /api/music/search-youtube
    try {
      const res = await fetch(`/api/music/search-youtube?q=${encodeURIComponent(q)}`);
      if (res.status === 422) {
        const errData = (await res.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
        };
        throw new Error(errData.error || errData.message || 'Từ khóa tìm kiếm chứa nội dung nhạy cảm.');
      }
      if (res.ok) {
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = (await res.json()) as {
            results?: YouTubeSearchResult[];
            error?: string;
          };
          if (data.error) {
            throw new Error(data.error);
          }
          if (Array.isArray(data.results) && data.results.length > 0) {
            return this.sortEmbedFriendlyResults(data.results);
          }
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('nhạy cảm')) {
        throw err;
      }
      // Continue to client-side public API fallbacks
    }

    // 4. Client-Side Direct Fallback (Works on static Vercel & anywhere without backend)
    const pipedEndpoints = [
      `https://api.piped.private.coffee/search?q=${encodeURIComponent(q)}&filter=videos`,
      `https://pipedapi.kavin.rocks/search?q=${encodeURIComponent(q)}&filter=videos`,
    ];

    for (const endpoint of pipedEndpoints) {
      try {
        const res = await fetch(endpoint, {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          items?: Array<{
            url?: string;
            title?: string;
            uploaderName?: string;
            duration?: number;
          }>;
        };
        const items = data?.items || [];
        const parsed: YouTubeSearchResult[] = [];
        for (const item of items) {
          const vidMatch = String(item.url || '').match(/v=([a-zA-Z0-9_-]{11})/);
          if (!vidMatch?.[1]) continue;
          const videoId = vidMatch[1];
          if (parsed.some((r) => r.videoId === videoId)) continue;
          const durSec = Number(item.duration) || 0;
          const duration =
            durSec > 0
              ? `${Math.floor(durSec / 60)}:${String(durSec % 60).padStart(2, '0')}`
              : '';
          parsed.push({
            videoId,
            title: String(item.title || `YouTube (${videoId})`).slice(0, 200),
            channel: String(item.uploaderName || 'YouTube').slice(0, 100),
            thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
            duration,
            url: `https://www.youtube.com/watch?v=${videoId}`,
          });
          if (parsed.length >= 10) break;
        }
        if (parsed.length > 0) {
          return this.sortEmbedFriendlyResults(parsed);
        }
      } catch {
        // Try next fallback endpoint
      }
    }

    return [];
  }

  private async searchYouTubeTracks(query: string): Promise<void> {
    const q = query.trim();
    if (!q) {
      this.showToast('Vui lòng nhập tên bài hát cần tìm kiếm trên YouTube.');
      return;
    }
    this.youtubeSearchQuery = q;
    this.isSearchingYoutube = true;
    this.youtubeSearchError = '';
    this.renderFloatingMusicWidget();
    if (this.isHostMusicModalOpen) {
      this.renderHostMusicModalTrackList();
    }

    try {
      const results = await this.fetchYouTubeSearchWithFallbacks(q);
      this.youtubeSearchResults = results;
      if (this.youtubeSearchResults.length === 0) {
        this.youtubeSearchError =
          'Không tìm thấy kết quả nào phù hợp trên YouTube. Bạn hãy thử từ khóa khác hoặc dán trực tiếp link bài hát.';
      }
    } catch (err: unknown) {
      this.youtubeSearchError =
        err instanceof Error ? err.message : 'Lỗi kết nối khi tìm kiếm trên YouTube.';
      this.youtubeSearchResults = [];
    } finally {
      this.isSearchingYoutube = false;
      this.renderFloatingMusicWidget();
      if (this.isHostMusicModalOpen) {
        this.renderHostMusicModalTrackList();
      }
    }
  }

  private playSearchResultImmediately(result: YouTubeSearchResult) {
    this.triedFailedYtVideoIds.clear();
    this.personalCustomTrack = {
      id: Date.now(),
      title: result.title,
      artist: result.channel || 'YouTube Music',
      sourceType: 'youtube',
      url: result.url,
      youtubeId: result.videoId,
    };
    this.isPersonalMode = true;
    this.loadedYtVideoId = null;
    this.savePersonalMusicPreference();
    this.startCurrentTrackPlayback();
    this.renderFloatingMusicWidget();
    this.showToast(`▶ Đang phát ngay: "${result.title}" (Phát riêng trên thiết bị này)`);
  }

  private async addSearchResultToSharedPlaylist(result: YouTubeSearchResult) {
    if (!this.isHostAuthenticated()) {
      this.showToast('Chỉ tài khoản Host mới có quyền thêm bài hát vào kho nhạc chung.');
      return;
    }

    const existing = this.musicPlaylist.find(
      (t) => t.youtubeId === result.videoId || t.url.includes(result.videoId),
    );
    if (existing) {
      this.showToast(`Bài hát "${result.title}" đã có sẵn trong kho nhạc chung.`);
      return;
    }

    const newTrack: MusicTrack = {
      id: Date.now(),
      title: result.title,
      artist: result.channel || 'YouTube Music',
      sourceType: 'youtube',
      url: result.url,
      youtubeId: result.videoId,
      addedBy: 'Host Quản Trị Viên',
      createdAt: new Date().toISOString(),
    };

    try {
      const token = await this.getActiveBearerToken();
      if (token) {
        await fetch('/api/music', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(newTrack),
        });
      }
    } catch {
      // Continue with Firestore
    }

    this.musicPlaylist.push(newTrack);
    this.saveMusicPlaylistLocal();
    await saveMusicTrackToFirestore(newTrack);

    // Keep currently playing song intact without switching or restarting!
    this.broadcastPlaylistToFirestore();

    this.renderFloatingMusicWidget();
    if (this.isHostMusicModalOpen) {
      this.renderHostMusicModalTrackList();
    }
    this.showToast(`✓ Đã thêm "${newTrack.title}" vào kho chung (vẫn giữ bài đang phát)!`);
  }

  private async handleYoutubeEmbedErrorFallback() {
    if (this.loadedYtVideoId) {
      this.triedFailedYtVideoIds.add(this.loadedYtVideoId);
    }

    // 1. If we have other untried search results in youtubeSearchResults, try the next embed-friendly one automatically!
    const nextCandidate = this.youtubeSearchResults.find(
      (r) => !this.triedFailedYtVideoIds.has(r.videoId),
    );
    if (nextCandidate && this.personalCustomTrack) {
      this.personalCustomTrack = {
        ...this.personalCustomTrack,
        url: nextCandidate.url,
        youtubeId: nextCandidate.videoId,
      };
      this.loadedYtVideoId = null;
      this.savePersonalMusicPreference();
      this.startCurrentTrackPlayback();
      return;
    }

    // 2. Otherwise search for "<current track title> lyrics audio" which allows 3rd-party embedding
    const active = this.getActiveMusicTrack();
    if (active && active.title && this.triedFailedYtVideoIds.size <= 3) {
      try {
        const cleanSongTitle = active.title
          .replace(/\(official.*?\)|\[official.*?\]/gi, '')
          .trim();
        const backupResults = await this.fetchYouTubeSearchWithFallbacks(
          `${cleanSongTitle} lyrics audio`,
        );
        const backup = backupResults.find(
          (r) => !this.triedFailedYtVideoIds.has(r.videoId),
        );
        if (backup) {
          if (this.personalCustomTrack) {
            this.personalCustomTrack = {
              ...this.personalCustomTrack,
              url: backup.url,
              youtubeId: backup.videoId,
            };
          } else {
            active.youtubeId = backup.videoId;
            active.url = backup.url;
          }
          this.loadedYtVideoId = null;
          this.startCurrentTrackPlayback();
          return;
        }
      } catch {
        // Proceed to next track fallback
      }
    }

    this.showToast(
      'Video YouTube này bị chủ sở hữu chặn nhúng trên web. Đang chuyển sang bài tiếp theo...',
    );
    this.playNextMusicTrack();
  }

  private initMusicPlayerEngine() {
    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.preload = 'none';
      this.audioEl.volume = this.musicVolume / 100;
      this.audioEl.addEventListener('ended', () => {
        this.playNextMusicTrack();
      });
      this.audioEl.addEventListener('error', () => {
        if (this.isMusicPlaying) {
          this.showToast(
            'Không thể phát trực tiếp file âm thanh này, đang chuyển sang bài tiếp theo...',
          );
          this.playNextMusicTrack();
        }
      });
    }

    // Load YouTube IFrame API script if not already loaded
    if (!window.YT) {
      const existingScript = document.getElementById('yt-iframe-api-script');
      if (!existingScript) {
        const tag = document.createElement('script');
        tag.id = 'yt-iframe-api-script';
        tag.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(tag);
      }
    }

    const setupYtInstance = () => {
      if (!window.YT || !window.YT.Player || this.ytPlayer) return;
      const defaultTrack = this.getActiveMusicTrack();
      const initialVideoId =
        defaultTrack?.sourceType === 'youtube' && defaultTrack.youtubeId
          ? defaultTrack.youtubeId
          : 'jfKfPfyJRdk';

      this.ytPlayer = new window.YT.Player('yt-bg-player-frame', {
        width: '256',
        height: '144',
        videoId: initialVideoId,
        playerVars: {
          autoplay: 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          modestbranding: 1,
          playsinline: 1,
          rel: 0,
          origin: window.location.origin,
        },
        events: {
          onReady: (event) => {
            this.ytPlayerReady = true;
            event.target.unMute?.();
            event.target.setVolume(this.musicVolume);
            if (this.pendingYtVideoId) {
              const vid = this.pendingYtVideoId;
              const shouldPlay = this.pendingYtAutoPlay;
              this.pendingYtVideoId = null;
              this.loadedYtVideoId = vid;
              if (shouldPlay) {
                event.target.loadVideoById(vid);
                event.target.playVideo();
              } else {
                event.target.cueVideoById(vid);
              }
            }
          },
          onStateChange: (event) => {
            const endedState = window.YT?.PlayerState?.ENDED ?? 0;
            const playingState = window.YT?.PlayerState?.PLAYING ?? 1;
            const pausedState = window.YT?.PlayerState?.PAUSED ?? 2;

            const activeElId = document.activeElement?.id || '';
            const isTypingInMusicInput =
              activeElId === 'yt-song-search-input' ||
              activeElId === 'personal-music-url-input';

            if (event.data === endedState) {
              this.playNextMusicTrack();
            } else if (event.data === playingState) {
              if (!this.isMusicPlaying) {
                this.isMusicPlaying = true;
                if (!isTypingInMusicInput) {
                  this.renderFloatingMusicWidget();
                }
              }
            } else if (event.data === pausedState) {
              if (this.isMusicPlaying && !this.pendingYtVideoId) {
                this.isMusicPlaying = false;
                if (!isTypingInMusicInput) {
                  this.renderFloatingMusicWidget();
                }
              }
            }
          },
          onError: () => {
            if (this.isMusicPlaying) {
              void this.handleYoutubeEmbedErrorFallback();
            }
          },
        },
      });
    };

    if (window.YT && window.YT.Player) {
      setupYtInstance();
    } else {
      window.onYouTubeIframeAPIReady = () => {
        setupYtInstance();
      };
    }
  }

  private getActiveMusicTrack(): MusicTrack {
    if (this.personalCustomTrack) {
      return this.personalCustomTrack;
    }
    if (this.musicPlaylist.length === 0) {
      return DEFAULT_MUSIC_PLAYLIST[0];
    }
    const safeIdx =
      ((this.currentTrackIndex % this.musicPlaylist.length) +
        this.musicPlaylist.length) %
      this.musicPlaylist.length;
    return this.musicPlaylist[safeIdx];
  }

  private startCurrentTrackPlayback() {
    const track = this.getActiveMusicTrack();
    if (!track) return;

    if (track.sourceType === 'youtube') {
      const ytId = track.youtubeId || this.extractYouTubeId(track.url, true);
      if (!ytId) {
        this.showToast('Link YouTube không hợp lệ.');
        return;
      }
      // Pause HTML5 audio if running
      if (this.audioEl) {
        this.audioEl.pause();
      }
      this.isMusicPlaying = true;
      if (this.ytPlayer && this.ytPlayerReady) {
        this.ytPlayer.unMute?.();
        this.ytPlayer.setVolume(this.musicVolume);
        if (this.loadedYtVideoId !== ytId) {
          this.loadedYtVideoId = ytId;
          this.ytPlayer.loadVideoById(ytId);
        }
        this.ytPlayer.playVideo();
      } else {
        this.pendingYtVideoId = ytId;
        this.pendingYtAutoPlay = true;
      }
    } else {
      // Direct Web Audio (.mp3 / .ogg / .wav)
      if (this.ytPlayer && this.ytPlayerReady) {
        try {
          this.ytPlayer.pauseVideo();
        } catch {
          // Ignore YT pause warning
        }
      }
      if (this.audioEl) {
        if (this.audioEl.src !== track.url) {
          this.audioEl.src = track.url;
        }
        this.audioEl.volume = this.musicVolume / 100;
        this.isMusicPlaying = true;
        this.audioEl.play().catch(() => {
          this.isMusicPlaying = false;
          this.renderFloatingMusicWidget();
          this.showToast('Hãy bấm nút ▶ Mở nhạc để bắt đầu phát âm thanh.');
        });
      }
    }
    this.renderFloatingMusicWidget();
    if (this.isHostMusicModalOpen) {
      this.renderHostMusicModalTrackList();
    }
  }

  private pauseCurrentTrackPlayback() {
    this.isMusicPlaying = false;
    if (this.audioEl) {
      this.audioEl.pause();
    }
    if (this.ytPlayer && this.ytPlayerReady) {
      try {
        this.ytPlayer.pauseVideo();
      } catch {
        // Ignore YT pause error
      }
    }
    this.renderFloatingMusicWidget();
    if (this.isHostMusicModalOpen) {
      this.renderHostMusicModalTrackList();
    }
  }

  private toggleMusicPlayPause() {
    if (this.isMusicPlaying) {
      this.pauseCurrentTrackPlayback();
    } else {
      this.startCurrentTrackPlayback();
    }
  }

  private pickRandomTrackIndex(): number {
    const len = this.musicPlaylist.length;
    if (len <= 1) return 0;
    let nextIdx = Math.floor(Math.random() * len);
    if (nextIdx === this.currentTrackIndex) {
      nextIdx = (nextIdx + 1 + Math.floor(Math.random() * (len - 1))) % len;
    }
    return nextIdx;
  }

  private toggleMusicShuffle() {
    this.isShuffleEnabled = !this.isShuffleEnabled;
    this.savePersonalMusicPreference();
    this.renderFloatingMusicWidget();
    if (this.isHostMusicModalOpen) {
      this.renderHostMusicModalTrackList();
    }
    this.showToast(
      this.isShuffleEnabled
        ? '🔀 Đã bật chế độ phát nhạc ngẫu nhiên (Shuffle).'
        : '🔁 Đã tắt phát ngẫu nhiên — phát theo thứ tự danh sách.',
    );
  }

  private playRandomTrackNow() {
    this.personalCustomTrack = null;
    if (this.musicPlaylist.length === 0) return;
    this.isShuffleEnabled = true;
    this.currentTrackIndex = this.pickRandomTrackIndex();
    this.loadedYtVideoId = null;
    this.savePersonalMusicPreference();
    this.startCurrentTrackPlayback();
    const active = this.getActiveMusicTrack();
    this.renderFloatingMusicWidget();
    this.showToast(`🎲 Đang phát ngẫu nhiên: "${active.title}"`);
  }

  private playPrevMusicTrack() {
    this.personalCustomTrack = null;
    if (this.musicPlaylist.length === 0) return;
    if (this.isShuffleEnabled && this.musicPlaylist.length > 1) {
      this.currentTrackIndex = this.pickRandomTrackIndex();
    } else {
      this.currentTrackIndex =
        (this.currentTrackIndex - 1 + this.musicPlaylist.length) %
        this.musicPlaylist.length;
    }
    this.loadedYtVideoId = null;
    this.savePersonalMusicPreference();
    this.startCurrentTrackPlayback();
    this.renderFloatingMusicWidget();
  }

  private playNextMusicTrack() {
    this.personalCustomTrack = null;
    if (this.musicPlaylist.length === 0) return;
    if (this.isShuffleEnabled && this.musicPlaylist.length > 1) {
      this.currentTrackIndex = this.pickRandomTrackIndex();
    } else {
      this.currentTrackIndex =
        (this.currentTrackIndex + 1) % this.musicPlaylist.length;
    }
    this.loadedYtVideoId = null;
    this.savePersonalMusicPreference();
    this.startCurrentTrackPlayback();
    this.renderFloatingMusicWidget();
  }

  private selectTrackByIndex(index: number) {
    this.personalCustomTrack = null;
    if (index < 0 || index >= this.musicPlaylist.length) return;
    this.currentTrackIndex = index;
    this.loadedYtVideoId = null;
    this.savePersonalMusicPreference();
    this.startCurrentTrackPlayback();
    this.renderFloatingMusicWidget();
    const track = this.getActiveMusicTrack();
    this.showToast(`▶ Đang phát: "${track.title}"`);
  }

  private setMusicVolume(vol: number) {
    this.musicVolume = Math.max(0, Math.min(100, Math.round(vol)));
    if (this.audioEl) {
      this.audioEl.volume = this.musicVolume / 100;
    }
    if (this.ytPlayer && this.ytPlayerReady) {
      try {
        this.ytPlayer.setVolume(this.musicVolume);
      } catch {
        // Ignore YT volume warning
      }
    }
    this.savePersonalMusicPreference();
  }

  private renderFloatingMusicWidget() {
    const container = document.getElementById('floating-music-widget');
    if (!container) return;

    const activeTrack = this.getActiveMusicTrack();
    const isHost = this.isHostAuthenticated();
    const dupInfo = this.getDuplicateMusicTracksInfo();
    const dupCount = dupInfo.duplicateTracks.length;

    container.innerHTML = `
      ${
        this.isMusicPickerOpen
          ? `
        <!-- Music Switcher & Sync Manager Popover -->
        <div class="nv-surface nv-modal-scroll w-[330px] sm:w-[380px] max-h-[70vh] overflow-y-auto rounded-2xl p-4 space-y-3.5 border border-[#76B900]/50 shadow-2xl bg-[#161F30]/95 backdrop-blur-md">
          <div class="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <div>
              <div class="text-xs font-bold text-[#90E000] flex items-center gap-1.5">
                <span>🎵 Trình phát nhạc nền Web</span>
              </div>
              <p class="text-[11px] text-slate-300 mt-0.5">
                ${
                  isHost
                    ? '👑 Bạn là Host: Kho nhạc chung cho web. Mỗi máy tự do chọn bài và nghe riêng.'
                    : '🎧 Kho nhạc chung: Mỗi máy tự do tìm kiếm, chọn bài và nghe riêng theo ý thích.'
                }
              </p>
            </div>
            <button
              id="close-music-picker-btn"
              type="button"
              class="px-2 py-1 text-[11px] text-slate-300 hover:text-white bg-white/5 rounded border border-white/10 cursor-pointer shrink-0"
            >
              Thu gọn
            </button>
          </div>

          <!-- Info Banner -->
          <div class="p-2.5 rounded-xl bg-[#76B900]/10 border border-[#76B900]/30 text-xs text-[#90E000] space-y-1">
            <div class="flex items-center justify-between">
              <span class="flex items-center gap-1.5 font-bold">
                <span class="w-2.5 h-2.5 rounded-full bg-[#76B900] animate-pulse"></span>
                <span>${isHost ? '👑 Quản lý kho nhạc chung' : '🎧 Nghe nhạc tự do'}</span>
              </span>
              <span class="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-slate-200 border border-white/15">
                ${this.musicPlaylist.length} bài sẵn có
              </span>
            </div>
            <p class="text-[11px] text-slate-300 leading-relaxed">
              ${
                isHost
                  ? 'Host thêm bài vào kho chung (vẫn giữ bài đang phát). Khách và host tự do nghe và chọn bài riêng.'
                  : 'Tìm kiếm bất kỳ bài hát YouTube nào bằng tên để phát ngay trên máy bạn, hoặc chọn từ kho chung.'
              }
            </p>
          </div>

          <!-- YouTube Fast Search & Play -->
          <div class="p-3 rounded-xl bg-[#0B0F19] border border-[#76B900]/40 space-y-2">
            <div class="flex items-center justify-between">
              <label for="yt-song-search-input" class="text-xs font-bold text-white flex items-center gap-1.5">
                <span class="text-rose-400">▶</span>
                <span>Tìm kiếm & Phát bài hát trên YouTube</span>
              </label>
              <span class="text-[10px] text-slate-400">Phát trực tiếp</span>
            </div>
            <div class="flex items-center gap-1.5">
              <input
                id="yt-song-search-input"
                type="text"
                value="${this.escapeHtml(this.youtubeSearchQuery)}"
                placeholder="Nhập tên bài hát (VD: See you again, Nơi này có anh, Lofi chill...)"
                class="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-[#161F30] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
              />
              <button
                id="yt-song-search-btn"
                type="button"
                class="px-3 py-1.5 rounded-lg bg-[#76B900] hover:bg-[#86d100] text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors flex items-center gap-1 shrink-0"
                ${this.isSearchingYoutube ? 'disabled' : ''}
              >
                ${this.isSearchingYoutube ? '<span class="animate-spin text-xs">⏳</span>' : '🔍 Tìm'}
              </button>
            </div>

            ${
              this.isSearchingYoutube
                ? `
              <div class="p-2.5 text-center text-xs text-sky-300 bg-white/5 rounded-lg border border-white/10 animate-pulse flex items-center justify-center gap-2">
                <span class="animate-spin text-xs">⏳</span>
                <span>Đang tìm kiếm bài hát trên YouTube...</span>
              </div>
            `
                : ''
            }

            ${
              this.youtubeSearchError
                ? `
              <div class="p-2 rounded-lg bg-rose-950/70 border border-rose-500/30 text-[11px] text-rose-300">
                ${this.escapeHtml(this.youtubeSearchError)}
              </div>
            `
                : ''
            }

            ${
              this.youtubeSearchResults.length > 0
                ? `
              <div class="space-y-1.5 max-h-48 overflow-y-auto nv-modal-scroll pr-1 mt-1.5">
                <div class="text-[10px] text-slate-400 font-semibold px-0.5">
                  Kết quả YouTube (${this.youtubeSearchResults.length} bài) — Bấm để phát ngay:
                </div>
                ${this.youtubeSearchResults
                  .map(
                    (res) => `
                  <div class="p-2 rounded-lg bg-[#161F30] hover:bg-[#1a253a] border border-white/10 flex items-center gap-2 transition-colors">
                    <img
                      src="${this.escapeHtml(res.thumbnail)}"
                      alt="${this.escapeHtml(res.title)}"
                      class="w-12 h-8 rounded object-cover bg-black/40 shrink-0"
                      loading="lazy"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="text-xs font-semibold text-white truncate" title="${this.escapeHtml(res.title)}">
                        ${this.escapeHtml(res.title)}
                      </div>
                      <div class="text-[10px] text-slate-400 truncate flex items-center gap-1.5">
                        <span>${this.escapeHtml(res.channel)}</span>
                        ${res.duration ? `<span>· ⏱ ${this.escapeHtml(res.duration)}</span>` : ''}
                      </div>
                    </div>
                    <div class="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        data-yt-play-vid="${this.escapeHtml(res.videoId)}"
                        title="Phát bài này ngay lập tức trên máy bạn"
                        class="px-2 py-1 rounded bg-[#76B900] hover:bg-[#86d100] text-slate-950 text-[11px] font-bold cursor-pointer transition-colors"
                      >
                        ▶ Phát
                      </button>
                      ${
                        isHost
                          ? `
                        <button
                          type="button"
                          data-yt-add-shared-vid="${this.escapeHtml(res.videoId)}"
                          title="Thêm vào kho nhạc chung của web (vẫn giữ bài đang phát)"
                          class="px-1.5 py-1 rounded bg-white/10 hover:bg-white/20 text-slate-200 hover:text-white border border-white/15 text-[10px] font-semibold cursor-pointer transition-colors"
                        >
                          + Kho
                        </button>
                      `
                          : ''
                      }
                    </div>
                  </div>
                `,
                  )
                  .join('')}
              </div>
            `
                : ''
            }
          </div>

          <!-- Volume Control -->
          <div class="flex items-center gap-2.5 bg-[#0B0F19] px-3 py-2 rounded-xl border border-white/10">
            <span class="text-xs text-slate-300 whitespace-nowrap">🔊 Âm lượng:</span>
            <input
              id="floating-music-volume"
              type="range"
              min="0"
              max="100"
              value="${this.musicVolume}"
              class="nv-slider flex-1"
            />
            <span id="floating-music-volume-label" class="text-xs font-mono-tabular text-[#90E000] w-9 text-right">${this.musicVolume}%</span>
          </div>

          <!-- Shuffle Mode & Instant Random Song Controls -->
          <div class="grid grid-cols-2 gap-2">
            <button
              id="popover-shuffle-toggle-btn"
              type="button"
              class="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                this.isShuffleEnabled
                  ? 'bg-[#76B900]/25 border-[#76B900] text-[#90E000]'
                  : 'bg-[#0B0F19] border-white/10 text-slate-300 hover:border-white/25 hover:text-white'
              }"
            >
              <span>🔀 Phát ngẫu nhiên:</span>
              <span class="font-bold">${this.isShuffleEnabled ? 'BẬT' : 'TẮT'}</span>
            </button>
            <button
              id="popover-play-random-now-btn"
              type="button"
              class="px-3 py-2 rounded-xl bg-purple-500/20 hover:bg-purple-500/35 border border-purple-400/40 text-purple-200 hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <span>🎲 Chọn ngẫu nhiên</span>
            </button>
          </div>

          <!-- Track List -->
          <div>
            <div class="flex items-center justify-between gap-2 text-[11px] text-slate-400 font-semibold mb-1.5 px-1">
              <span>Danh sách bài hát kho chung (${this.musicPlaylist.length})</span>
              <button
                id="popover-remove-duplicate-music-btn"
                type="button"
                title="Tự động lọc và xóa toàn bộ bài hát bị trùng lặp"
                class="px-2 py-0.5 rounded-lg border text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
                  dupCount > 0
                    ? 'bg-amber-500/20 hover:bg-amber-500 border-amber-400/60 text-amber-200 hover:text-slate-950'
                    : 'bg-white/5 hover:bg-white/15 border-white/15 text-slate-300 hover:text-white'
                }"
              >
                <span>🧹 Xóa bài trùng${dupCount > 0 ? ` (${dupCount})` : ''}</span>
              </button>
            </div>
            <div class="space-y-1.5 max-h-44 overflow-y-auto nv-modal-scroll pr-1">
              ${this.musicPlaylist
                .map((track, idx) => {
                  const isSelected =
                    !this.personalCustomTrack && idx === this.currentTrackIndex;
                  const isDuplicate = dupInfo.duplicateIndices.has(idx);
                  return `
                  <div class="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-pick-track-idx="${idx}"
                      class="min-w-0 flex-1 text-left px-3 py-2 rounded-xl border transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                        isSelected
                          ? 'bg-[#76B900]/20 border-[#76B900] text-white'
                          : isDuplicate
                            ? 'bg-amber-950/30 border-amber-500/40 text-slate-200 hover:border-amber-400'
                            : 'bg-[#0B0F19]/90 border-white/10 text-slate-300 hover:border-white/25 hover:text-white'
                      }"
                    >
                      <div class="min-w-0 flex-1">
                        <div class="text-xs font-semibold truncate flex items-center gap-1.5 ${isSelected ? 'text-[#90E000]' : 'text-white'}">
                          <span class="truncate">${isSelected && this.isMusicPlaying ? '▶ ' : ''}${this.escapeHtml(track.title)}</span>
                          ${
                            isDuplicate
                              ? `<span class="text-[9px] px-1.5 py-0.2 rounded bg-amber-500/25 text-amber-300 border border-amber-400/40 shrink-0">Trùng</span>`
                              : ''
                          }
                        </div>
                        <div class="text-[10px] text-slate-400 truncate">
                          ${this.escapeHtml(track.artist)} · ${track.sourceType === 'youtube' ? 'YouTube' : 'Web Audio'}
                        </div>
                      </div>
                      <span class="text-[10px] px-2 py-0.5 rounded font-semibold shrink-0 ${
                        isSelected
                          ? 'bg-[#76B900] text-slate-950'
                          : 'bg-white/5 text-slate-300'
                      }">
                        ${
                          isSelected
                            ? this.isMusicPlaying
                              ? 'Đang phát'
                              : 'Đã chọn'
                            : '▶ Phát'
                        }
                      </span>
                    </button>
                    ${
                      (isHost || isDuplicate) && this.musicPlaylist.length > 1
                        ? `
                      <button
                        type="button"
                        data-popover-delete-track-idx="${idx}"
                        title="Xóa bài hát này khỏi danh sách"
                        class="px-2 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 text-xs font-bold cursor-pointer transition-colors shrink-0"
                      >
                        ✕
                      </button>
                    `
                        : ''
                    }
                  </div>
                `;
                })
                .join('')}
            </div>
          </div>

          <!-- Personal Custom Link (For individual viewer preference without modifying global playlist) -->
          <div class="pt-2 border-t border-white/10 space-y-1.5">
            <label for="personal-music-url-input" class="block text-[11px] font-semibold text-sky-300">
              🎧 Hoặc dán link YouTube / MP3 để nghe riêng:
            </label>
            <div class="flex items-center gap-1.5">
              <input
                id="personal-music-url-input"
                type="text"
                value="${this.personalCustomTrack ? this.escapeHtml(this.personalCustomTrack.url) : ''}"
                placeholder="Dán link YouTube hoặc .mp3..."
                class="w-full px-2.5 py-1.5 text-xs bg-[#0B0F19] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
              />
              <button
                id="apply-personal-music-btn"
                type="button"
                class="px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors shrink-0"
              >
                Phát riêng
              </button>
            </div>
          </div>

          ${
            isHost
              ? `
            <div class="pt-2 border-t border-white/10">
              <button
                id="popover-open-host-music-btn"
                type="button"
                class="w-full py-2 px-3 rounded-xl bg-[#76B900] hover:bg-[#86d100] text-slate-950 font-bold text-xs cursor-pointer transition-colors flex items-center justify-center gap-1.5"
              >
                <span>🎵 Quản lý kho nhạc chung (Host)</span>
              </button>
            </div>
          `
              : ''
          }
        </div>
      `
          : ''
      }

      <!-- Floating Mini Music Bar in Corner: Circular Music Icon + Song Title + Prev / Play-Pause / Next -->
      <div class="flex items-center gap-2.5 p-2 pr-3 rounded-full bg-[#161F30]/95 border border-[#76B900]/55 shadow-2xl backdrop-blur-md">
        <!-- Circular Music Disc Icon -->
        <button
          id="music-disc-btn"
          type="button"
          title="Nhấn để mở danh sách đổi bài hát"
          class="relative w-10 h-10 rounded-full bg-gradient-to-br from-[#76B900] via-emerald-500 to-teal-700 text-slate-950 flex items-center justify-center shadow-md cursor-pointer shrink-0 border-2 border-white/25"
        >
          <span class="text-base leading-none select-none ${this.isMusicPlaying ? 'animate-spin' : ''}">🎵</span>
          <span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${
            this.isMusicPlaying ? 'bg-[#90E000] animate-ping' : 'bg-slate-400'
          }"></span>
          <span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${
            this.isMusicPlaying ? 'bg-[#90E000]' : 'bg-slate-400'
          }"></span>
        </button>

        <!-- Currently Playing Song Title (Clickable to switch song) -->
        <button
          id="music-title-toggle-btn"
          type="button"
          title="Đang phát: ${this.escapeHtml(activeTrack.title)} — Nhấn để đổi bài hát"
          class="text-left min-w-0 max-w-[145px] sm:max-w-[215px] cursor-pointer group"
        >
          <div class="flex items-center gap-1.5">
            ${
              isHost
                ? `
              <span class="text-[9px] font-bold text-[#90E000] uppercase tracking-wider flex items-center gap-1">
                <span class="w-1.5 h-1.5 rounded-full bg-[#76B900] animate-pulse"></span> Host
              </span>
            `
                : this.personalCustomTrack
                  ? `
              <span class="text-[9px] font-semibold text-amber-300 flex items-center gap-1">
                <span>🎧</span> Đang nghe
              </span>
            `
                  : `
              <span class="text-[9px] font-semibold text-emerald-300 flex items-center gap-1">
                <span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span> Kho nhạc
              </span>
            `
            }
            <span class="text-[9px] text-sky-300 group-hover:underline">· Tìm / Đổi bài ▴</span>
          </div>
          <div class="text-xs font-bold text-white truncate group-hover:text-[#90E000] transition-colors">
            ${this.escapeHtml(activeTrack.title)}
          </div>
        </button>

        <!-- Transport Controls: Prev, Play/Pause, Next, Shuffle -->
        <div class="flex items-center gap-1 pl-1 border-l border-white/15 shrink-0">
          <button
            id="music-prev-btn"
            type="button"
            title="Bài hát trước"
            class="w-7 h-7 rounded-full bg-white/5 hover:bg-white/15 text-slate-200 hover:text-white flex items-center justify-center text-xs cursor-pointer transition-colors"
          >
            ⏮
          </button>
          <button
            id="music-play-pause-btn"
            type="button"
            title="${this.isMusicPlaying ? 'Tạm dừng nhạc' : 'Mở nhạc nền'}"
            class="w-8 h-8 rounded-full ${
              this.isMusicPlaying
                ? 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                : 'bg-[#76B900] text-slate-950 hover:bg-[#86d100]'
            } flex items-center justify-center text-xs font-bold cursor-pointer transition-colors shadow"
          >
            ${this.isMusicPlaying ? '⏸' : '▶'}
          </button>
          <button
            id="music-next-btn"
            type="button"
            title="Bài hát tiếp theo"
            class="w-7 h-7 rounded-full bg-white/5 hover:bg-white/15 text-slate-200 hover:text-white flex items-center justify-center text-xs cursor-pointer transition-colors"
          >
            ⏭
          </button>
          <button
            id="music-shuffle-btn"
            type="button"
            title="${
              this.isShuffleEnabled
                ? 'Đang bật Phát ngẫu nhiên (Nhấn để tắt)'
                : 'Bật chế độ Phát ngẫu nhiên (Shuffle)'
            }"
            class="w-7 h-7 rounded-full ${
              this.isShuffleEnabled
                ? 'bg-[#76B900]/30 text-[#90E000] border border-[#76B900]/70 shadow-sm'
                : 'bg-white/5 hover:bg-white/15 text-slate-300 hover:text-white'
            } flex items-center justify-center text-xs cursor-pointer transition-colors"
          >
            🔀
          </button>
        </div>

        ${
          isHost
            ? `
          <button
            id="corner-host-add-music-btn"
            type="button"
            title="Thêm nhạc nền mới (Quyền Host)"
            class="px-2.5 py-1.5 rounded-full bg-[#76B900]/20 hover:bg-[#76B900] text-[#90E000] hover:text-slate-950 border border-[#76B900]/60 text-[11px] font-bold whitespace-nowrap cursor-pointer transition-colors shrink-0"
          >
            + Thêm nhạc
          </button>
        `
            : ''
        }
      </div>
    `;

    // Bind events for the floating corner widget
    document
      .getElementById('music-disc-btn')
      ?.addEventListener('click', () => {
        this.isMusicPickerOpen = !this.isMusicPickerOpen;
        this.renderFloatingMusicWidget();
      });

    document
      .getElementById('music-title-toggle-btn')
      ?.addEventListener('click', () => {
        this.isMusicPickerOpen = !this.isMusicPickerOpen;
        this.renderFloatingMusicWidget();
      });

    document
      .getElementById('close-music-picker-btn')
      ?.addEventListener('click', () => {
        this.isMusicPickerOpen = false;
        this.renderFloatingMusicWidget();
      });

    // YouTube Search in floating widget
    const ytSearchInput = document.getElementById(
      'yt-song-search-input',
    ) as HTMLInputElement | null;
    const ytSearchBtn = document.getElementById('yt-song-search-btn');

    const triggerYtSearch = () => {
      const q = ytSearchInput?.value.trim() || '';
      if (q) {
        void this.searchYouTubeTracks(q);
      } else {
        this.showToast('Vui lòng nhập tên bài hát cần tìm kiếm trên YouTube.');
      }
    };

    ytSearchBtn?.addEventListener('click', triggerYtSearch);
    ytSearchInput?.addEventListener('input', () => {
      this.youtubeSearchQuery = ytSearchInput.value;
    });
    ytSearchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        triggerYtSearch();
      }
    });

    container
      .querySelectorAll<HTMLButtonElement>('button[data-yt-play-vid]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const vid = btn.dataset.ytPlayVid;
          const target = this.youtubeSearchResults.find((r) => r.videoId === vid);
          if (target) {
            this.playSearchResultImmediately(target);
          }
        });
      });

    container
      .querySelectorAll<HTMLButtonElement>('button[data-yt-add-shared-vid]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const vid = btn.dataset.ytAddSharedVid;
          const target = this.youtubeSearchResults.find((r) => r.videoId === vid);
          if (target) {
            void this.addSearchResultToSharedPlaylist(target);
          }
        });
      });

    document
      .getElementById('music-prev-btn')
      ?.addEventListener('click', () => this.playPrevMusicTrack());

    document
      .getElementById('music-play-pause-btn')
      ?.addEventListener('click', () => this.toggleMusicPlayPause());

    document
      .getElementById('music-next-btn')
      ?.addEventListener('click', () => this.playNextMusicTrack());

    document
      .getElementById('music-shuffle-btn')
      ?.addEventListener('click', () => this.toggleMusicShuffle());

    document
      .getElementById('popover-shuffle-toggle-btn')
      ?.addEventListener('click', () => this.toggleMusicShuffle());

    document
      .getElementById('popover-play-random-now-btn')
      ?.addEventListener('click', () => this.playRandomTrackNow());

    document
      .getElementById('corner-host-add-music-btn')
      ?.addEventListener('click', () => this.openHostMusicManagerModal());

    document
      .getElementById('popover-open-host-music-btn')
      ?.addEventListener('click', () => {
        this.isMusicPickerOpen = false;
        this.renderFloatingMusicWidget();
        this.openHostMusicManagerModal();
      });

    const volSlider = document.getElementById(
      'floating-music-volume',
    ) as HTMLInputElement | null;
    const volLabel = document.getElementById('floating-music-volume-label');
    volSlider?.addEventListener('input', () => {
      const val = Number(volSlider.value);
      if (volLabel) volLabel.textContent = `${val}%`;
      this.setMusicVolume(val);
    });

    document
      .getElementById('popover-remove-duplicate-music-btn')
      ?.addEventListener('click', () => {
        void this.handleRemoveDuplicateMusicTracks();
      });

    container
      .querySelectorAll<HTMLButtonElement>('button[data-pick-track-idx]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.pickTrackIdx);
          this.selectTrackByIndex(idx);
        });
      });

    container
      .querySelectorAll<HTMLButtonElement>('button[data-popover-delete-track-idx]')
      .forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = Number(btn.dataset.popoverDeleteTrackIdx);
          void this.handleDeleteMusicTrackByIndex(idx);
        });
      });

    const personalUrlInput = document.getElementById(
      'personal-music-url-input',
    ) as HTMLInputElement | null;
    const applyPersonalBtn = document.getElementById(
      'apply-personal-music-btn',
    );
    applyPersonalBtn?.addEventListener('click', async () => {
      const rawUrl = personalUrlInput?.value.trim() || '';
      if (!rawUrl) {
        this.showToast('Vui lòng dán link YouTube hoặc link file nhạc .mp3.');
        return;
      }
      const ytId = this.extractYouTubeId(rawUrl);
      if (ytId) {
        let title = `Nhạc YouTube cá nhân (${ytId})`;
        let artist = 'Tùy chọn riêng';
        const meta = await this.fetchYouTubeMetadata(ytId);
        if (meta) {
          title = meta.title;
          artist = meta.author;
        }
        this.personalCustomTrack = {
          id: Date.now(),
          title,
          artist,
          sourceType: 'youtube',
          url: `https://www.youtube.com/watch?v=${ytId}`,
          youtubeId: ytId,
        };
      } else {
        this.personalCustomTrack = {
          id: Date.now(),
          title: 'Bản nhạc cá nhân tự chọn',
          artist: 'Trình phát cá nhân',
          sourceType: 'audio',
          url: rawUrl,
          youtubeId: null,
        };
      }
      this.isPersonalMode = true;
      this.loadedYtVideoId = null;
      this.savePersonalMusicPreference();
      this.startCurrentTrackPlayback();
      this.renderFloatingMusicWidget();
      this.showToast(`🎧 Đang phát bài hát riêng: "${this.personalCustomTrack.title}" (Chỉ máy này nghe, không đồng bộ sang máy khác)`);
    });
  }

  private openHostMusicManagerModal() {
    if (!this.isHostAuthenticated()) {
      this.showToast(
        'Vui lòng đăng nhập tài khoản Host để thêm nhạc nền chung cho toàn bộ trang web.',
      );
      this.openHostLoginModal();
      return;
    }

    this.isHostMusicModalOpen = true;
    const modal = document.getElementById('music-manager-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    modal.innerHTML = `
      <div class="nv-surface nv-modal-scroll w-full max-w-2xl max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7 space-y-5 my-auto border border-white/15 shadow-2xl">
        <div class="sticky top-0 z-20 bg-[#161F30]/95 backdrop-blur-sm flex items-start justify-between gap-4 border-b border-white/10 pb-3 -mt-1 pt-1">
          <div class="space-y-1">
            <div class="text-xs font-semibold text-[#90E000] uppercase tracking-wide">
              Quyền Quản Trị Viên (Host) · Quản lý Nhạc Nền Web
            </div>
            <h2 class="text-lg sm:text-xl font-bold text-white">
              🎵 Thêm & Quản lý Danh sách Nhạc nền (Hỗ trợ Link YouTube & MP3)
            </h2>
            <p class="text-xs text-slate-300">
              Dán bất kỳ link <strong class="text-white">YouTube</strong> (<code class="text-[#90E000]">youtube.com/watch?v=...</code> hoặc <code class="text-[#90E000]">youtu.be/...</code>) hoặc link file <strong class="text-white">.mp3</strong> để phát trên nền web. Khán giả ở ngoài chỉ thấy tên bài hát ở góc và có thể tự đổi bài theo sở thích.
            </p>
          </div>
          <button
            id="close-host-music-modal-btn"
            type="button"
            class="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer shrink-0"
          >
            Đóng (Esc)
          </button>
        </div>

        <!-- Fast YouTube Search directly for Host -->
        <div class="p-4 rounded-xl bg-[#0B0F19] border border-[#76B900]/40 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-[#90E000] flex items-center gap-1.5">
              <span>🔍 Tìm kiếm bài hát trên YouTube & Thêm 1-chạm vào kho</span>
            </span>
            <span class="text-[11px] text-slate-400">Không cần copy link thủ công</span>
          </div>
          <div class="flex gap-2">
            <input
              id="host-modal-yt-search-input"
              type="text"
              placeholder="Nhập tên bài hát cần tìm trên YouTube (VD: See you again, Nơi này có anh, Lofi chill...)"
              class="flex-1 px-3 py-2 text-xs sm:text-sm bg-[#161F30] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
            />
            <button
              id="host-modal-yt-search-btn"
              type="button"
              class="px-4 py-2 rounded-lg bg-[#76B900] hover:bg-[#86d100] text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors shrink-0"
            >
              🔍 Tìm bài hát
            </button>
          </div>
          <div id="host-modal-yt-search-results" class="space-y-1.5 max-h-48 overflow-y-auto nv-modal-scroll"></div>
        </div>

        <!-- Form to Add New Track by YouTube Link or Audio URL -->
        <form id="host-add-music-form" class="p-4 rounded-xl bg-[#0B0F19] border border-white/15 space-y-3.5" novalidate>
          <div id="host-music-form-error" class="hidden p-3 rounded-lg bg-rose-950/80 border border-rose-500/40 text-xs text-rose-200"></div>

          <div class="space-y-1.5">
            <label for="host-music-url-input" class="block text-xs font-semibold text-slate-200">
              Đường dẫn bài hát (Link YouTube hoặc Link file .mp3 / .ogg) <span class="text-[#76B900]">*</span>
            </label>
            <div class="flex flex-col sm:flex-row gap-2">
              <input
                id="host-music-url-input"
                name="url"
                type="url"
                required
                placeholder="VD: https://www.youtube.com/watch?v=jfKfPfyJRdk hoặc link .mp3"
                class="flex-1 px-3.5 py-2.5 text-xs sm:text-sm bg-[#161F30] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900] font-mono-tabular"
              />
              <button
                id="host-fetch-yt-info-btn"
                type="button"
                class="px-3.5 py-2.5 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors shrink-0"
              >
                🔍 Tự điền tên từ YouTube
              </button>
            </div>
            <p id="host-yt-detect-status" class="text-[11px] text-slate-400">
              Mẹo: Khi bạn dán link YouTube, hệ thống sẽ tự động lấy tên bài hát và tên kênh cho bạn!
            </p>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div class="space-y-1.5">
              <label for="host-music-title-input" class="block text-xs font-semibold text-slate-200">
                Tên bài hát hiển thị ở góc màn hình <span class="text-[#76B900]">*</span>
              </label>
              <input
                id="host-music-title-input"
                name="title"
                type="text"
                required
                placeholder="VD: Lofi Hip Hop Study Beats"
                class="w-full px-3.5 py-2 text-xs sm:text-sm bg-[#161F30] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
              />
            </div>

            <div class="space-y-1.5">
              <label for="host-music-artist-input" class="block text-xs font-semibold text-slate-200">
                Nghệ sĩ / Kênh phát
              </label>
              <input
                id="host-music-artist-input"
                name="artist"
                type="text"
                placeholder="VD: Lofi Girl (YouTube)"
                class="w-full px-3.5 py-2 text-xs sm:text-sm bg-[#161F30] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
              />
            </div>
          </div>

          <div class="flex items-center justify-end gap-2.5 pt-1">
            <button
              id="host-submit-music-btn"
              type="submit"
              class="px-5 py-2.5 text-xs font-bold text-slate-950 bg-[#76B900] hover:bg-[#86d100] rounded-lg transition-colors cursor-pointer"
            >
              + Thêm vào kho nhạc chung (Giữ bài đang phát)
            </button>
          </div>
        </form>

        <!-- Current Shared Playlist -->
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span id="host-music-count-label" class="text-xs font-bold text-slate-200 uppercase tracking-wide">
                Danh sách bài hát đang có trên Web (${this.musicPlaylist.length} bài)
              </span>
              <span class="block text-[11px] text-slate-400">
                Đồng bộ thời gian thực qua Cloud Firestore
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button
                id="host-modal-remove-duplicates-btn"
                type="button"
                class="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500 border border-amber-400/50 text-amber-200 hover:text-slate-950 text-xs font-bold cursor-pointer transition-colors"
              >
                🧹 Xóa bài trùng${
                  this.getDuplicateMusicTracksInfo().duplicateTracks.length > 0
                    ? ` (${this.getDuplicateMusicTracksInfo().duplicateTracks.length})`
                    : ''
                }
              </button>
              <button
                id="host-modal-shuffle-btn"
                type="button"
                class="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
                  this.isShuffleEnabled
                    ? 'bg-[#76B900]/25 border-[#76B900] text-[#90E000]'
                    : 'bg-white/5 border-white/15 text-slate-300 hover:text-white'
                }"
              >
                🔀 Phát ngẫu nhiên: ${this.isShuffleEnabled ? 'BẬT' : 'TẮT'}
              </button>
              <button
                id="host-modal-random-now-btn"
                type="button"
                class="px-3 py-1.5 rounded-lg bg-purple-500/20 hover:bg-purple-500/35 border border-purple-400/40 text-purple-200 hover:text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                🎲 Phát bài ngẫu nhiên
              </button>
            </div>
          </div>
          <div id="host-music-track-list" class="space-y-2"></div>
        </div>
      </div>
    `;

    this.renderHostMusicModalTrackList();

    document
      .getElementById('close-host-music-modal-btn')
      ?.addEventListener('click', () => this.closeHostMusicManagerModal());

    document
      .getElementById('host-modal-remove-duplicates-btn')
      ?.addEventListener('click', () => {
        void this.handleRemoveDuplicateMusicTracks();
      });

    document
      .getElementById('host-modal-shuffle-btn')
      ?.addEventListener('click', () => {
        this.toggleMusicShuffle();
        const btn = document.getElementById('host-modal-shuffle-btn');
        if (btn) {
          btn.textContent = `🔀 Phát ngẫu nhiên: ${this.isShuffleEnabled ? 'BẬT' : 'TẮT'}`;
          btn.className = `px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
            this.isShuffleEnabled
              ? 'bg-[#76B900]/25 border-[#76B900] text-[#90E000]'
              : 'bg-white/5 border-white/15 text-slate-300 hover:text-white'
          }`;
        }
      });

    document
      .getElementById('host-modal-random-now-btn')
      ?.addEventListener('click', () => {
        this.playRandomTrackNow();
        const btn = document.getElementById('host-modal-shuffle-btn');
        if (btn) {
          btn.textContent = `🔀 Phát ngẫu nhiên: ${this.isShuffleEnabled ? 'BẬT' : 'TẮT'}`;
          btn.className = `px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
            this.isShuffleEnabled
              ? 'bg-[#76B900]/25 border-[#76B900] text-[#90E000]'
              : 'bg-white/5 border-white/15 text-slate-300 hover:text-white'
          }`;
        }
      });

    modal.onclick = (e) => {
      if (e.target === modal) this.closeHostMusicManagerModal();
    };

    const urlInput = document.getElementById(
      'host-music-url-input',
    ) as HTMLInputElement | null;
    const titleInput = document.getElementById(
      'host-music-title-input',
    ) as HTMLInputElement | null;
    const artistInput = document.getElementById(
      'host-music-artist-input',
    ) as HTMLInputElement | null;
    const statusEl = document.getElementById('host-yt-detect-status');
    const fetchInfoBtn = document.getElementById('host-fetch-yt-info-btn');

    const autoFillFromYouTube = async () => {
      const rawUrl = urlInput?.value.trim() || '';
      const ytId = this.extractYouTubeId(rawUrl);
      if (!ytId) {
        if (statusEl) {
          statusEl.textContent =
            'Đường dẫn hiện tại là link âm thanh trực tiếp (.mp3/.ogg) hoặc chưa phải link YouTube.';
          statusEl.className = 'text-[11px] text-amber-300';
        }
        return;
      }
      if (statusEl) {
        statusEl.textContent = `Đang lấy tên bài hát từ YouTube (ID: ${ytId})...`;
        statusEl.className = 'text-[11px] text-sky-300';
      }
      const meta = await this.fetchYouTubeMetadata(ytId);
      if (meta) {
        if (titleInput && !titleInput.value.trim()) {
          titleInput.value = meta.title;
        } else if (titleInput) {
          titleInput.value = meta.title;
        }
        if (artistInput) {
          artistInput.value = `${meta.author} (YouTube)`;
        }
        if (statusEl) {
          statusEl.textContent = `✓ Đã nhận diện video YouTube: "${meta.title}"`;
          statusEl.className = 'text-[11px] text-[#90E000] font-semibold';
        }
      } else {
        if (titleInput && !titleInput.value.trim()) {
          titleInput.value = `Nhạc nền YouTube (${ytId})`;
        }
        if (statusEl) {
          statusEl.textContent = `✓ Đã nhận diện YouTube ID: ${ytId}. Bạn có thể đặt tên bài hát bên dưới.`;
          statusEl.className = 'text-[11px] text-[#90E000]';
        }
      }
    };

    urlInput?.addEventListener('change', () => void autoFillFromYouTube());
    urlInput?.addEventListener('paste', () => {
      setTimeout(() => void autoFillFromYouTube(), 80);
    });
    fetchInfoBtn?.addEventListener('click', () => void autoFillFromYouTube());

    // Host modal YouTube search
    const hostModalSearchInput = document.getElementById(
      'host-modal-yt-search-input',
    ) as HTMLInputElement | null;
    const hostModalSearchBtn = document.getElementById(
      'host-modal-yt-search-btn',
    );
    const hostModalResultsBox = document.getElementById(
      'host-modal-yt-search-results',
    );

    const runHostModalYtSearch = async () => {
      const q = hostModalSearchInput?.value.trim() || '';
      if (!q) {
        this.showToast('Vui lòng nhập tên bài hát cần tìm kiếm trên YouTube.');
        return;
      }
      if (hostModalResultsBox) {
        hostModalResultsBox.innerHTML = `
          <div class="p-3 text-center text-xs text-sky-300 bg-white/5 rounded-lg border border-white/10 animate-pulse flex items-center justify-center gap-2">
            <span class="animate-spin text-sm">⏳</span>
            <span>Đang tìm kiếm bài hát trên YouTube...</span>
          </div>
        `;
      }
      try {
        const results = await this.fetchYouTubeSearchWithFallbacks(q);
        if (results.length === 0) {
          if (hostModalResultsBox) {
            hostModalResultsBox.innerHTML = `
              <div class="p-3 text-center text-xs text-slate-400 bg-white/5 rounded-lg border border-white/10">
                Không tìm thấy bài hát nào trên YouTube phù hợp với từ khóa này.
              </div>
            `;
          }
          return;
        }

        if (hostModalResultsBox) {
          hostModalResultsBox.innerHTML = results
            .map(
              (r) => `
            <div class="p-2.5 rounded-xl bg-[#161F30] border border-white/10 flex items-center gap-3">
              <img src="${this.escapeHtml(r.thumbnail)}" alt="${this.escapeHtml(r.title)}" class="w-14 h-9 object-cover rounded-lg bg-black/40 shrink-0" loading="lazy" />
              <div class="min-w-0 flex-1">
                <div class="text-xs font-semibold text-white truncate" title="${this.escapeHtml(r.title)}">
                  ${this.escapeHtml(r.title)}
                </div>
                <div class="text-[10px] text-slate-400 truncate flex items-center gap-1.5 mt-0.5">
                  <span>${this.escapeHtml(r.channel)}</span>
                  ${r.duration ? `<span>· ⏱ ${this.escapeHtml(r.duration)}</span>` : ''}
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-host-modal-play-vid="${this.escapeHtml(r.videoId)}"
                  class="px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-bold cursor-pointer transition-colors"
                >
                  ▶ Nghe thử
                </button>
                <button
                  type="button"
                  data-host-modal-add-vid="${this.escapeHtml(r.videoId)}"
                  class="px-3 py-1.5 rounded-lg bg-[#76B900] hover:bg-[#86d100] text-slate-950 text-xs font-bold cursor-pointer transition-colors"
                >
                  + Thêm vào kho chung
                </button>
              </div>
            </div>
          `,
            )
            .join('');

          hostModalResultsBox
            .querySelectorAll<HTMLButtonElement>('button[data-host-modal-play-vid]')
            .forEach((btn) => {
              btn.addEventListener('click', () => {
                const vid = btn.dataset.hostModalPlayVid;
                const target = results.find((item) => item.videoId === vid);
                if (target) {
                  this.playSearchResultImmediately(target);
                }
              });
            });

          hostModalResultsBox
            .querySelectorAll<HTMLButtonElement>('button[data-host-modal-add-vid]')
            .forEach((btn) => {
              btn.addEventListener('click', () => {
                const vid = btn.dataset.hostModalAddVid;
                const target = results.find((item) => item.videoId === vid);
                if (target) {
                  void this.addSearchResultToSharedPlaylist(target);
                  btn.textContent = '✓ Đã thêm vào kho';
                  btn.disabled = true;
                  btn.className =
                    'px-3 py-1.5 rounded-lg bg-emerald-800 text-emerald-200 text-xs font-semibold cursor-default';
                }
              });
            });
        }
      } catch (err: unknown) {
        if (hostModalResultsBox) {
          const msg = err instanceof Error ? err.message : 'Lỗi kết nối YouTube.';
          hostModalResultsBox.innerHTML = `
            <div class="p-3 text-center text-xs text-rose-300 bg-rose-950/70 rounded-lg border border-rose-500/30">
              ${this.escapeHtml(msg)}
            </div>
          `;
        }
      }
    };

    hostModalSearchBtn?.addEventListener('click', () => void runHostModalYtSearch());
    hostModalSearchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void runHostModalYtSearch();
      }
    });

    const form = document.getElementById(
      'host-add-music-form',
    ) as HTMLFormElement | null;
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleHostAddMusicSubmit(form);
    });
  }

  private getMusicTrackDedupKeys(track: MusicTrack): string[] {
    const keys: string[] = [];
    const ytId = (
      track.youtubeId ||
      this.extractYouTubeId(track.url || '') ||
      ''
    )
      .trim()
      .toLowerCase();
    if (ytId) {
      keys.push(`yt:${ytId}`);
    }
    const normUrl = (track.url || '').trim().toLowerCase().replace(/\/+$/, '');
    if (normUrl) {
      keys.push(`url:${normUrl}`);
    }
    const normTitle = (track.title || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (normTitle) {
      keys.push(`title:${normTitle}`);
    }
    return keys;
  }

  private getDuplicateMusicTracksInfo(
    tracks: MusicTrack[] = this.musicPlaylist,
  ): {
    uniqueTracks: MusicTrack[];
    duplicateTracks: MusicTrack[];
    duplicateIds: Set<number>;
    duplicateIndices: Set<number>;
  } {
    const seenIds = new Set<number>();
    const seenKeys = new Set<string>();
    const uniqueTracks: MusicTrack[] = [];
    const duplicateTracks: MusicTrack[] = [];
    const duplicateIds = new Set<number>();
    const duplicateIndices = new Set<number>();

    tracks.forEach((track, idx) => {
      const keys = this.getMusicTrackDedupKeys(track);
      const isDup =
        seenIds.has(track.id) || keys.some((k) => seenKeys.has(k));
      if (isDup) {
        duplicateTracks.push(track);
        duplicateIds.add(track.id);
        duplicateIndices.add(idx);
      } else {
        seenIds.add(track.id);
        keys.forEach((k) => seenKeys.add(k));
        uniqueTracks.push(track);
      }
    });

    return {
      uniqueTracks,
      duplicateTracks,
      duplicateIds,
      duplicateIndices,
    };
  }

  private async handleRemoveDuplicateMusicTracks() {
    const currentActiveTrack = this.getActiveMusicTrack();
    const currentActiveKeys = new Set(
      this.getMusicTrackDedupKeys(currentActiveTrack),
    );

    const localDupInfo = this.getDuplicateMusicTracksInfo(this.musicPlaylist);
    let removedCount = localDupInfo.duplicateTracks.length;
    const idsToDeleteFromCloud = new Set<number>(
      localDupInfo.duplicateTracks.map((t) => t.id),
    );

    // Also inspect Cloud Firestore music_tracks in case duplicate documents exist there
    try {
      const cloudTracks = await fetchMusicTracksFromFirestore();
      if (cloudTracks && cloudTracks.length > 0) {
        const cloudDupInfo = this.getDuplicateMusicTracksInfo(cloudTracks);
        for (const dup of cloudDupInfo.duplicateTracks) {
          idsToDeleteFromCloud.add(dup.id);
        }
        if (cloudDupInfo.duplicateTracks.length > removedCount) {
          removedCount = cloudDupInfo.duplicateTracks.length;
        }
      }
    } catch {
      // Ignore cloud check error
    }

    if (removedCount === 0 && idsToDeleteFromCloud.size === 0) {
      this.showToast(
        `✓ Kho nhạc không có bài hát nào bị trùng (${this.musicPlaylist.length} bài duy nhất).`,
      );
      return;
    }

    this.musicPlaylist =
      localDupInfo.uniqueTracks.length > 0
        ? localDupInfo.uniqueTracks
        : [...DEFAULT_MUSIC_PLAYLIST];

    // Keep the currently playing song index aligned with the deduplicated playlist
    const matchedIdx = this.musicPlaylist.findIndex(
      (t) =>
        t.id === currentActiveTrack.id ||
        this.getMusicTrackDedupKeys(t).some((k) => currentActiveKeys.has(k)),
    );
    if (matchedIdx !== -1) {
      this.currentTrackIndex = matchedIdx;
    } else if (this.currentTrackIndex >= this.musicPlaylist.length) {
      this.currentTrackIndex = Math.max(0, this.musicPlaylist.length - 1);
    }

    this.saveMusicPlaylistLocal();
    this.savePersonalMusicPreference();

    // Delete duplicate track documents from Cloud Firestore & broadcast clean playlist
    for (const dupId of idsToDeleteFromCloud) {
      void deleteMusicTrackFromFirestore(dupId);
    }
    this.broadcastPlaylistToFirestore();

    try {
      const token = await this.getActiveBearerToken();
      if (token) {
        await fetch('/api/music/deduplicate', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    } catch {
      // Ignore backend warning
    }

    this.renderFloatingMusicWidget();
    this.renderHostMusicModalTrackList();
    this.showToast(
      `✓ Đã xóa ${removedCount} bài hát bị trùng! Kho nhạc hiện còn ${this.musicPlaylist.length} bài duy nhất.`,
    );
  }

  private renderHostMusicModalTrackList() {
    const listContainer = document.getElementById('host-music-track-list');
    if (!listContainer) return;

    const dupInfo = this.getDuplicateMusicTracksInfo();
    const dupCount = dupInfo.duplicateTracks.length;

    const countLabel = document.getElementById('host-music-count-label');
    if (countLabel) {
      countLabel.textContent = `Danh sách bài hát đang có trên Web (${this.musicPlaylist.length} bài)`;
    }
    const dupBtn = document.getElementById('host-modal-remove-duplicates-btn');
    if (dupBtn) {
      dupBtn.textContent = `🧹 Xóa bài trùng${dupCount > 0 ? ` (${dupCount})` : ''}`;
    }

    if (this.musicPlaylist.length === 0) {
      listContainer.innerHTML = `
        <div class="p-4 rounded-xl bg-[#0B0F19] border border-white/10 text-xs text-slate-400 text-center">
          Chưa có bài hát nào trong danh sách.
        </div>
      `;
      return;
    }

    listContainer.innerHTML = this.musicPlaylist
      .map((track, idx) => {
        const isCurrent =
          !this.personalCustomTrack && idx === this.currentTrackIndex;
        const isDuplicate = dupInfo.duplicateIndices.has(idx);
        return `
        <div class="p-3 rounded-xl bg-[#0B0F19] border ${
          isCurrent
            ? 'border-[#76B900]'
            : isDuplicate
              ? 'border-amber-500/50 bg-amber-950/20'
              : 'border-white/10'
        } flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0 flex-1">
            <div class="w-8 h-8 rounded-full ${
              isCurrent
                ? 'bg-[#76B900] text-slate-950 font-bold'
                : isDuplicate
                  ? 'bg-amber-500/30 text-amber-200 font-bold'
                  : 'bg-slate-800 text-slate-300'
            } flex items-center justify-center text-xs shrink-0">
              ${idx + 1}
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-xs sm:text-sm font-bold text-white truncate flex items-center gap-2">
                <span class="truncate">${this.escapeHtml(track.title)}</span>
                ${
                  isDuplicate
                    ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-300 border border-amber-400/40 shrink-0">⚠️ Bài bị trùng</span>`
                    : ''
                }
              </div>
              <div class="text-[11px] text-slate-400 truncate">
                ${this.escapeHtml(track.artist)} ·
                <span class="${track.sourceType === 'youtube' ? 'text-rose-400' : 'text-sky-300'} font-semibold">
                  ${track.sourceType === 'youtube' ? `YouTube (${track.youtubeId || 'Link'})` : 'Direct Web Audio'}
                </span>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-host-play-idx="${idx}"
              class="px-3 py-1.5 rounded-lg ${
                isCurrent && this.isMusicPlaying
                  ? 'bg-amber-400 text-slate-950 font-bold'
                  : 'bg-[#76B900]/20 hover:bg-[#76B900] text-[#90E000] hover:text-slate-950 border border-[#76B900]/50 font-semibold'
              } text-xs cursor-pointer transition-colors"
            >
              ${isCurrent && this.isMusicPlaying ? '⏸ Đang phát' : '▶ Phát bài này'}
            </button>
            ${
              this.musicPlaylist.length > 1
                ? `
              <button
                type="button"
                data-host-delete-track-idx="${idx}"
                class="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 text-xs font-semibold cursor-pointer transition-colors"
              >
                Xóa
              </button>
            `
                : ''
            }
          </div>
        </div>
      `;
      })
      .join('');

    listContainer
      .querySelectorAll<HTMLButtonElement>('button[data-host-play-idx]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.hostPlayIdx);
          this.isPersonalMode = false;
          this.personalCustomTrack = null;
          if (idx === this.currentTrackIndex) {
            this.toggleMusicPlayPause();
          } else {
            this.selectTrackByIndex(idx);
          }
          this.renderHostMusicModalTrackList();
        });
      });

    listContainer
      .querySelectorAll<HTMLButtonElement>('button[data-host-delete-track-idx]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.hostDeleteTrackIdx);
          void this.handleDeleteMusicTrackByIndex(idx);
        });
      });
  }

  private async handleHostAddMusicSubmit(form: HTMLFormElement) {
    const formData = new FormData(form);
    const rawUrl = String(formData.get('url') || '').trim();
    let title = String(formData.get('title') || '').trim();
    let artist = String(formData.get('artist') || '').trim();

    const errEl = document.getElementById('host-music-form-error');
    const showErr = (msg: string) => {
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
    };

    if (!rawUrl) {
      showErr('Vui lòng nhập đường dẫn bài hát (Link YouTube hoặc .mp3).');
      return;
    }

    const ytId = this.extractYouTubeId(rawUrl);
    if (ytId && !title) {
      const meta = await this.fetchYouTubeMetadata(ytId);
      if (meta) {
        title = meta.title;
        if (!artist) artist = `${meta.author} (YouTube)`;
      } else {
        title = `Nhạc nền YouTube (${ytId})`;
      }
    }

    if (!title) {
      showErr('Vui lòng nhập tên bài hát để hiển thị ở góc màn hình.');
      return;
    }

    if (!artist) {
      artist = ytId ? 'YouTube Music' : 'Nhạc nền Hub';
    }

    const newTrack: MusicTrack = {
      id: Date.now(),
      title,
      artist,
      sourceType: ytId ? 'youtube' : 'audio',
      url: ytId ? `https://www.youtube.com/watch?v=${ytId}` : rawUrl,
      youtubeId: ytId,
      addedBy: 'Host Quản Trị Viên',
      createdAt: new Date().toISOString(),
    };

    const incomingKeys = new Set(this.getMusicTrackDedupKeys(newTrack));
    const existingDuplicate = this.musicPlaylist.find((t) =>
      this.getMusicTrackDedupKeys(t).some((k) => incomingKeys.has(k)),
    );
    if (existingDuplicate) {
      showErr(
        `Bài hát "${existingDuplicate.title}" đã tồn tại trong kho nhạc chung (đã chặn thêm bài trùng).`,
      );
      this.showToast(
        `Bài hát "${existingDuplicate.title}" đã có sẵn trong kho nhạc chung!`,
      );
      return;
    }

    try {
      const token = await this.getActiveBearerToken();
      if (token) {
        await fetch('/api/music', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(newTrack),
        });
      }
    } catch {
      // Proceed with Firestore & local save
    }

    this.musicPlaylist.push(newTrack);
    this.saveMusicPlaylistLocal();
    await saveMusicTrackToFirestore(newTrack);

    // Keep currently playing song intact without switching or restarting!
    this.broadcastPlaylistToFirestore();

    form.reset();
    if (errEl) errEl.classList.add('hidden');
    this.renderHostMusicModalTrackList();
    this.renderFloatingMusicWidget();
    this.showToast(`✓ Đã thêm bài hát "${newTrack.title}" vào kho chung (vẫn giữ bài đang phát)!`);
  }

  private async handleDeleteMusicTrackByIndex(idx: number) {
    if (idx < 0 || idx >= this.musicPlaylist.length) return;
    if (this.musicPlaylist.length <= 1) {
      this.showToast('Kho nhạc cần giữ lại ít nhất 1 bài hát.');
      return;
    }
    const target = this.musicPlaylist[idx];
    this.musicPlaylist.splice(idx, 1);

    if (idx < this.currentTrackIndex) {
      this.currentTrackIndex = Math.max(0, this.currentTrackIndex - 1);
    } else if (this.currentTrackIndex >= this.musicPlaylist.length) {
      this.currentTrackIndex = Math.max(0, this.musicPlaylist.length - 1);
    }

    this.saveMusicPlaylistLocal();
    this.savePersonalMusicPreference();

    // Only delete from Firestore if no other track in the remaining playlist shares the same ID
    if (!this.musicPlaylist.some((t) => t.id === target.id)) {
      await deleteMusicTrackFromFirestore(target.id);
      try {
        const token = await this.getActiveBearerToken();
        if (token) {
          await fetch(`/api/music/${target.id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      } catch {
        // Ignore backend warning
      }
    }
    this.broadcastPlaylistToFirestore();

    this.renderFloatingMusicWidget();
    this.renderHostMusicModalTrackList();
    this.showToast(`Đã xóa bài hát "${target.title}" khỏi danh sách.`);
  }

  private closeHostMusicManagerModal() {
    this.isHostMusicModalOpen = false;
    const modal = document.getElementById('music-manager-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  // =========================================================================
  // MULTI-LAYER CYBERSECURITY SHIELD MODAL
  // =========================================================================
  private async openSecurityShieldModal() {
    this.isSecurityModalOpen = true;
    const modal = document.getElementById('security-shield-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    let blockedAttackCount = 0;
    try {
      const res = await fetch('/api/security/status');
      if (res.ok) {
        const data = (await res.json()) as { blockedAttackCount?: number };
        blockedAttackCount = Number(data.blockedAttackCount) || 0;
      }
    } catch {
      // Offline fallback
    }

    const isHost = this.isHostAuthenticated();

    modal.innerHTML = `
      <div class="nv-surface nv-modal-scroll w-full max-w-2xl max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7 space-y-5 my-auto border border-emerald-500/40 shadow-2xl">
        <div class="sticky top-0 z-20 bg-[#161F30]/95 backdrop-blur-sm flex items-start justify-between gap-4 border-b border-white/10 pb-3 -mt-1 pt-1">
          <div class="space-y-1">
            <div class="text-xs font-semibold text-emerald-400 uppercase tracking-wide flex items-center gap-1.5">
              <span>🛡️ Hệ thống Phòng vệ An ninh Đa lớp (Active Cyber Defense)</span>
            </div>
            <h2 class="text-lg sm:text-xl font-bold text-white">
              Trạng thái Bảo mật Webapp & Chống Tấn công Hacker
            </h2>
            <p class="text-xs text-slate-300">
              Toàn bộ cơ sở dữ liệu Cloud Firestore, API máy chủ và giao diện người dùng đang được bảo vệ theo kiến trúc Zero-Trust.
            </p>
          </div>
          <button
            id="close-security-modal-btn"
            type="button"
            class="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer shrink-0"
          >
            Đóng (Esc)
          </button>
        </div>

        <!-- Live Security Telemetry Strip -->
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-emerald-500/35">
            <div class="text-[11px] text-slate-400">Trạng thái Tường lửa</div>
            <div class="mt-1 text-base font-bold text-emerald-400 flex items-center gap-1.5">
              <span class="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span>
              <span>ĐANG BẢO VỆ 6 LỚP</span>
            </div>
          </div>
          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10">
            <div class="text-[11px] text-slate-400">Tấn công / Spam đã chặn</div>
            <div class="mt-1 text-xl font-bold text-amber-400 font-mono-tabular">${blockedAttackCount} lượt</div>
          </div>
          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10">
            <div class="text-[11px] text-slate-400">Quyền Quản trị (Host)</div>
            <div class="mt-1 text-xs font-bold ${isHost ? 'text-[#90E000]' : 'text-slate-200'} truncate">
              ${isHost ? 'Đã xác thực HMAC-SHA256' : 'Đang khóa bảo vệ'}
            </div>
          </div>
        </div>

        <!-- 6 Security Layers Detail -->
        <div class="space-y-2.5">
          <div class="text-xs font-bold text-slate-200 uppercase tracking-wide">
            Các lớp phòng thủ chống Hacker đang kích hoạt:
          </div>

          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 space-y-1">
            <div class="text-xs font-bold text-emerald-300">
              1. Chống Dò Mật Khẩu & Giả Mạo Quyền Host (Timing-Safe HMAC-SHA256 & Brute-Force Lockout)
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">
              Mật khẩu và chữ ký phiên Host được kiểm tra bằng thuật toán hằng số thời gian (<code class="text-emerald-300">crypto.timingSafeEqual</code>) chống tấn công đo thời gian. Tự động khóa IP 15 phút nếu nhập sai quá 5 lần và tự động thu hồi nếu phát hiện sửa đổi <code class="text-emerald-300">localStorage</code> trong DevTools.
            </p>
          </div>

          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 space-y-1">
            <div class="text-xs font-bold text-emerald-300">
              2. Xác Thực Google OAuth2 Chính Thức (Chống Giả Mạo JWT Payload)
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">
              Mọi Bearer Token đều được xác thực chữ ký số trực tiếp qua Firebase Admin SDK hoặc máy chủ Google OAuth2 (<code class="text-emerald-300">oauth2.googleapis.com/tokeninfo</code>), loại bỏ hoàn toàn nguy cơ hacker tự tạo chuỗi JWT giả mạo email quản trị.
            </p>
          </div>

          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 space-y-1">
            <div class="text-xs font-bold text-emerald-300">
              3. Tường Lửa Chống XSS, Script Độc Hại & Ảnh SVG Chứa Mã Độc
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">
              Tự động lọc và chặn mọi đường dẫn <code class="text-rose-300">javascript:</code>, <code class="text-rose-300">vbscript:</code>, <code class="text-rose-300">data:text/html</code> và <code class="text-rose-300">data:image/svg+xml</code> (ngăn chặn hacker nhúng mã độc <code class="text-rose-300">&lt;script&gt;</code> bên trong file ảnh SVG).
            </p>
          </div>

          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 space-y-1">
            <div class="text-xs font-bold text-emerald-300">
              4. Quy Tắc Cloud Firestore Zero-Trust (Database-Level Security Rules)
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">
              Ràng buộc kiểu dữ liệu, giới hạn kích thước chuỗi, khóa bất biến trường <code class="text-emerald-300">id</code> & <code class="text-emerald-300">createdAt</code> khi cập nhật, và chặn mọi truy cập trái phép vào các bảng dữ liệu ngoài danh mục cho phép.
            </p>
          </div>

          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 space-y-1">
            <div class="text-xs font-bold text-emerald-300">
              5. Giới Hạn Tần Suất Gửi Yêu Cầu (Per-IP Rate Limiting & Anti-Spam)
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">
              Chống bot tự động spam đăng dự án ảo, spam lượt thích hoặc spam chấm sao liên tục từ cùng một địa chỉ IP, kết hợp quy tắc <strong class="text-white">1 tên chỉ được đánh giá 1 lần / dự án</strong>.
            </p>
          </div>

          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 space-y-1">
            <div class="text-xs font-bold text-emerald-300">
              6. Tiêu Đề Bảo Mật HTTP & Bộ Lọc Cấm Nội Dung Nhạy Cảm (Auto-Moderation)
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">
              Tự động quét và cấm tải lên các dự án hoặc đánh giá chứa nội dung 18+, cờ bạc, cá độ, ngôn từ tục tĩu, bạo lực hoặc từ khóa cấm của Host.
            </p>
          </div>
        </div>

        <div class="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div class="text-xs text-slate-400">
            Đã chặn tổng cộng <strong class="text-rose-400 font-mono-tabular">${this.moderationConfig.blockedCount}</strong> bài đăng / đánh giá nhạy cảm.
          </div>
          <button
            id="security-open-moderation-btn"
            type="button"
            class="px-4 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500 text-rose-200 hover:text-white border border-rose-500/50 text-xs font-bold cursor-pointer transition-colors"
          >
            🚫 Mở Bảng Lọc Bài Nhạy Cảm (Quyền Host)
          </button>
        </div>
      </div>
    `;

    document
      .getElementById('close-security-modal-btn')
      ?.addEventListener('click', () => this.closeSecurityShieldModal());

    document
      .getElementById('security-open-moderation-btn')
      ?.addEventListener('click', () => {
        this.closeSecurityShieldModal();
        this.openHostModerationModal();
      });

    modal.onclick = (e) => {
      if (e.target === modal) this.closeSecurityShieldModal();
    };
  }

  private closeSecurityShieldModal() {
    this.isSecurityModalOpen = false;
    const modal = document.getElementById('security-shield-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  // =========================================================================
  // HOST SENSITIVE CONTENT MODERATION & AUTO-BLOCKING SYSTEM
  // =========================================================================
  private async loadModerationConfig() {
    const needsInitialReset =
      localStorage.getItem('nvidia_jetbot_moderation_reset_zero_v2') !== '1';

    try {
      const raw = localStorage.getItem(MODERATION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ModerationConfig>;
        this.moderationConfig = {
          ...DEFAULT_MODERATION_CONFIG,
          ...parsed,
          customBannedWords: Array.isArray(parsed.customBannedWords)
            ? parsed.customBannedWords
            : [...DEFAULT_MODERATION_CONFIG.customBannedWords],
          blockedCount: needsInitialReset ? 0 : Math.max(0, Number(parsed.blockedCount) || 0),
          blockedLogs: needsInitialReset
            ? []
            : Array.isArray(parsed.blockedLogs)
              ? parsed.blockedLogs
              : [],
        };
      }
    } catch {
      // Ignore storage read error
    }

    const cloudCfg = await fetchModerationConfigFromFirestore();
    if (cloudCfg) {
      if (needsInitialReset) {
        localStorage.setItem('nvidia_jetbot_moderation_reset_zero_v2', '1');
        this.moderationConfig = {
          ...cloudCfg,
          blockedCount: 0,
          blockedLogs: [],
          updatedAt: new Date().toISOString(),
        };
        this.saveModerationConfigLocal();
        void saveModerationConfigToFirestore(this.moderationConfig);
      } else {
        this.moderationConfig = cloudCfg;
        this.saveModerationConfigLocal();
      }
      return;
    }

    try {
      const res = await fetch('/api/moderation');
      if (res.ok) {
        const data = (await res.json()) as { config?: ModerationConfig };
        if (data.config) {
          if (needsInitialReset) {
            localStorage.setItem('nvidia_jetbot_moderation_reset_zero_v2', '1');
            this.moderationConfig = {
              ...data.config,
              blockedCount: 0,
              blockedLogs: [],
              updatedAt: new Date().toISOString(),
            };
          } else {
            this.moderationConfig = data.config;
          }
          this.saveModerationConfigLocal();
          void saveModerationConfigToFirestore(this.moderationConfig);
          return;
        }
      }
    } catch {
      // Ignore offline warning
    }

    if (needsInitialReset) {
      localStorage.setItem('nvidia_jetbot_moderation_reset_zero_v2', '1');
      this.moderationConfig.blockedCount = 0;
      this.moderationConfig.blockedLogs = [];
      this.saveModerationConfigLocal();
    }
    void saveModerationConfigToFirestore(this.moderationConfig);
  }

  private resetModerationLogsAndCounter() {
    this.moderationConfig.blockedCount = 0;
    this.moderationConfig.blockedLogs = [];
    void this.persistModerationConfig();
    if (this.isModerationModalOpen) {
      this.renderHostModerationModalContent();
    }
    this.showToast('✓ Đã reset nhật ký và số bài nhạy cảm đã chặn về 0!');
  }

  private saveModerationConfigLocal() {
    try {
      localStorage.setItem(
        MODERATION_STORAGE_KEY,
        JSON.stringify(this.moderationConfig),
      );
    } catch {
      // Ignore storage error
    }
  }

  private async persistModerationConfig() {
    this.moderationConfig.updatedAt = new Date().toISOString();
    this.saveModerationConfigLocal();
    void saveModerationConfigToFirestore(this.moderationConfig);

    try {
      const token = await this.getActiveBearerToken();
      if (token) {
        await fetch('/api/moderation', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(this.moderationConfig),
        });
      }
    } catch {
      // Offline fallback
    }
    this.refreshAllProjectViews();
  }

  private recordBlockedContentAttempt(
    targetType: 'project' | 'review',
    summary: string,
    check: ModerationCheckResult,
  ) {
    this.moderationConfig.blockedCount =
      (Number(this.moderationConfig.blockedCount) || 0) + 1;
    this.moderationConfig.blockedLogs.unshift({
      id: Date.now(),
      targetType,
      summary,
      reason: check.reason,
      matchedTerm: check.matchedTerm,
      category: check.category,
      createdAt: new Date().toISOString(),
    });
    this.moderationConfig.blockedLogs =
      this.moderationConfig.blockedLogs.slice(0, 50);
    this.saveModerationConfigLocal();
    void saveModerationConfigToFirestore(this.moderationConfig);
  }

  private openHostModerationModal() {
    if (!this.isHostAuthenticated()) {
      this.showToast(
        'Vui lòng đăng nhập tài khoản Host để mở bảng Lọc & Kiểm duyệt bài nhạy cảm.',
      );
      this.openHostLoginModal();
      return;
    }

    this.isModerationModalOpen = true;
    const modal = document.getElementById('moderation-manager-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';

    this.renderHostModerationModalContent();
  }

  private closeHostModerationModal() {
    this.isModerationModalOpen = false;
    const modal = document.getElementById('moderation-manager-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      modal.innerHTML = '';
    }
    document.body.style.overflow = '';
  }

  private renderHostModerationModalContent() {
    const modal = document.getElementById('moderation-manager-modal');
    if (!modal) return;

    const cfg = this.moderationConfig;

    // Scan existing projects & reviews for any sensitive items
    const flaggedItems: Array<{
      project: ShowcaseProject;
      projectFlagged: ModerationCheckResult;
      flaggedReviews: Array<{
        review: ProjectReview;
        check: ModerationCheckResult;
      }>;
    }> = [];

    for (const proj of this.projects) {
      const report = inspectProjectSensitivity(proj, cfg);
      if (report.projectFlagged.blocked || report.flaggedReviews.length > 0) {
        flaggedItems.push({
          project: proj,
          projectFlagged: report.projectFlagged,
          flaggedReviews: report.flaggedReviews,
        });
      }
    }

    modal.innerHTML = `
      <div class="nv-surface nv-modal-scroll w-full max-w-3xl max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7 space-y-5 my-auto border border-rose-500/45 shadow-2xl">
        <div class="sticky top-0 z-20 bg-[#161F30]/95 backdrop-blur-sm flex items-start justify-between gap-4 border-b border-white/10 pb-3 -mt-1 pt-1">
          <div class="space-y-1">
            <div class="text-xs font-semibold text-rose-400 uppercase tracking-wide">
              Quyền Quản Trị Viên (Host) · Kiểm Duyệt & Chống Nội Dung Nhạy Cảm
            </div>
            <h2 class="text-lg sm:text-xl font-bold text-white">
              🚫 Bộ Lọc Bài Nhạy Cảm & Cấm Đăng Tải Nội Dung Vi Phạm
            </h2>
            <p class="text-xs text-slate-300">
              Tự động chặn ngay lập tức mọi hành vi tải lên dự án hoặc đánh giá có chứa nội dung 18+, cờ bạc, cá độ, ngôn từ tục tĩu, bạo lực hoặc từ khóa trong danh sách cấm của Host.
            </p>
          </div>
          <button
            id="close-moderation-modal-btn"
            type="button"
            class="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg border border-white/10 cursor-pointer shrink-0"
          >
            Đóng (Esc)
          </button>
        </div>

        <!-- Status Summary Banner -->
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="p-3.5 rounded-xl bg-[#0B0F19] border ${
            cfg.enabled ? 'border-[#76B900]/60' : 'border-rose-500/40'
          }">
            <div class="text-[11px] text-slate-400">Trạng thái Cấm bài nhạy cảm</div>
            <div class="mt-1 text-sm font-bold ${
              cfg.enabled ? 'text-[#90E000]' : 'text-rose-400'
            }">
              ${cfg.enabled ? '✓ ĐANG BẬT CHẶN TỰ ĐỘNG' : '⚠ ĐANG TẮT'}
            </div>
          </div>
          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10 flex items-center justify-between gap-2">
            <div>
              <div class="text-[11px] text-slate-400">Số bài nhạy cảm đã chặn</div>
              <div class="mt-1 text-xl font-bold text-rose-400 font-mono-tabular">
                ${cfg.blockedCount} lượt
              </div>
            </div>
            <button
              id="mod-reset-counter-btn"
              type="button"
              title="Reset số bài nhạy cảm đã chặn và nhật ký về 0"
              class="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 border border-white/10 hover:border-rose-400/50 text-[11px] font-semibold text-slate-300 hover:text-rose-200 cursor-pointer transition-colors shrink-0"
            >
              ↺ Reset (0)
            </button>
          </div>
          <div class="p-3.5 rounded-xl bg-[#0B0F19] border border-white/10">
            <div class="text-[11px] text-slate-400">Bài hiện có bị phát hiện nhạy cảm</div>
            <div class="mt-1 text-xl font-bold ${
              flaggedItems.length > 0 ? 'text-amber-400' : 'text-emerald-400'
            } font-mono-tabular">
              ${flaggedItems.length} mục
            </div>
          </div>
        </div>

        <!-- 1. Filter Rules Toggles -->
        <div class="p-4 rounded-xl bg-[#0B0F19] border border-white/15 space-y-3">
          <div class="text-xs font-bold text-white uppercase tracking-wide">
            1. Cấu hình Chế độ Cấm & Lọc Nội dung Nhạy cảm:
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#161F30] border border-white/10 cursor-pointer">
              <div>
                <div class="font-bold text-white">Cấm tải lên bài nhạy cảm (Master)</div>
                <div class="text-[11px] text-slate-400">Chặn ngay từ lúc bấm nút Đăng tải / Đánh giá</div>
              </div>
              <input id="mod-toggle-enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} class="w-4 h-4 accent-[#76B900] cursor-pointer" />
            </label>

            <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#161F30] border border-white/10 cursor-pointer">
              <div>
                <div class="font-bold text-white">Ẩn bài nhạy cảm khỏi trang công khai</div>
                <div class="text-[11px] text-slate-400">Tự động lọc ẩn nếu có bài cũ vi phạm từ khóa mới</div>
              </div>
              <input id="mod-toggle-hide-public" type="checkbox" ${cfg.hideFlaggedFromPublic ? 'checked' : ''} class="w-4 h-4 accent-[#76B900] cursor-pointer" />
            </label>

            <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#161F30] border border-white/10 cursor-pointer">
              <div>
                <div class="font-semibold text-slate-200">Chặn nội dung 18+ / Khiêu dâm (NSFW)</div>
                <div class="text-[11px] text-slate-400">Sex, 18+, porn, hentai, đồi trụy, khỏa thân...</div>
              </div>
              <input id="mod-toggle-adult" type="checkbox" ${cfg.blockAdultNsfw ? 'checked' : ''} class="w-4 h-4 accent-[#76B900] cursor-pointer" />
            </label>

            <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#161F30] border border-white/10 cursor-pointer">
              <div>
                <div class="font-semibold text-slate-200">Chặn Cờ bạc / Cá độ / Lừa đảo</div>
                <div class="text-[11px] text-slate-400">Tài xỉu, xóc đĩa, nhà cái, casino, lô đề...</div>
              </div>
              <input id="mod-toggle-gambling" type="checkbox" ${cfg.blockGamblingScam ? 'checked' : ''} class="w-4 h-4 accent-[#76B900] cursor-pointer" />
            </label>

            <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#161F30] border border-white/10 cursor-pointer">
              <div>
                <div class="font-semibold text-slate-200">Chặn Tục tĩu / Chửi thề / Bạo lực</div>
                <div class="text-[11px] text-slate-400">Ngôn từ thô tục, xúc phạm, khủng bố, chất cấm...</div>
              </div>
              <input id="mod-toggle-profanity" type="checkbox" ${cfg.blockProfanityViolence ? 'checked' : ''} class="w-4 h-4 accent-[#76B900] cursor-pointer" />
            </label>

            <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#161F30] border border-white/10 cursor-pointer">
              <div>
                <div class="font-semibold text-slate-200">Chặn Tên miền URL Nhạy cảm / Độc hại</div>
                <div class="text-[11px] text-slate-400">Ngăn dẫn link sang web đen hoặc web cá cược</div>
              </div>
              <input id="mod-toggle-urls" type="checkbox" ${cfg.blockSuspiciousUrls ? 'checked' : ''} class="w-4 h-4 accent-[#76B900] cursor-pointer" />
            </label>
          </div>
        </div>

        <!-- 2. Host Custom Banned Keywords & Domains -->
        <div class="p-4 rounded-xl bg-[#0B0F19] border border-white/15 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-white uppercase tracking-wide">
                2. Danh sách Từ khóa & Tên miền cấm tùy chỉnh của Host (${cfg.customBannedWords.length} từ)
              </div>
              <p class="text-[11px] text-slate-400">
                Thêm bất kỳ từ khóa, cụm từ hoặc tên miền nhạy cảm nào bạn muốn cấm tuyệt đối trên cổng trưng bày.
              </p>
            </div>
          </div>

          <form id="host-add-banned-word-form" class="flex flex-col sm:flex-row gap-2" novalidate>
            <input
              id="host-new-banned-word-input"
              type="text"
              placeholder="Nhập từ khóa hoặc tên miền nhạy cảm cần cấm (có thể nhập nhiều từ cách nhau bằng dấu phẩy)..."
              class="flex-1 px-3.5 py-2 text-xs sm:text-sm bg-[#161F30] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-rose-400"
            />
            <button
              type="submit"
              class="px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold whitespace-nowrap cursor-pointer transition-colors shrink-0"
            >
              + Thêm vào danh sách cấm
            </button>
          </form>

          <div class="flex flex-wrap gap-1.5 pt-1">
            ${
              cfg.customBannedWords.length > 0
                ? cfg.customBannedWords
                    .map(
                      (word, idx) => `
                  <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-950/80 border border-rose-500/40 text-xs text-rose-200">
                    <span>${this.escapeHtml(word)}</span>
                    <button
                      type="button"
                      data-remove-banned-word-idx="${idx}"
                      title="Xóa từ khóa này khỏi danh sách cấm"
                      class="text-rose-400 hover:text-white font-bold cursor-pointer"
                    >
                      ✕
                    </button>
                  </span>
                `,
                    )
                    .join('')
                : '<span class="text-xs text-slate-500">Chưa có từ khóa tùy chỉnh nào (Hệ thống vẫn đang áp dụng hơn 80 từ khóa nhạy cảm mặc định).</span>'
            }
          </div>
        </div>

        <!-- 3. Scan & Clean Existing Projects / Reviews -->
        <div class="p-4 rounded-xl bg-[#0B0F19] border border-white/15 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-white uppercase tracking-wide">
                3. Quét & Lọc Bài Nhạy Cảm Trong Các Dự Án Hiện Có
              </div>
              <p class="text-[11px] text-slate-400">
                Kiểm tra toàn bộ ${this.projects.length} dự án và các đánh giá hiện có để phát hiện và xóa ngay lập tức nội dung vi phạm.
              </p>
            </div>
            ${
              flaggedItems.length > 0
                ? `
              <button
                id="host-purge-all-flagged-btn"
                type="button"
                class="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer transition-colors"
              >
                🗑 Xóa sạch tất cả (${flaggedItems.length}) mục nhạy cảm
              </button>
            `
                : ''
            }
          </div>

          ${
            flaggedItems.length === 0
              ? `
            <div class="p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-300 flex items-center gap-2">
              <span>✓</span>
              <span>Tuyệt vời! Toàn bộ ${this.projects.length} dự án và các nhận xét hiện tại trên hệ thống đều sạch, không có nội dung nhạy cảm.</span>
            </div>
          `
              : `
            <div class="space-y-2 max-h-56 overflow-y-auto nv-modal-scroll pr-1">
              ${flaggedItems
                .map(
                  (item) => `
                <div class="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div class="space-y-1 min-w-0 flex-1">
                    <div class="text-xs font-bold text-white truncate">
                      Dự án: ${this.escapeHtml(item.project.title)} — Tác giả: ${this.escapeHtml(item.project.author)}
                    </div>
                    ${
                      item.projectFlagged.blocked
                        ? `<div class="text-[11px] text-rose-300">⚠ Vi phạm bài đăng [${this.escapeHtml(item.projectFlagged.category)}]: ${this.escapeHtml(item.projectFlagged.reason)}</div>`
                        : ''
                    }
                    ${item.flaggedReviews
                      .map(
                        (fr) =>
                          `<div class="text-[11px] text-amber-300">⚠ Đánh giá vi phạm của "${this.escapeHtml(fr.review.reviewerName)}": ${this.escapeHtml(fr.check.reason)}</div>`,
                      )
                      .join('')}
                  </div>
                  <button
                    type="button"
                    data-purge-flagged-project-id="${item.project.id}"
                    class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0"
                  >
                    🗑 Xóa vi phạm
                  </button>
                </div>
              `,
                )
                .join('')}
            </div>
          `
          }
        </div>

        <!-- 4. Live Filter Test Sandbox for Host -->
        <div class="p-4 rounded-xl bg-[#0B0F19] border border-white/15 space-y-2.5">
          <div class="text-xs font-bold text-white uppercase tracking-wide">
            4. 🧪 Kiểm tra thử Bộ lọc Nội dung Nhạy cảm:
          </div>
          <div class="flex flex-col sm:flex-row gap-2">
            <input
              id="mod-test-sample-input"
              type="text"
              placeholder="Nhập thử tiêu đề, mô tả hoặc link nhạy cảm để kiểm tra bộ lọc..."
              class="flex-1 px-3.5 py-2 text-xs bg-[#161F30] text-white placeholder-slate-500 rounded-lg border border-white/15 focus:outline-none focus:border-[#76B900]"
            />
            <button
              id="mod-run-test-btn"
              type="button"
              class="px-4 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500 text-sky-200 hover:text-slate-950 border border-sky-400/40 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
            >
              Kiểm tra ngay
            </button>
          </div>
          <div id="mod-test-result-banner" class="hidden p-2.5 rounded-lg text-xs"></div>
        </div>

        <!-- 5. Blocked Submissions Audit Log -->
        <div class="p-4 rounded-xl bg-[#0B0F19] border border-white/15 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold text-white uppercase tracking-wide">
              5. Nhật ký các bài nhạy cảm đã bị chặn (${cfg.blockedLogs.length})
            </span>
            <button
              id="mod-clear-logs-btn"
              type="button"
              class="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-rose-500/20 border border-white/10 hover:border-rose-400/40 text-[11px] font-semibold text-slate-300 hover:text-rose-200 cursor-pointer transition-colors"
            >
              ↺ Reset nhật ký & bộ đếm về 0
            </button>
          </div>
          ${
            cfg.blockedLogs.length === 0
              ? `<div class="text-xs text-slate-500">Chưa có nhật ký bài bị chặn nào gần đây.</div>`
              : `
            <div class="space-y-1.5 max-h-40 overflow-y-auto nv-modal-scroll pr-1">
              ${cfg.blockedLogs
                .slice(0, 15)
                .map(
                  (log) => `
                <div class="p-2.5 rounded-lg bg-[#161F30] border border-rose-500/25 text-xs flex flex-col gap-0.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-bold text-rose-300">[Đã chặn ${log.targetType === 'project' ? 'Dự án' : 'Đánh giá'}] ${this.escapeHtml(log.summary)}</span>
                    <span class="text-[10px] text-slate-400 font-mono-tabular">${this.escapeHtml(log.category)}</span>
                  </div>
                  <div class="text-[11px] text-slate-300">${this.escapeHtml(log.reason)}</div>
                </div>
              `,
                )
                .join('')}
            </div>
          `
          }
        </div>
      </div>
    `;

    document
      .getElementById('close-moderation-modal-btn')
      ?.addEventListener('click', () => this.closeHostModerationModal());

    modal.onclick = (e) => {
      if (e.target === modal) this.closeHostModerationModal();
    };

    const bindCheckbox = (
      id: string,
      key:
        | 'enabled'
        | 'hideFlaggedFromPublic'
        | 'blockAdultNsfw'
        | 'blockGamblingScam'
        | 'blockProfanityViolence'
        | 'blockSuspiciousUrls',
    ) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      el?.addEventListener('change', () => {
        this.moderationConfig[key] = el.checked;
        void this.persistModerationConfig();
        this.renderHostModerationModalContent();
        this.showToast('✓ Đã cập nhật cấu hình bộ lọc nội dung nhạy cảm.');
      });
    };

    bindCheckbox('mod-toggle-enabled', 'enabled');
    bindCheckbox('mod-toggle-hide-public', 'hideFlaggedFromPublic');
    bindCheckbox('mod-toggle-adult', 'blockAdultNsfw');
    bindCheckbox('mod-toggle-gambling', 'blockGamblingScam');
    bindCheckbox('mod-toggle-profanity', 'blockProfanityViolence');
    bindCheckbox('mod-toggle-urls', 'blockSuspiciousUrls');

    const addWordForm = document.getElementById(
      'host-add-banned-word-form',
    ) as HTMLFormElement | null;
    const newWordInput = document.getElementById(
      'host-new-banned-word-input',
    ) as HTMLInputElement | null;

    addWordForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = newWordInput?.value.trim() || '';
      if (!raw) return;
      const parts = raw
        .split(',')
        .map((w) => w.trim().toLowerCase())
        .filter(Boolean);
      let added = 0;
      for (const word of parts) {
        if (!this.moderationConfig.customBannedWords.includes(word)) {
          this.moderationConfig.customBannedWords.push(word);
          added += 1;
        }
      }
      if (added > 0) {
        void this.persistModerationConfig();
        this.renderHostModerationModalContent();
        this.showToast(`🚫 Đã thêm ${added} từ khóa vào danh sách cấm!`);
      }
    });

    modal
      .querySelectorAll<HTMLButtonElement>('button[data-remove-banned-word-idx]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.removeBannedWordIdx);
          if (
            idx >= 0 &&
            idx < this.moderationConfig.customBannedWords.length
          ) {
            const removed = this.moderationConfig.customBannedWords[idx];
            this.moderationConfig.customBannedWords.splice(idx, 1);
            void this.persistModerationConfig();
            this.renderHostModerationModalContent();
            this.showToast(`Đã gỡ từ khóa "${removed}" khỏi danh sách cấm.`);
          }
        });
      });

    // Purge single flagged project or its flagged reviews
    modal
      .querySelectorAll<HTMLButtonElement>(
        'button[data-purge-flagged-project-id]',
      )
      .forEach((btn) => {
        btn.addEventListener('click', async () => {
          const projId = Number(btn.dataset.purgeFlaggedProjectId);
          const item = flaggedItems.find((f) => f.project.id === projId);
          if (!item) return;
          await this.purgeFlaggedProjectItem(item);
          this.renderHostModerationModalContent();
        });
      });

    document
      .getElementById('host-purge-all-flagged-btn')
      ?.addEventListener('click', async () => {
        for (const item of flaggedItems) {
          await this.purgeFlaggedProjectItem(item);
        }
        this.renderHostModerationModalContent();
        this.showToast(
          `🗑 Đã xóa sạch toàn bộ ${flaggedItems.length} mục chứa nội dung nhạy cảm!`,
        );
      });

    // Live test sandbox
    const testInput = document.getElementById(
      'mod-test-sample-input',
    ) as HTMLInputElement | null;
    const testBtn = document.getElementById('mod-run-test-btn');
    const testBanner = document.getElementById('mod-test-result-banner');

    const runSampleTest = () => {
      const sample = testInput?.value.trim() || '';
      if (!testBanner) return;
      if (!sample) {
        testBanner.className =
          'p-2.5 rounded-lg text-xs bg-slate-800 text-slate-300';
        testBanner.textContent = 'Vui lòng nhập nội dung hoặc đường dẫn cần kiểm tra.';
        testBanner.classList.remove('hidden');
        return;
      }
      const res = checkProjectSubmissionModeration(
        {
          title: sample,
          author: sample,
          webappUrl: sample,
          description: sample,
        },
        this.moderationConfig,
      );
      testBanner.classList.remove('hidden');
      if (res.blocked) {
        testBanner.className =
          'p-2.5 rounded-lg text-xs bg-rose-950/90 border border-rose-500/50 text-rose-200 font-semibold';
        testBanner.textContent = `🚫 BỊ CHẶN TỰ ĐỘNG [${res.category}]: Phát hiện từ khóa cấm "${res.matchedTerm}". Hệ thống sẽ cấm tải lên bài này!`;
      } else {
        testBanner.className =
          'p-2.5 rounded-lg text-xs bg-emerald-950/80 border border-emerald-500/40 text-emerald-200 font-semibold';
        testBanner.textContent =
          '✓ NỘI DUNG HỢP LỆ: Không phát hiện từ khóa nhạy cảm, cho phép đăng tải.';
      }
    };

    testBtn?.addEventListener('click', runSampleTest);
    testInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runSampleTest();
      }
    });

    document
      .getElementById('mod-reset-counter-btn')
      ?.addEventListener('click', () => {
        this.resetModerationLogsAndCounter();
      });

    document
      .getElementById('mod-clear-logs-btn')
      ?.addEventListener('click', () => {
        this.resetModerationLogsAndCounter();
      });
  }

  private async purgeFlaggedProjectItem(item: {
    project: ShowcaseProject;
    projectFlagged: ModerationCheckResult;
    flaggedReviews: Array<{
      review: ProjectReview;
      check: ModerationCheckResult;
    }>;
  }) {
    if (item.projectFlagged.blocked) {
      // Delete the entire offending project
      const targetId = item.project.id;
      try {
        const token = await this.getActiveBearerToken();
        if (token) {
          await fetch(`/api/projects/${targetId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      } catch {
        // Ignore offline error
      }
      await deleteProjectFromFirestore(targetId);
      this.projects = this.projects.filter((p) => p.id !== targetId);
      this.saveLocalFallback(this.projects);
      this.refreshAllProjectViews();
      this.showToast(
        `🗑 Đã xóa dự án nhạy cảm "${item.project.title}" khỏi hệ thống.`,
      );
    } else if (item.flaggedReviews.length > 0) {
      // Remove only the offending reviews from the project
      for (const fr of item.flaggedReviews) {
        await this.handleHostDeleteReview(
          item.project,
          fr.review.id,
          fr.review.reviewerName,
        );
      }
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const root = document.getElementById('root');
  if (root) {
    new JetBotShowcaseApp(root);
  }
});

