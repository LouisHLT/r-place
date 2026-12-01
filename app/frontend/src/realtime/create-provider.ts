/**
 * Picks the realtime provider:
 * - a Firebase configuration was built in (VITE_FIREBASE_PROJECT_ID): the real Firestore;
 * - demo mode (`npm run dev:demo`): the in-memory provider that simulates the cloud;
 * - otherwise (local development, tests): the in-memory provider.
 */

import type { RealtimeSubscriptionProvider } from './realtime-manager.js';
import { FirestoreRealtimeProvider } from './firestore-provider.js';
import { MockRealtimeProvider } from './mock-provider.js';
import { DemoRealtimeProvider } from './demo-provider.js';
import { DEMO_MODE } from '../config/env.js';
import { getFirebaseInstance } from '../services/firebase.js';

export function createRealtimeProvider(): RealtimeSubscriptionProvider {
  if (DEMO_MODE) return new DemoRealtimeProvider();
  const firebase = getFirebaseInstance();
  if (firebase) {
    return new FirestoreRealtimeProvider(firebase.firestore, firebase.auth);
  }
  return new MockRealtimeProvider();
}
