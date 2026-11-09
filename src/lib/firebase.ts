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
import type { ShowcaseProject } from '../types.ts';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
export const firestoreDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);

const COLLECTION_NAME = 'showcase_projects';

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

function sanitizeProjectForFirestore(project: ShowcaseProject):ShowcaseProject {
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

export { signInWithPopup, signOut, onAuthStateChanged, firebaseConfig };
export type { User };
