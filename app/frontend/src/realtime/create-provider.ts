/**
 * Picks the realtime provider:
 * - a Firebase configuration and a realtime service URL were built in (VITE_FIREBASE_PROJECT_ID,
 *   VITE_REALTIME_URL): the SSE stream of the realtime service (Cloud Run, ADR-0024). The browser
 *   never reads Firestore;
 * - demo mode (`npm run dev:demo`): the in-memory provider that simulates the cloud;
 * - otherwise (local development, tests): the in-memory provider.
 */

import type { RealtimeSubscriptionProvider } from './realtime-manager.js';
import { StreamRealtimeProvider } from './stream-provider.js';
import { MockRealtimeProvider } from './mock-provider.js';
import { DemoRealtimeProvider } from './demo-provider.js';
import { DEMO_MODE, env } from '../config/env.js';
import { getFirebaseIdToken, isFirebaseEnabled } from '../services/firebase.js';

export function createRealtimeProvider(): RealtimeSubscriptionProvider {
  if (DEMO_MODE) return new DemoRealtimeProvider();
  if (isFirebaseEnabled() && env.VITE_REALTIME_URL) {
    return new StreamRealtimeProvider({ baseUrl: env.VITE_REALTIME_URL, getToken: getFirebaseIdToken });
  }
  return new MockRealtimeProvider();
}
