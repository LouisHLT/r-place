/**
 * Firebase App & Firestore Client Initialization.
 * Initializes Firebase JS SDK when configuration is available in environment variables.
 * Fulfills ADR-0008, ADR-0009 and Issue #81.
 */

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getFirestore, type Firestore } from 'firebase/firestore';
import { getAuth, type Auth, signInWithCustomToken, signOut, onAuthStateChanged } from 'firebase/auth';

export interface FirebaseInstance {
  app: FirebaseApp;
  firestore: Firestore;
  auth: Auth;
}

let cachedInstance: FirebaseInstance | null = null;

export function getFirebaseConfig(): Record<string, string> | null {
  // Vite environment variables or process.env fallback
  // Write `import.meta.env` in one piece: Vite inlines only that exact expression at build time.
  // Read through a variable holding import.meta, it stays undefined in the bundle, and the app
  // silently falls back to the local in-memory provider (no Firestore, nothing survives a reload).
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const env: Record<string, string | undefined> = viteEnv
    ? viteEnv
    : (typeof process !== 'undefined' ? process.env : {});

  const projectId = env.VITE_FIREBASE_PROJECT_ID;
  if (!projectId) {
    return null;
  }

  return {
    apiKey: env.VITE_FIREBASE_API_KEY || 'demo-api-key',
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '1234567890',
    appId: env.VITE_FIREBASE_APP_ID || '1:1234567890:web:abcdef123456',
  };
}

export function getFirebaseInstance(): FirebaseInstance | null {
  if (cachedInstance) {
    return cachedInstance;
  }

  const config = getFirebaseConfig();
  if (!config) {
    return null;
  }

  try {
    const app = getApps().length > 0 ? getApps()[0]! : initializeApp(config);
    const firestore = getFirestore(app);
    const auth = getAuth(app);

    cachedInstance = { app, firestore, auth };
    return cachedInstance;
  } catch (err) {
    console.warn('Failed to initialize Firebase SDK, falling back to local provider:', err);
    return null;
  }
}

/**
 * Firebase ID token of the signed-in user, refreshed by the SDK. API Gateway verifies it on /draw
 * (issuer securetoken.google.com/<project>), so it is the only credential sent to the API.
 */
export async function getFirebaseIdToken(): Promise<string | null> {
  const user = getFirebaseInstance()?.auth.currentUser;
  return user ? user.getIdToken() : null;
}

/**
 * Calls `onSignedIn` each time a Firebase user becomes signed in: after the Discord login, and when
 * the SDK restores the session on page load. Does nothing without a Firebase configuration.
 */
export function onFirebaseSignIn(onSignedIn: () => void): () => void {
  const instance = getFirebaseInstance();
  if (!instance) return () => {};
  let lastUid: string | null = null;
  return onAuthStateChanged(instance.auth, (user) => {
    if (user && user.uid !== lastUid) onSignedIn();
    lastUid = user ? user.uid : null;
  });
}

/**
 * Calls `onChange` with the Firebase UID (`discord:<id>`) each time it changes, and with null when the
 * user signs out. The first call comes once the SDK has restored (or not) the saved session.
 */
export function onFirebaseUserChange(onChange: (uid: string | null) => void): () => void {
  const instance = getFirebaseInstance();
  if (!instance) return () => {};
  let lastUid: string | null | undefined;
  return onAuthStateChanged(instance.auth, (user) => {
    const uid = user ? user.uid : null;
    if (uid !== lastUid) onChange(uid);
    lastUid = uid;
  });
}

/**
 * Makes sure Firebase is signed in as the Discord user `discordUserId`.
 *
 * The SDK keeps its own session across reloads (IndexedDB) and refreshes it: when that session is the
 * right user, nothing is done. Otherwise the custom token of the last Discord login is used. That token
 * is valid one hour only, so false means the session is gone and the user must sign in again.
 */
export async function ensureFirebaseSession(discordUserId: string, customToken: string | null): Promise<boolean> {
  const instance = getFirebaseInstance();
  if (!instance) return true;
  await instance.auth.authStateReady();
  if (instance.auth.currentUser?.uid === `discord:${discordUserId}`) return true;
  if (!customToken) return false;
  return authenticateFirebase(customToken);
}

/** True when the app reads and writes the real Firestore (a Firebase configuration was built in). */
export function isFirebaseEnabled(): boolean {
  return getFirebaseInstance() !== null;
}

/**
 * Authenticates the Firebase client with a custom token minted by the auth-callback function.
 */
export async function authenticateFirebase(customToken: string): Promise<boolean> {
  const instance = getFirebaseInstance();
  if (!instance) return false;

  try {
    await signInWithCustomToken(instance.auth, customToken);
    return true;
  } catch (err) {
    console.error('Firebase custom token authentication failed:', err);
    return false;
  }
}

/**
 * Signs out the current Firebase Auth session so the user cannot keep drawing after logging out.
 */
export async function signOutFirebase(): Promise<void> {
  const instance = getFirebaseInstance();
  if (!instance) return;

  try {
    await signOut(instance.auth);
  } catch (err) {
    console.warn('Firebase signOut failed:', err);
  }
}
