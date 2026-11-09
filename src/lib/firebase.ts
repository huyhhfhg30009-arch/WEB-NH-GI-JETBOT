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
  getDocs,
  getDocFromServer,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { MusicTrack, ShowcaseProject } from '../types.ts';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
export const firestoreDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);

const COLLECTION_NAME = 'showcase_projects';
const MUSIC_COLLECTION_NAME = 'music_tracks';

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
    title: String(project.title || '').slice(0, 300),
    author: String(project.author || '').slice(0, 200),
    webappUrl: String(project.webappUrl || '').slice(0, 1000),
    thumbnailUrl: project.thumbnailUrl
      ? String(project.thumbnailUrl).slice(0, 600000)
      : null,
    description: String(project.description || '').slice(0, 3000),
    features: Array.isArray(project.features)
      ? project.features.slice(0, 10)
      : ['model_3d'],
    likes: Math.max(0, Number(project.likes) || 0),
    reviews: Array.isArray(project.reviews)
      ? project.reviews.slice(0, 500).map((r) => ({
          id: Number(r.id) || Date.now(),
          projectId: Number(project.id),
          reviewerName: String(r.reviewerName || '').slice(0, 120),
          stars: Math.max(1, Math.min(5, Math.round(Number(r.stars) || 5))),
          comment: r.comment ? String(r.comment).slice(0, 1000) : null,
          createdAt: String(r.createdAt || new Date().toISOString()),
        }))
      : [],
    createdAt: String(project.createdAt || new Date().toISOString()).slice(0, 64),
  };
}

function sanitizeMusicTrackForFirestore(track: MusicTrack): MusicTrack {
  return {
    id: Number(track.id),
    title: String(track.title || '').slice(0, 250),
    artist: String(track.artist || 'Nhạc nền Hub').slice(0, 200),
    sourceType: track.sourceType === 'youtube' ? 'youtube' : 'audio',
    url: String(track.url || '').slice(0, 2000),
    youtubeId: track.youtubeId ? String(track.youtubeId).slice(0, 64) : null,
    addedBy: track.addedBy ? String(track.addedBy).slice(0, 200) : 'Host Quản Trị Viên',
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
        list.push(data);
      }
    });
    return list;
  } catch (err) {
    console.warn('Firestore fetch warning:', err);
    return null;
  }
}

export async function saveProjectToFirestore(
  project: ShowcaseProject,
): Promise<boolean> {
  try {
    const clean = sanitizeProjectForFirestore(project);
    const docId = `proj_${clean.id}`;
    await setDoc(doc(firestoreDb, COLLECTION_NAME, docId), clean);
    return true;
  } catch (err) {
    console.warn('Firestore save warning:', err);
    return false;
  }
}

export async function deleteProjectFromFirestore(
  projectId: number,
): Promise<boolean> {
  try {
    const docId = `proj_${projectId}`;
    await deleteDoc(doc(firestoreDb, COLLECTION_NAME, docId));
    return true;
  } catch (err) {
    console.warn('Firestore delete warning:', err);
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
          list.push(data);
        }
      });
      if (list.length > 0) {
        onUpdate(list);
      }
    },
    (err) => {
      console.warn('Firestore realtime subscription warning:', err);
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
        list.push(data);
      }
    });
    return list;
  } catch (err) {
    console.warn('Firestore music fetch warning:', err);
    return null;
  }
}

export async function saveMusicTrackToFirestore(
  track: MusicTrack,
): Promise<boolean> {
  try {
    const clean = sanitizeMusicTrackForFirestore(track);
    const docId = `track_${clean.id}`;
    await setDoc(doc(firestoreDb, MUSIC_COLLECTION_NAME, docId), clean);
    return true;
  } catch (err) {
    console.warn('Firestore music save warning:', err);
    return false;
  }
}

export async function deleteMusicTrackFromFirestore(
  trackId: number,
): Promise<boolean> {
  try {
    const docId = `track_${trackId}`;
    await deleteDoc(doc(firestoreDb, MUSIC_COLLECTION_NAME, docId));
    return true;
  } catch (err) {
    console.warn('Firestore music delete warning:', err);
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
          list.push(data);
        }
      });
      if (list.length > 0) {
        onUpdate(list);
      }
    },
    (err) => {
      console.warn('Firestore music subscription warning:', err);
    },
  );
}

export { signInWithPopup, signOut, onAuthStateChanged, firebaseConfig };
export type { User };

