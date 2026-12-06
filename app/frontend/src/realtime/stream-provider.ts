/**
 * Real-time provider backed by the realtime service (app/realtime, Cloud Run, ADR-0024).
 *
 * The browser does not read Firestore. It holds one Server-Sent Events stream
 * (`GET <VITE_REALTIME_URL>/stream?chunks=...`, `Authorization: Bearer <Firebase ID token>`) that pushes:
 * `chunk` (full state of a listened chunk), `system` (pause, epoch, clear) and `ratelimit` (own budget).
 *
 * The RealtimeManager subscribes chunk by chunk; this provider gathers those subscriptions and, a
 * short moment after the last change (pan, zoom), opens one new stream for the whole set and closes
 * the old one. The stream is read with fetch (EventSource cannot send an Authorization header). A
 * dropped stream is opened again with a growing delay; a refused one (401) is reported as
 * `permission-denied`, like a refused Firestore listener was. No polling: nothing is requested while
 * the stream is open.
 */

import type {
  ChunkPayload,
  ChunkUpdateCallback,
  ListenerErrorCallback,
  RateLimitCallback,
  RateLimitDoc,
  RealtimeSubscriptionProvider,
  SystemState,
  SystemStateCallback,
  UnsubscribeCallback,
} from './realtime-manager.js';

export interface StreamProviderOptions {
  /** Origin of the realtime service, e.g. https://realtime-123.europe-west1.run.app */
  baseUrl: string;
  /** Firebase ID token of the signed-in user, null when signed out. */
  getToken: () => Promise<string | null>;
  fetchFn?: typeof fetch;
  /** Wait after a subscription change before opening the new stream (gathers a pan into one). */
  debounceMs?: number;
}

const MAX_RETRY_MS = 30_000;

export class StreamRealtimeProvider implements RealtimeSubscriptionProvider {
  private readonly baseUrl: string;
  private readonly getToken: () => Promise<string | null>;
  private readonly fetchFn: typeof fetch;
  private readonly debounceMs: number;

  private readonly chunks = new Map<string, { onUpdate: ChunkUpdateCallback; onError?: ListenerErrorCallback | undefined }>();
  private readonly systemListeners = new Set<SystemStateCallback>();
  private rateLimit: { userId: string; onUpdate: RateLimitCallback } | null = null;
  private lastSystem: SystemState | null = null;
  private lastRateLimit: { value: RateLimitDoc | null } | null = null;

  private controller: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = 1_000;

  constructor(options: StreamProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.getToken = options.getToken;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.debounceMs = options.debounceMs ?? 150;
  }

  public subscribe(chunkId: string, onUpdate: ChunkUpdateCallback, onError?: ListenerErrorCallback): UnsubscribeCallback {
    const entry = { onUpdate, onError };
    this.chunks.set(chunkId, entry);
    this.schedule();
    return () => {
      if (this.chunks.get(chunkId) !== entry) return;
      this.chunks.delete(chunkId);
      this.schedule();
    };
  }

  public subscribeSystemState(onUpdate: SystemStateCallback): UnsubscribeCallback {
    this.systemListeners.add(onUpdate);
    if (this.lastSystem) onUpdate(this.lastSystem);
    this.schedule();
    return () => {
      if (this.systemListeners.delete(onUpdate)) this.schedule();
    };
  }

  /** The service sends the bucket of the token's user only; `userId` just checks it is the same user. */
  public subscribeRateLimit(userId: string, onUpdate: RateLimitCallback): UnsubscribeCallback {
    const entry = { userId, onUpdate };
    this.rateLimit = entry;
    if (this.lastRateLimit) onUpdate(this.lastRateLimit.value);
    this.schedule();
    return () => {
      if (this.rateLimit === entry) this.rateLimit = null;
    };
  }

  /** Number of open streams (0 or 1), for tests. */
  public isStreaming(): boolean {
    return this.controller !== null;
  }

  private schedule(delayMs = this.debounceMs): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, delayMs);
  }

  private async connect(): Promise<void> {
    this.controller?.abort();
    this.controller = null;
    if (this.chunks.size === 0 && this.systemListeners.size === 0) {
      // Nothing listened to (signed out, or stopped): no stream.
      this.lastSystem = null;
      this.lastRateLimit = null;
      return;
    }

    const controller = new AbortController();
    this.controller = controller;

    const token = await this.getToken();
    if (controller.signal.aborted) return;
    if (!token) {
      this.controller = null;
      this.reportDenied();
      return;
    }

    const chunkIds = [...this.chunks.keys()];
    const url = `${this.baseUrl}/stream?chunks=${encodeURIComponent(chunkIds.join(','))}`;
    try {
      const res = await this.fetchFn(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) {
        if (this.controller === controller) this.controller = null;
        this.reportDenied();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`realtime stream: HTTP ${res.status}`);
      this.retryMs = 1_000;
      await this.read(res.body, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.warn('Realtime stream interrupted:', error);
    }

    // Ended without being replaced (server restart, Cloud Run timeout, network): open it again.
    if (this.controller === controller && !controller.signal.aborted) {
      this.controller = null;
      const delay = this.retryMs;
      this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
      this.schedule(delay);
    }
  }

  private async read(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || signal.aborted) return;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let sep: number;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          this.handleFrame(frame);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private handleFrame(frame: string): void {
    let event = 'message';
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) continue; // heartbeat comment
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length === 0) return;
    let payload: unknown;
    try {
      payload = JSON.parse(data.join('\n'));
    } catch {
      return;
    }
    this.dispatch(event, payload);
  }

  private dispatch(event: string, payload: unknown): void {
    if (event === 'chunk') {
      const chunk = payload as ChunkPayload;
      this.chunks.get(chunk.chunkId)?.onUpdate(chunk);
    } else if (event === 'system') {
      this.lastSystem = payload as SystemState;
      for (const listener of this.systemListeners) listener(this.lastSystem);
    } else if (event === 'ratelimit') {
      const value = payload as RateLimitDoc | null;
      this.lastRateLimit = { value };
      this.rateLimit?.onUpdate(value);
    } else if (event === 'error') {
      const info = payload as { chunkId?: string; message?: string };
      console.warn('Realtime service listener error:', info.message);
      if (info.chunkId) this.chunks.get(info.chunkId)?.onError?.(info);
    }
  }

  /** Same signal as a Firestore listener refused by the rules: main.ts shows the session problem. */
  private reportDenied(): void {
    const error = { code: 'permission-denied' };
    for (const entry of this.chunks.values()) entry.onError?.(error);
  }
}
