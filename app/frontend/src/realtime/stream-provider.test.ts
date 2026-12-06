import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StreamRealtimeProvider } from './stream-provider.js';
import type { ChunkPayload, SystemState } from './realtime-manager.js';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** A fake realtime service: each fetch gets a stream the test writes SSE frames into. */
function fakeService(status = 200) {
  const calls: Array<{ url: string; auth: string | null; signal: AbortSignal | undefined; push: (frame: string) => void }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
    const signal = init.signal ?? undefined;
    signal?.addEventListener('abort', () => { try { controller.close(); } catch { /* closed */ } });
    calls.push({
      url,
      auth: new Headers(init.headers).get('Authorization'),
      signal,
      push: (frame) => controller.enqueue(encoder.encode(frame)),
    });
    return new Response(status === 200 ? body : null, { status });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

describe('StreamRealtimeProvider (ADR-0024)', () => {
  it('opens ONE stream for all subscribed chunks, with the ID token, and dispatches events', async () => {
    const svc = fakeService();
    const provider = new StreamRealtimeProvider({ baseUrl: 'https://rt.example/', getToken: async () => 'tok', fetchFn: svc.fetchFn, debounceMs: 5 });

    const chunks: ChunkPayload[] = [];
    const systems: SystemState[] = [];
    provider.subscribe('chunk_1_1', (p) => chunks.push(p));
    provider.subscribe('chunk_1_2', (p) => chunks.push(p));
    provider.subscribeSystemState!((s) => systems.push(s));
    await tick();

    assert.equal(svc.calls.length, 1);
    assert.equal(svc.calls[0]!.url, 'https://rt.example/stream?chunks=' + encodeURIComponent('chunk_1_1,chunk_1_2'));
    assert.equal(svc.calls[0]!.auth, 'Bearer tok');

    svc.calls[0]!.push(': ping\n\n');
    svc.calls[0]!.push('event: system\ndata: {"paused":true}\n\n');
    svc.calls[0]!.push('event: chunk\ndata: {"chunkId":"chunk_1_2","chunkX":1,"chunkY":2,"pixels":{},"updatedAt":1}\n\n');
    await tick();

    assert.deepEqual(systems, [{ paused: true }]);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.chunkId, 'chunk_1_2');
  });

  it('replaces the stream when the viewport changes, and closes it when nothing is listened to', async () => {
    const svc = fakeService();
    const provider = new StreamRealtimeProvider({ baseUrl: 'https://rt.example', getToken: async () => 'tok', fetchFn: svc.fetchFn, debounceMs: 5 });

    const stopA = provider.subscribe('chunk_0_0', () => {});
    await tick();
    const stopB = provider.subscribe('chunk_0_1', () => {});
    await tick();
    assert.equal(svc.calls.length, 2);
    assert.equal(svc.calls[0]!.signal?.aborted, true, 'the old stream is closed');
    assert.match(svc.calls[1]!.url, /chunk_0_0%2Cchunk_0_1/);

    stopA();
    stopB();
    await tick();
    assert.equal(svc.calls[1]!.signal?.aborted, true);
    assert.equal(svc.calls.length, 2, 'no new stream with nothing to listen to');
    assert.equal(provider.isStreaming(), false);
  });

  it('reports permission-denied when signed out or refused, without retrying', async () => {
    const svc = fakeService(401);
    const provider = new StreamRealtimeProvider({ baseUrl: 'https://rt.example', getToken: async () => 'expired', fetchFn: svc.fetchFn, debounceMs: 5 });
    const errors: unknown[] = [];
    provider.subscribe('chunk_0_0', () => {}, (e) => errors.push(e));
    await tick(50);
    assert.deepEqual(errors, [{ code: 'permission-denied' }]);
    assert.equal(svc.calls.length, 1);
  });
});
