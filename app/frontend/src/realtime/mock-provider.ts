/**
 * In-memory realtime provider: local development without Firebase, and the tests.
 * Behaves like Firestore: every update delivers the full chunk, an untouched chunk arrives empty.
 */

import type {
  RealtimeSubscriptionProvider,
  ChunkUpdateCallback,
  ChunkPayload,
  RemotePixel,
  SystemState,
  SystemStateCallback,
  UnsubscribeCallback,
} from './realtime-manager.js';
import { CHUNK_SIZE, parseChunkId } from './realtime-manager.js';
import type { DrawnPixel } from '../domain/brush.js';

/**
 * In-memory Mock Provider for local testing, demo, and CI verification.
 * Allows simulating bidirectional real-time draws (e.g. Discord bot events) and system pause.
 */
export class MockRealtimeProvider implements RealtimeSubscriptionProvider {
  protected listeners: Map<string, Set<ChunkUpdateCallback>> = new Map();
  protected chunkState: Map<string, Record<string, RemotePixel>> = new Map();
  protected systemState: SystemState = { paused: false };
  private systemListeners: Set<SystemStateCallback> = new Set();

  public subscribe(chunkId: string, onUpdate: ChunkUpdateCallback): UnsubscribeCallback {
    if (!this.listeners.has(chunkId)) {
      this.listeners.set(chunkId, new Set());
    }
    const set = this.listeners.get(chunkId)!;
    set.add(onUpdate);

    // Initial snapshot, like Firestore: the full chunk, empty when nothing was drawn in it yet.
    const coords = parseChunkId(chunkId);
    if (coords) {
      onUpdate({
        chunkId,
        chunkX: coords.cx,
        chunkY: coords.cy,
        pixels: { ...(this.chunkState.get(chunkId) ?? {}) },
        updatedAt: Date.now(),
      });
    }

    return () => {
      set.delete(onUpdate);
      if (set.size === 0) {
        this.listeners.delete(chunkId);
      }
    };
  }

  public subscribeSystemState(onUpdate: SystemStateCallback): UnsubscribeCallback {
    this.systemListeners.add(onUpdate);
    onUpdate(this.systemState);
    return () => {
      this.systemListeners.delete(onUpdate);
    };
  }

  public setSystemState(state: Partial<SystemState>): void {
    this.systemState = { ...this.systemState, ...state };
    for (const listener of this.systemListeners) {
      listener(this.systemState);
    }
  }

  /**
   * Simulates a pixel draw arriving from an external source (such as Discord bot or another user).
   */
  public simulateExternalDraw(x: number, y: number, color: string, author: string): void {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    const lx = x % CHUNK_SIZE;
    const ly = y % CHUNK_SIZE;
    const chunkId = `chunk_${cx}_${cy}`;

    let chunk = this.chunkState.get(chunkId);
    if (!chunk) {
      chunk = {};
      this.chunkState.set(chunkId, chunk);
    }

    chunk[`${lx},${ly}`] = {
      color,
      author,
      timestamp: Date.now(),
    };

    const listeners = this.listeners.get(chunkId);
    if (listeners && listeners.size > 0) {
      // Like a Firestore snapshot: the full chunk, not only the pixel that changed.
      const payload: ChunkPayload = {
        chunkId,
        chunkX: cx,
        chunkY: cy,
        pixels: { ...chunk },
        updatedAt: Date.now(),
      };
      for (const listener of listeners) {
        listener(payload);
      }
    }
  }

  public async publishDraw(batch: DrawnPixel[], author: string): Promise<boolean> {
    for (const p of batch) {
      this.simulateExternalDraw(p.x, p.y, p.color, author);
    }
    return true;
  }
}
