/**
 * Real-time Viewport-driven Chunk Subscription Manager.
 * Fulfills Issue #81 (C07 §3.3 & ADR-0008).
 * 
 * Guarantees:
 * 1. ZERO polling: no setInterval or manual refresh loops.
 * 2. Only listens to chunks intersecting the active viewport.
 * 3. Immediately unsubscribes from chunks that leave the viewport.
 * 4. Each snapshot is the full state of its chunk: it replaces the chunk on the CanvasRenderer, and a
 *    chunk with no document yet is delivered as an empty chunk, so the renderer knows it is loaded.
 * 5. Listens to global system state (pause, clear) and to the user's own rate-limit bucket.
 */

import { ViewportState, getVisibleWorldBounds } from './viewport.js';
import { CanvasRenderer, CHUNK_SIZE, type ChunkPixel } from './canvas.js';
import { DrawnPixel } from './brush.js';

export { CHUNK_SIZE };
export const MAX_CHUNK_INDEX = 156; // floor((10000 - 1) / 64)
/**
 * Most chunks listened to at once. One document listener per chunk; beyond this (zoomed far out) the
 * chunks closest to the centre are loaded and the others stay grey until the user zooms in.
 */
export const MAX_VIEWPORT_CHUNKS = 400;

export interface RemotePixel {
  color: string;
  author: string;
  timestamp: number;
}

export interface ChunkPayload {
  chunkId: string;
  chunkX: number;
  chunkY: number;
  epoch?: number;
  pixels: Record<string, RemotePixel>;
  updatedAt: number;
}

export interface SystemState {
  paused: boolean;
  epoch?: number;
  lastClearedAt?: number | null;
  updatedAt?: number;
}

/** The `ratelimits/{discordUserId}` document of the signed-in user, as the worker writes it. */
export interface RateLimitDoc {
  tokens?: number;
  lastRefill?: number;
  overrideLimit?: number;
}

export type ChunkUpdateCallback = (payload: ChunkPayload) => void;
export type SystemStateCallback = (state: SystemState) => void;
export type RateLimitCallback = (doc: RateLimitDoc | null) => void;
export type ListenerErrorCallback = (error: unknown) => void;
export type UnsubscribeCallback = () => void;

export interface RealtimeSubscriptionProvider {
  subscribe(chunkId: string, onUpdate: ChunkUpdateCallback, onError?: ListenerErrorCallback): UnsubscribeCallback;
  subscribeSystemState?(onUpdate: SystemStateCallback): UnsubscribeCallback;
  subscribeRateLimit?(userId: string, onUpdate: RateLimitCallback): UnsubscribeCallback;
  publishDraw?(batch: DrawnPixel[], author: string): Promise<boolean>;
}

/**
 * Computes all chunk IDs (e.g. 'chunk_2_5') intersecting the current viewport.
 * If the viewport covers more than maxLimit chunks (e.g. at 10% zoom), it prioritizes
 * chunks closest to the center to prevent flooding Firestore listeners.
 */
export function getVisibleChunkIds(viewport: ViewportState, maxLimit = MAX_VIEWPORT_CHUNKS): string[] {
  const bounds = getVisibleWorldBounds(viewport);

  const minChunkX = Math.max(0, Math.min(MAX_CHUNK_INDEX, Math.floor(bounds.minX / CHUNK_SIZE)));
  const maxChunkX = Math.max(0, Math.min(MAX_CHUNK_INDEX, Math.floor(bounds.maxX / CHUNK_SIZE)));
  const minChunkY = Math.max(0, Math.min(MAX_CHUNK_INDEX, Math.floor(bounds.minY / CHUNK_SIZE)));
  const maxChunkY = Math.max(0, Math.min(MAX_CHUNK_INDEX, Math.floor(bounds.maxY / CHUNK_SIZE)));

  const chunks: Array<{ id: string; distanceToCenterSq: number }> = [];
  const centerChunkX = (minChunkX + maxChunkX) / 2;
  const centerChunkY = (minChunkY + maxChunkY) / 2;

  for (let cy = minChunkY; cy <= maxChunkY; cy++) {
    for (let cx = minChunkX; cx <= maxChunkX; cx++) {
      const distSq = Math.pow(cx - centerChunkX, 2) + Math.pow(cy - centerChunkY, 2);
      chunks.push({ id: `chunk_${cx}_${cy}`, distanceToCenterSq: distSq });
    }
  }

  // If within limit, return all
  if (chunks.length <= maxLimit) {
    return chunks.map((c) => c.id);
  }

  // Otherwise sort by distance to center and pick closest
  chunks.sort((a, b) => a.distanceToCenterSq - b.distanceToCenterSq);
  return chunks.slice(0, maxLimit).map((c) => c.id);
}

/**
 * Parse chunk coordinates from an ID ('chunk_12_34' -> { cx: 12, cy: 34 }).
 */
export function parseChunkId(chunkId: string): { cx: number; cy: number } | null {
  const parts = chunkId.split('_');
  if (parts.length !== 3 || parts[0] !== 'chunk') return null;
  const cx = parseInt(parts[1]!, 10);
  const cy = parseInt(parts[2]!, 10);
  if (Number.isNaN(cx) || Number.isNaN(cy)) return null;
  return { cx, cy };
}

/**
 * Viewport-driven Real-time Manager.
 */
export class RealtimeManager {
  private readonly provider: RealtimeSubscriptionProvider;
  private readonly renderer: CanvasRenderer;
  private readonly onRequestRender: () => void;
  private readonly onSubscriptionsChanged?: ((count: number) => void) | undefined;

  private activeSubscriptions: Map<string, UnsubscribeCallback> = new Map();
  private systemUnsubscribe: UnsubscribeCallback | null = null;
  private currentEpoch = 1;
  private systemCallback: SystemStateCallback | null = null;
  private listenerErrorCallback: ListenerErrorCallback | null = null;
  /** False while the user may not read (signed out): no listener is opened, they would be refused. */
  private active = true;

  constructor(
    provider: RealtimeSubscriptionProvider,
    renderer: CanvasRenderer,
    onRequestRender: () => void,
    onSubscriptionsChanged?: ((count: number) => void) | undefined
  ) {
    this.provider = provider;
    this.renderer = renderer;
    this.onRequestRender = onRequestRender;
    this.onSubscriptionsChanged = onSubscriptionsChanged;
  }

  /** Called when a chunk listener fails (for example refused by the Firestore rules). */
  public onListenerError(callback: ListenerErrorCallback): void {
    this.listenerErrorCallback = callback;
  }

  /**
   * Called whenever the viewport moves (pan or zoom).
   * Diffs currently active subscriptions with new visible chunks.
   */
  public updateViewport(viewport: ViewportState): void {
    if (!this.active) return;
    const visibleChunkIds = new Set(getVisibleChunkIds(viewport));

    // 1. Unsubscribe from chunks no longer visible
    for (const [chunkId, unsubscribe] of this.activeSubscriptions.entries()) {
      if (!visibleChunkIds.has(chunkId)) {
        unsubscribe();
        this.activeSubscriptions.delete(chunkId);
      }
    }

    // 2. Subscribe to newly visible chunks
    for (const chunkId of visibleChunkIds) {
      if (!this.activeSubscriptions.has(chunkId)) {
        const unsubscribe = this.provider.subscribe(
          chunkId,
          (payload) => this.handleChunkUpdate(payload),
          (error) => this.listenerErrorCallback?.(error)
        );
        this.activeSubscriptions.set(chunkId, unsubscribe);
      }
    }

    if (this.onSubscriptionsChanged) {
      this.onSubscriptionsChanged(this.activeSubscriptions.size);
    }
  }

  /**
   * Updates the active grid epoch (from config/system). Stale chunks from older epochs are ignored.
   */
  public setEpoch(epoch: number): void {
    if (epoch > this.currentEpoch) {
      this.currentEpoch = epoch;
    }
  }

  /**
   * Applies a chunk snapshot: it replaces the whole chunk (pixels removed on the server disappear
   * here too) and confirms the pending pixels it now carries. A chunk of an older epoch (before an
   * admin clear) counts as empty.
   */
  public handleChunkUpdate(payload: ChunkPayload): void {
    const stale = payload.epoch !== undefined && payload.epoch < this.currentEpoch;
    const pixels: ChunkPixel[] = [];

    if (!stale) {
      for (const [key, meta] of Object.entries(payload.pixels)) {
        const commaIdx = key.indexOf(',');
        if (commaIdx === -1) continue;
        const lx = parseInt(key.substring(0, commaIdx), 10);
        const ly = parseInt(key.substring(commaIdx + 1), 10);
        if (Number.isNaN(lx) || Number.isNaN(ly)) continue;
        pixels.push({ lx, ly, color: meta.color, author: meta.author, timestamp: meta.timestamp });
      }
    }

    this.renderer.replaceChunk(payload.chunkX, payload.chunkY, pixels);
    this.onRequestRender();
  }

  /** True while the chunk is listened to (its snapshots arrive). */
  public isListening(cx: number, cy: number): boolean {
    return this.activeSubscriptions.has(`chunk_${cx}_${cy}`);
  }

  /** Number of listened chunks whose first snapshot has not arrived yet. */
  public getLoadingChunkCount(): number {
    let loading = 0;
    for (const chunkId of this.activeSubscriptions.keys()) {
      const coords = parseChunkId(chunkId);
      if (coords && !this.renderer.isChunkLoaded(coords.cx, coords.cy)) loading++;
    }
    return loading;
  }

  /**
   * Subscribes to global system state changes (pause, clear).
   */
  public subscribeSystemState(onUpdate: SystemStateCallback): UnsubscribeCallback {
    this.systemCallback = onUpdate;
    if (this.systemUnsubscribe) {
      this.systemUnsubscribe();
      this.systemUnsubscribe = null;
    }
    if (!this.active) {
      return () => {};
    }
    if (this.provider.subscribeSystemState) {
      this.systemUnsubscribe = this.provider.subscribeSystemState(onUpdate);
      return this.systemUnsubscribe;
    }
    onUpdate({ paused: false });
    return () => {};
  }

  /** Listens to the rate-limit bucket of one user (`ratelimits/{userId}`), when the provider can. */
  public subscribeRateLimit(userId: string, onUpdate: RateLimitCallback): UnsubscribeCallback {
    if (!this.provider.subscribeRateLimit) return () => {};
    return this.provider.subscribeRateLimit(userId, onUpdate);
  }

  /**
   * Re-opens every listener: the visible chunks and the system state.
   *
   * The Firestore rules only let a signed-in user read. Listeners opened before the sign-in (page
   * load, session still being restored) are refused, and a refused listener stops for good: they must
   * be opened again once the user is signed in, or the canvas never updates in real time.
   */
  public restart(viewport: ViewportState): void {
    this.active = true;
    for (const unsubscribe of this.activeSubscriptions.values()) {
      unsubscribe();
    }
    this.activeSubscriptions.clear();
    if (this.systemCallback) {
      this.subscribeSystemState(this.systemCallback);
    }
    this.updateViewport(viewport);
  }

  /** Closes every listener and opens none until `restart` (signed out: reads would be refused). */
  public stop(): void {
    this.active = false;
    for (const unsubscribe of this.activeSubscriptions.values()) {
      unsubscribe();
    }
    this.activeSubscriptions.clear();
    if (this.systemUnsubscribe) {
      this.systemUnsubscribe();
      this.systemUnsubscribe = null;
    }
    if (this.onSubscriptionsChanged) {
      this.onSubscriptionsChanged(0);
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  /**
   * Publishes a local draw to the backend proxy.
   */
  public async publishDraw(batch: DrawnPixel[], author: string): Promise<boolean> {
    if (this.provider.publishDraw) {
      return this.provider.publishDraw(batch, author);
    }
    return true;
  }

  public getActiveSubscriptionCount(): number {
    return this.activeSubscriptions.size;
  }

  public getActiveChunkIds(): string[] {
    return Array.from(this.activeSubscriptions.keys());
  }

  public destroy(): void {
    for (const unsubscribe of this.activeSubscriptions.values()) {
      unsubscribe();
    }
    this.activeSubscriptions.clear();
    if (this.systemUnsubscribe) {
      this.systemUnsubscribe();
      this.systemUnsubscribe = null;
    }
    if (this.onSubscriptionsChanged) {
      this.onSubscriptionsChanged(0);
    }
  }
}

/**
 * In-memory Mock Provider for local testing, demo, and CI verification.
 * Allows simulating bidirectional real-time draws (e.g. Discord bot events) and system pause.
 */
export class MockRealtimeProvider implements RealtimeSubscriptionProvider {
  private listeners: Map<string, Set<ChunkUpdateCallback>> = new Map();
  private chunkState: Map<string, Record<string, RemotePixel>> = new Map();
  private systemState: SystemState = { paused: false };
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
