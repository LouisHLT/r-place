/**
 * Picks the realtime provider:
 * - a Firebase configuration was built in (VITE_FIREBASE_PROJECT_ID): the real Firestore;
 * - otherwise (local development, tests): the in-memory provider.
 */

import type { RealtimeSubscriptionProvider } from './realtime-manager.js';
import { FirestoreRealtimeProvider } from './firestore-provider.js';
import { MockRealtimeProvider } from './mock-provider.js';
import { getFirebaseInstance } from '../services/firebase.js';

export function createRealtimeProvider(): RealtimeSubscriptionProvider {
  const firebase = getFirebaseInstance();
  if (firebase) {
    return new FirestoreRealtimeProvider(firebase.firestore, firebase.auth);
  }
  return new MockRealtimeProvider();
}
