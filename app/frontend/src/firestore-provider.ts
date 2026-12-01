/**
 * Production Firestore Real-time Subscription Provider.
 * Connects directly to Cloud Firestore using the Firebase Web SDK.
 * Fulfills Issue #81, C07 §3.3 and ADR-0008 (Zero Polling, purely event-driven).
 */

import { doc, onSnapshot, type Firestore } from 'firebase/firestore';
import type { Auth } from 'firebase/auth';
import type {
  RealtimeSubscriptionProvider,
  ChunkUpdateCallback,
  SystemStateCallback,
  RateLimitCallback,
  ListenerErrorCallback,
  UnsubscribeCallback,
  ChunkPayload,
  RemotePixel,
} from './realtime.js';
import { parseChunkId } from './realtime.js';
import { getFirebaseInstance } from './firebase.js';
import { MockRealtimeProvider } from './realtime.js';

export class FirestoreRealtimeProvider implements RealtimeSubscriptionProvider {
  private readonly firestore: Firestore;
  private readonly auth?: Auth | undefined;

  constructor(firestore: Firestore, auth?: Auth | undefined) {
    this.firestore = firestore;
    this.auth = auth;
  }

  public subscribe(chunkId: string, onUpdate: ChunkUpdateCallback, onError?: ListenerErrorCallback): UnsubscribeCallback {
    const chunkRef = doc(this.firestore, 'chunks', chunkId);

    const unsubscribe = onSnapshot(
      chunkRef,
      (snapshot) => {
        const coords = parseChunkId(chunkId);
        if (!snapshot.exists()) {
          // Nothing drawn in this chunk yet (or deleted by an admin clear): an empty, loaded chunk.
          onUpdate({ chunkId, chunkX: coords?.cx ?? 0, chunkY: coords?.cy ?? 0, pixels: {}, updatedAt: 0 });
          return;
        }

        const data = snapshot.data();
        const chunkX = typeof data.chunkX === 'number' ? data.chunkX : (coords?.cx ?? 0);
        const chunkY = typeof data.chunkY === 'number' ? data.chunkY : (coords?.cy ?? 0);
        const epoch = typeof data.epoch === 'number' ? data.epoch : 1;
        const rawPixels = (data.pixels || {}) as Record<string, RemotePixel>;
        const updatedAt = typeof data.updatedAt === 'number' ? data.updatedAt : Date.now();

        const payload: ChunkPayload = {
          chunkId,
          chunkX,
          chunkY,
          epoch,
          pixels: rawPixels,
          updatedAt,
        };

        onUpdate(payload);
      },
      (error) => {
        console.warn(`Firestore listener error on chunk ${chunkId}:`, error);
        onError?.(error);
      }
    );

    return unsubscribe;
  }

  /**
   * The rate-limit bucket of the signed-in user. The rules let a user read only their own document
   * (`ratelimits/<discord id>` for the Firebase user `discord:<discord id>`).
   */
  public subscribeRateLimit(userId: string, onUpdate: RateLimitCallback): UnsubscribeCallback {
    return onSnapshot(
      doc(this.firestore, 'ratelimits', userId),
      (snapshot) => {
        if (!snapshot.exists()) {
          onUpdate(null);
          return;
        }
        const data = snapshot.data();
        onUpdate({
          ...(typeof data.tokens === 'number' ? { tokens: data.tokens } : {}),
          ...(typeof data.lastRefill === 'number' ? { lastRefill: data.lastRefill } : {}),
          ...(typeof data.overrideLimit === 'number' ? { overrideLimit: data.overrideLimit } : {}),
        });
      },
      (error) => {
        // Rules not deployed yet, or signed out: the browser keeps its own estimate.
        console.warn('Firestore listener error on the rate-limit bucket:', error);
      }
    );
  }

  public subscribeSystemState(onUpdate: SystemStateCallback): UnsubscribeCallback {
    const configRef = doc(this.firestore, 'config', 'system');

    const unsubscribe = onSnapshot(
      configRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          onUpdate({ paused: false });
          return;
        }

        const data = snapshot.data();
        onUpdate({
          paused: Boolean(data.paused),
          epoch: typeof data.epoch === 'number' ? data.epoch : 1,
          lastClearedAt: typeof data.lastClearedAt === 'number' ? data.lastClearedAt : null,
          updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        });
      },
      (error) => {
        console.warn('Firestore listener error on config/system:', error);
      }
    );

    return unsubscribe;
  }
}

/**
 * Factory function creating the appropriate provider:
 * - In production / cloud with Firebase config: uses native FirestoreRealtimeProvider.
 * - In local development / offline / test: uses MockRealtimeProvider.
 */
export function createRealtimeProvider(): RealtimeSubscriptionProvider {
  const firebase = getFirebaseInstance();
  if (firebase) {
    return new FirestoreRealtimeProvider(firebase.firestore, firebase.auth);
  }
  return new MockRealtimeProvider();
}
