import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  getDocFromServer,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  FeatureKey,
  ModerationConfig,
  MusicBroadcastState,
  MusicTrack,
  ShowcaseProject,
} from '../types.ts';
import { DEFAULT_MODERATION_CONFIG } from './moderation.ts';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
export const firestoreDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);

const COLLECTION_NAME = 'showcase_projects';
const MUSIC_COLLECTION_NAME = 'music_tracks';
const MUSIC_BROADCAST_COLLECTION_NAME = 'music_broadcast';
const MUSIC_BROADCAST_DOC_ID = 'current';
const MODERATION_COLLECTION_NAME = 'moderation_settings';
const MODERATION_DOC_ID = 'config';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function logFirestoreDiagnostics(
  error: unknown,
  operationType: OperationType,
  path: string | null,
) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.warn('Firestore Diagnostics:', JSON.stringify(errInfo));
}

export function sanitizeSafeHttpUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return 'https://jetbot.org';
  if (/^(javascript|vbscript|data|file):/i.test(trimmed)) {
    return 'https://jetbot.org';
  }
  if (/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) {
    return trimmed.slice(0, 1000);
  }
  return `https://${trimmed.replace(/^\/+/, '')}`.slice(0, 1000);
}

export function sanitizeSafeThumbnailSrc(rawThumb: string | null | undefined): string | null {
  if (!rawThumb) return null;
  const trimmed = String(rawThumb).trim();
  if (!trimmed) return null;
  // Block dangerous URI schemes and SVG data URLs (which can contain <script>)
  if (/^(javascript|vbscript|data:text\/html|data:image\/svg)/i.test(trimmed)) {
    return null;
  }
  if (
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(
      trimmed,
    )
  ) {
    return trimmed.slice(0, 600000);
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed.slice(0, 1000);
  }
  if (/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) {
    return trimmed.slice(0, 1000);
  }
  return null;
}

export async function testFirestoreConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

function sanitizeProjectForFirestore(project: ShowcaseProject): ShowcaseProject {
  return {
    id: Number(project.id),
    title: String(project.title || '')
      .replace(/[<>]/g, '')
      .trim()
      .slice(0, 300),
    author: String(project.author || '')
      .replace(/[<>]/g, '')
      .trim()
      .slice(0, 200),
    webappUrl: sanitizeSafeHttpUrl(project.webappUrl),
    thumbnailUrl: sanitizeSafeThumbnailSrc(project.thumbnailUrl),
    description: String(project.description || '')
      .replace(/<\s*script/gi, '')
      .trim()
      .slice(0, 3000),
    features: Array.isArray(project.features)
      ? (project.features.slice(0, 10) as FeatureKey[])
      : ['model_3d'],
    likes: Math.max(0, Math.min(1000000, Number(project.likes) || 0)),
    reviews: Array.isArray(project.reviews)
      ? project.reviews.slice(0, 500).map((r) => ({
          id: Number(r.id) || Date.now(),
          projectId: Number(project.id),
          reviewerName: String(r.reviewerName || '')
            .replace(/[<>]/g, '')
            .trim()
            .slice(0, 120),
          stars: Math.max(1, Math.min(5, Math.round(Number(r.stars) || 5))),
          comment: r.comment
            ? String(r.comment)
                .replace(/<\s*script/gi, '')
                .trim()
                .slice(0, 1000)
            : null,
          createdAt: String(r.createdAt || new Date().toISOString()).slice(0, 64),
        }))
      : [],
    createdAt: String(project.createdAt || new Date().toISOString()).slice(0, 64),
  };
}

function sanitizeMusicTrackForFirestore(track: MusicTrack): MusicTrack {
  return {
    id: Number(track.id),
    title: String(track.title || '')
      .replace(/[<>]/g, '')
      .trim()
      .slice(0, 250),
    artist: String(track.artist || 'Nhạc nền Hub')
      .replace(/[<>]/g, '')
      .trim()
      .slice(0, 200),
    sourceType: track.sourceType === 'youtube' ? 'youtube' : 'audio',
    url: sanitizeSafeHttpUrl(track.url).slice(0, 2000),
    youtubeId:
      track.youtubeId && /^[a-zA-Z0-9_-]{1,64}$/.test(String(track.youtubeId))
        ? String(track.youtubeId).slice(0, 64)
        : null,
    addedBy: track.addedBy
      ? String(track.addedBy).slice(0, 200)
      : 'Host Quản Trị Viên',
    createdAt: String(track.createdAt || new Date().toISOString()).slice(0, 64),
  };
}

export async function fetchProjectsFromFirestore(): Promise<ShowcaseProject[] | null> {
  try {
    const q = query(
      collection(firestoreDb, COLLECTION_NAME),
      orderBy('createdAt', 'desc'),
    );
    const snap = await getDocs(q);
    const list: ShowcaseProject[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() as ShowcaseProject;
      if (data && data.id && data.title) {
        list.push(sanitizeProjectForFirestore(data));
      }
    });
    return list;
  } catch (err) {
    logFirestoreDiagnostics(err, OperationType.LIST, COLLECTION_NAME);
    return null;
  }
}

export async function saveProjectToFirestore(
  project: ShowcaseProject,
): Promise<boolean> {
  const clean = sanitizeProjectForFirestore(project);
  const docId = `proj_${clean.id}`;
  try {
    await setDoc(doc(firestoreDb, COLLECTION_NAME, docId), clean);
    return true;
  } catch (err) {
    logFirestoreDiagnostics(err, OperationType.WRITE, `${COLLECTION_NAME}/${docId}`);
    return false;
  }
}

export async function deleteProjectFromFirestore(
  projectId: number,
): Promise<boolean> {
  const docId = `proj_${projectId}`;
  try {
    await deleteDoc(doc(firestoreDb, COLLECTION_NAME, docId));
    return true;
  } catch (err) {
    logFirestoreDiagnostics(err, OperationType.DELETE, `${COLLECTION_NAME}/${docId}`);
    return false;
  }
}

export function subscribeToFirestoreProjects(
  onUpdate: (projects: ShowcaseProject[]) => void,
): () => void {
  const q = query(
    collection(firestoreDb, COLLECTION_NAME),
    orderBy('createdAt', 'desc'),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: ShowcaseProject[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as ShowcaseProject;
        if (data && data.id && data.title) {
          list.push(sanitizeProjectForFirestore(data));
        }
      });
      if (list.length > 0) {
        onUpdate(list);
      }
    },
    (err) => {
      logFirestoreDiagnostics(err, OperationType.LIST, COLLECTION_NAME);
    },
  );
}

export async function fetchMusicTracksFromFirestore(): Promise<MusicTrack[] | null> {
  try {
    const q = query(
      collection(firestoreDb, MUSIC_COLLECTION_NAME),
      orderBy('createdAt', 'asc'),
    );
    const snap = await getDocs(q);
    const list: MusicTrack[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() as MusicTrack;
      if (data && data.id && data.title && data.url) {
        list.push(sanitizeMusicTrackForFirestore(data));
      }
    });
    return list;
  } catch (err) {
    logFirestoreDiagnostics(err, OperationType.LIST, MUSIC_COLLECTION_NAME);
    return null;
  }
}

export async function saveMusicTrackToFirestore(
  track: MusicTrack,
): Promise<boolean> {
  const clean = sanitizeMusicTrackForFirestore(track);
  const docId = `track_${clean.id}`;
  try {
    await setDoc(doc(firestoreDb, MUSIC_COLLECTION_NAME, docId), clean);
    return true;
  } catch (err) {
    logFirestoreDiagnostics(err, OperationType.WRITE, `${MUSIC_COLLECTION_NAME}/${docId}`);
    return false;
  }
}

export async function deleteMusicTrackFromFirestore(
  trackId: number,
): Promise<boolean> {
  const docId = `track_${trackId}`;
  try {
    await deleteDoc(doc(firestoreDb, MUSIC_COLLECTION_NAME, docId));
    return true;
  } catch (err) {
    logFirestoreDiagnostics(err, OperationType.DELETE, `${MUSIC_COLLECTION_NAME}/${docId}`);
    return false;
  }
}

export function subscribeToFirestoreMusicTracks(
  onUpdate: (tracks: MusicTrack[]) => void,
): () => void {
  const q = query(
    collection(firestoreDb, MUSIC_COLLECTION_NAME),
    orderBy('createdAt', 'asc'),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: MusicTrack[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as MusicTrack;
        if (data && data.id && data.title && data.url) {
          list.push(sanitizeMusicTrackForFirestore(data));
        }
      });
      if (list.length > 0) {
        onUpdate(list);
      }
    },
    (err) => {
      logFirestoreDiagnostics(err, OperationType.LIST, MUSIC_COLLECTION_NAME);
    },
  );
}

function sanitizeMusicBroadcastForFirestore(
  state: Partial<MusicBroadcastState>,
): MusicBroadcastState {
  const current = state.currentTrack
    ? sanitizeMusicTrackForFirestore(state.currentTrack)
    : {
        id: 1,
        title: 'Lofi Hip Hop Radio',
        artist: 'Lofi Girl',
        sourceType: 'youtube' as const,
        url: 'https://www.youtube.com/watch?v=jfKfPfyJRdk',
        youtubeId: 'jfKfPfyJRdk',
        addedBy: 'Host Quản Trị Viên',
        createdAt: new Date().toISOString(),
      };

  const playlist = Array.isArray(state.playlist) && state.playlist.length > 0
    ? state.playlist.slice(0, 50).map(sanitizeMusicTrackForFirestore)
    : [current];

  return {
    currentTrackId: Number(state.currentTrackId) || current.id,
    currentTrack: current,
    playlist,
    isPlaying: typeof state.isPlaying === 'boolean' ? state.isPlaying : true,
    broadcastBy: state.broadcastBy ? String(state.broadcastBy).slice(0, 200) : 'Host Quản Trị Viên',
    updatedAt: String(state.updatedAt || new Date().toISOString()).slice(0, 64),
  };
}

export async function fetchMusicBroadcastFromFirestore(): Promise<MusicBroadcastState | null> {
  try {
    const snap = await getDoc(
      doc(firestoreDb, MUSIC_BROADCAST_COLLECTION_NAME, MUSIC_BROADCAST_DOC_ID),
    );
    if (!snap.exists()) return null;
    return sanitizeMusicBroadcastForFirestore(
      snap.data() as Partial<MusicBroadcastState>,
    );
  } catch (err) {
    logFirestoreDiagnostics(
      err,
      OperationType.GET,
      `${MUSIC_BROADCAST_COLLECTION_NAME}/${MUSIC_BROADCAST_DOC_ID}`,
    );
    return null;
  }
}

export async function saveMusicBroadcastToFirestore(
  state: MusicBroadcastState,
): Promise<boolean> {
  const clean = sanitizeMusicBroadcastForFirestore({
    ...state,
    updatedAt: new Date().toISOString(),
  });
  try {
    await setDoc(
      doc(firestoreDb, MUSIC_BROADCAST_COLLECTION_NAME, MUSIC_BROADCAST_DOC_ID),
      clean,
    );
    return true;
  } catch (err) {
    logFirestoreDiagnostics(
      err,
      OperationType.WRITE,
      `${MUSIC_BROADCAST_COLLECTION_NAME}/${MUSIC_BROADCAST_DOC_ID}`,
    );
    return false;
  }
}

export function subscribeToFirestoreMusicBroadcast(
  onUpdate: (state: MusicBroadcastState) => void,
): () => void {
  return onSnapshot(
    doc(firestoreDb, MUSIC_BROADCAST_COLLECTION_NAME, MUSIC_BROADCAST_DOC_ID),
    (snap) => {
      if (snap.exists()) {
        onUpdate(
          sanitizeMusicBroadcastForFirestore(
            snap.data() as Partial<MusicBroadcastState>,
          ),
        );
      }
    },
    (err) => {
      logFirestoreDiagnostics(
        err,
        OperationType.GET,
        `${MUSIC_BROADCAST_COLLECTION_NAME}/${MUSIC_BROADCAST_DOC_ID}`,
      );
    },
  );
}

function sanitizeModerationConfigForFirestore(
  cfg: Partial<ModerationConfig>,
): ModerationConfig {
  return {
    enabled: typeof cfg.enabled === 'boolean' ? cfg.enabled : true,
    blockAdultNsfw:
      typeof cfg.blockAdultNsfw === 'boolean' ? cfg.blockAdultNsfw : true,
    blockGamblingScam:
      typeof cfg.blockGamblingScam === 'boolean' ? cfg.blockGamblingScam : true,
    blockProfanityViolence:
      typeof cfg.blockProfanityViolence === 'boolean'
        ? cfg.blockProfanityViolence
        : true,
    blockSuspiciousUrls:
      typeof cfg.blockSuspiciousUrls === 'boolean'
        ? cfg.blockSuspiciousUrls
        : true,
    hideFlaggedFromPublic:
      typeof cfg.hideFlaggedFromPublic === 'boolean'
        ? cfg.hideFlaggedFromPublic
        : true,
    customBannedWords: Array.isArray(cfg.customBannedWords)
      ? cfg.customBannedWords
          .map((w) => String(w || '').trim().slice(0, 100))
          .filter(Boolean)
          .slice(0, 200)
      : [...DEFAULT_MODERATION_CONFIG.customBannedWords],
    blockedCount: Math.max(0, Number(cfg.blockedCount) || 0),
    blockedLogs: Array.isArray(cfg.blockedLogs)
      ? cfg.blockedLogs.slice(0, 50).map((item) => ({
          id: Number(item.id) || Date.now(),
          targetType: item.targetType === 'review' ? 'review' : 'project',
          summary: String(item.summary || '').slice(0, 200),
          reason: String(item.reason || '').slice(0, 300),
          matchedTerm: String(item.matchedTerm || '').slice(0, 100),
          category: String(item.category || '').slice(0, 120),
          createdAt: String(item.createdAt || new Date().toISOString()).slice(
            0,
            64,
          ),
        }))
      : [],
    updatedAt: String(cfg.updatedAt || new Date().toISOString()).slice(0, 64),
  };
}

export async function fetchModerationConfigFromFirestore(): Promise<ModerationConfig | null> {
  try {
    const snap = await getDoc(
      doc(firestoreDb, MODERATION_COLLECTION_NAME, MODERATION_DOC_ID),
    );
    if (!snap.exists()) return null;
    return sanitizeModerationConfigForFirestore(
      snap.data() as Partial<ModerationConfig>,
    );
  } catch (err) {
    logFirestoreDiagnostics(
      err,
      OperationType.GET,
      `${MODERATION_COLLECTION_NAME}/${MODERATION_DOC_ID}`,
    );
    return null;
  }
}

export async function saveModerationConfigToFirestore(
  config: ModerationConfig,
): Promise<boolean> {
  const clean = sanitizeModerationConfigForFirestore({
    ...config,
    updatedAt: new Date().toISOString(),
  });
  try {
    await setDoc(
      doc(firestoreDb, MODERATION_COLLECTION_NAME, MODERATION_DOC_ID),
      clean,
    );
    return true;
  } catch (err) {
    logFirestoreDiagnostics(
      err,
      OperationType.WRITE,
      `${MODERATION_COLLECTION_NAME}/${MODERATION_DOC_ID}`,
    );
    return false;
  }
}

export function subscribeToFirestoreModerationConfig(
  onUpdate: (config: ModerationConfig) => void,
): () => void {
  return onSnapshot(
    doc(firestoreDb, MODERATION_COLLECTION_NAME, MODERATION_DOC_ID),
    (snap) => {
      if (snap.exists()) {
        onUpdate(
          sanitizeModerationConfigForFirestore(
            snap.data() as Partial<ModerationConfig>,
          ),
        );
      }
    },
    (err) => {
      logFirestoreDiagnostics(
        err,
        OperationType.GET,
        `${MODERATION_COLLECTION_NAME}/${MODERATION_DOC_ID}`,
      );
    },
  );
}

export { signInWithPopup, signOut, onAuthStateChanged, firebaseConfig };
export type { User };
