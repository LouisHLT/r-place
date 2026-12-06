import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DocHub, type DocData, type DocSource } from './hub.js';
import { createHandler, parseChunkList, MAX_CHUNKS_PER_STREAM } from './server.js';
import { toChunkEvent, toRateLimitEvent, toSystemEvent } from './payload.js';

/** In-memory Firestore: `set` notifies the watchers of a path. */
class FakeSource implements DocSource {
  public readonly docs = new Map<string, DocData>();
  public readonly watchers = new Map<string, Set<(d: DocData) => void>>();
  public watchCalls = 0;

  watch(path: string, onData: (d: DocData) => void): () => void {
    this.watchCalls++;
    const set = this.watchers.get(path) ?? new Set();
    set.add(onData);
    this.watchers.set(path, set);
    queueMicrotask(() => onData(this.docs.get(path) ?? null));
    return () => {
      set.delete(onData);
      if (set.size === 0) this.watchers.delete(path);
    };
  }

  set(path: string, data: DocData): void {
    this.docs.set(path, data);
    for (const w of this.watchers.get(path) ?? []) w(data);
  }
}

describe('DocHub', () => {
  it('shares one source listener between subscribers and replays the last value', async () => {
    const source = new FakeSource();
    source.docs.set('chunks/chunk_1_1', { pixels: { '0,0': { color: '#000000' } } });
    const hub = new DocHub(source);

    const a: DocData[] = [];
    const stopA = hub.subscribe('chunks/chunk_1_1', (d) => a.push(d));
    await new Promise((r) => setImmediate(r));
    const b: DocData[] = [];
    const stopB = hub.subscribe('chunks/chunk_1_1', (d) => b.push(d));

    assert.equal(source.watchCalls, 1);
    assert.equal(a.length, 1);
    assert.equal(b.length, 1, 'the second subscriber gets the cached value at once');

    stopA();
    assert.equal(hub.watchedCount(), 1);
    stopB();
    assert.equal(hub.watchedCount(), 0);
    assert.equal(source.watchers.size, 0, 'the source listener is closed with the last subscriber');
  });
});

describe('payloads', () => {
  it('a missing chunk document is an empty, loaded chunk', () => {
    assert.deepEqual(toChunkEvent('chunk_3_4', null), { chunkId: 'chunk_3_4', chunkX: 3, chunkY: 4, epoch: 1, pixels: {}, updatedAt: 0 });
  });
  it('system and rate-limit defaults', () => {
    assert.deepEqual(toSystemEvent(null), { paused: false });
    assert.equal(toRateLimitEvent(null), null);
    assert.deepEqual(toRateLimitEvent({ tokens: 3, other: 'x' }), { tokens: 3 });
  });
});

describe('parseChunkList', () => {
  it('accepts valid ids, removes duplicates, refuses bad ones', () => {
    assert.deepEqual(parseChunkList('chunk_0_0,chunk_156_156,chunk_0_0'), { chunkIds: ['chunk_0_0', 'chunk_156_156'] });
    assert.ok('error' in parseChunkList('chunk_157_0'));
    assert.ok('error' in parseChunkList('chunks/../config'));
    const tooMany = Array.from({ length: MAX_CHUNKS_PER_STREAM + 1 }, (_, i) => `chunk_${i % 157}_${Math.floor(i / 157)}`).join(',');
    assert.ok('error' in parseChunkList(tooMany));
  });
});

describe('stream endpoint', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  async function start(source: FakeSource): Promise<string> {
    server = createServer(
      createHandler({
        hub: new DocHub(source),
        verifyToken: async (t) => (t === 'good' ? { uid: 'discord:123456789' } : null),
        frontendOrigin: 'https://front.example',
        log: () => {},
      })
    );
    await new Promise<void>((r) => server!.listen(0, r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  /** Reads SSE frames until `count` events arrived. */
  async function readEvents(res: Response, count: number): Promise<Array<{ event: string; data: unknown }>> {
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    const events: Array<{ event: string; data: unknown }> = [];
    let buffer = '';
    while (events.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (event && data) events.push({ event, data: JSON.parse(data) });
      }
    }
    await reader.cancel();
    return events;
  }

  it('refuses a stream without a valid token', async () => {
    const base = await start(new FakeSource());
    assert.equal((await fetch(`${base}/stream?chunks=chunk_0_0`)).status, 401);
    const bad = await fetch(`${base}/stream?chunks=chunk_0_0`, { headers: { Authorization: 'Bearer nope' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.headers.get('access-control-allow-origin'), 'https://front.example');
  });

  it('sends the initial state, then every change of a listened chunk', async () => {
    const source = new FakeSource();
    source.set('config/system', { paused: true, epoch: 2 });
    source.set('ratelimits/123456789', { tokens: 7 });
    const base = await start(source);

    const res = await fetch(`${base}/stream?chunks=chunk_1_2`, { headers: { Authorization: 'Bearer good' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);

    setTimeout(() => source.set('chunks/chunk_1_2', { epoch: 2, pixels: { '5,5': { color: '#ff0000' } }, updatedAt: 42 }), 50);
    const events = await readEvents(res, 4);
    const byType = (t: string) => events.filter((e) => e.event === t).map((e) => e.data);

    assert.deepEqual(byType('system')[0], { paused: true, epoch: 2, lastClearedAt: null, updatedAt: (byType('system')[0] as { updatedAt: number }).updatedAt });
    assert.deepEqual(byType('ratelimit')[0], { tokens: 7 });
    const chunks = byType('chunk') as Array<{ pixels: Record<string, unknown>; updatedAt: number }>;
    assert.equal(chunks.length, 2);
    assert.deepEqual(chunks[0]!.pixels, {}, 'empty chunk first');
    assert.equal(chunks[1]!.updatedAt, 42);
  });

  it('closes the Firestore listeners when the browser goes away', async () => {
    const source = new FakeSource();
    const base = await start(source);
    const res = await fetch(`${base}/stream?chunks=chunk_0_0,chunk_0_1`, { headers: { Authorization: 'Bearer good' } });
    await readEvents(res, 3);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(source.watchers.size, 0);
  });
});
