import { describe, it } from 'node:test';
import assert from 'node:assert';
import { DrawApiClient, generateW3CTraceParent } from './api.js';

describe('Draw API Client & Distributed Tracing (Issue #76, #88)', () => {
  it('generates standard W3C traceparent headers', () => {
    const { traceParent, traceId, spanId } = generateW3CTraceParent();
    assert.strictEqual(traceId.length, 32);
    assert.match(traceId, /^[0-9a-f]{32}$/);
    assert.strictEqual(spanId.length, 16);
    assert.match(spanId, /^[0-9a-f]{16}$/);
    assert.match(traceParent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });

  it('returns an error if submitted batch is empty', async () => {
    const client = new DrawApiClient();
    const result = await client.submitDraw([]);
    assert.ok('error' in result);
    assert.strictEqual(result.error, 'No pixels to draw.');
  });

  it('handles simulated offline / development fetch fallback smoothly with trace context', async () => {
    const client = new DrawApiClient('http://localhost:99999'); // Unreachable port
    const result = await client.submitDraw([{ x: 10, y: 10, color: '#ff0000' }], 'user_token');
    assert.ok('status' in result);
    assert.strictEqual(result.status, 'accepted');
    assert.ok(result.correlationId);
    assert.ok(result.traceId);
    assert.ok(result.spanId);
  });

  it('initializes with custom baseUrl', () => {
    const client = new DrawApiClient('https://custom-gateway.cloud/api');
    assert.ok(client);
  });

  it('says the gateway was not reached when a 200 answers instead of the 202 of the proxy', async () => {
    const realFetch = globalThis.fetch;
    // What a static host answers to /api/draw: its SPA fallback, index.html with a 200.
    globalThis.fetch = (async () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
    try {
      const result = await new DrawApiClient('/api').submitDraw([{ x: 1, y: 1, color: '#000000' }], 'tok');
      assert.ok('error' in result);
      assert.match(result.error, /HTTP 200/);
      assert.match(result.error, /API Gateway was not reached/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('sends a brush stroke as one request of 1 pixel per pixel, all at once (burst)', async () => {
    const realFetch = globalThis.fetch;
    const bodies: Array<{ pixels: unknown[] }> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const index = bodies.length;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      // The 3rd pixel is refused by the proxy; the others are queued.
      const status = index === 3 ? 429 : 202;
      return new Response(JSON.stringify(status === 202 ? { status: 'accepted', eventId: 'e', correlationId: 'c', pixelCount: 1 } : { error: 'Rate limit reached.' }), { status });
    }) as typeof fetch;
    try {
      const pixels = Array.from({ length: 81 }, (_, i) => ({ x: i % 9, y: Math.floor(i / 9), color: '#000000' }));
      const { accepted, refused } = await new DrawApiClient('https://gw.example').submitPixels(pixels, 'tok');
      assert.strictEqual(bodies.length, 81, 'a 9x9 brush is 81 requests');
      assert.ok(bodies.every((b) => b.pixels.length === 1), 'each request carries exactly 1 pixel');
      assert.strictEqual(maxInFlight, 81, 'all requests are in flight together');
      assert.strictEqual(accepted.length, 80);
      assert.strictEqual(refused.length, 1);
      assert.match(refused[0]!.error, /Rate limit/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('Vite build-time configuration', () => {
  // Vite inlines only the exact expression `import.meta.env`. Read through a variable that holds
  // import.meta, the configuration is undefined in the production bundle:
  // that sent the draws to the static host and disabled the backend in v1.0.0.
  it('no source file reads import.meta through an alias', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    // npm test runs from app/frontend.
    const src = join(process.cwd(), 'src');
    const sources = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    assert.ok(sources.length > 10, `sources found under ${src}`);
    const offenders = sources.filter((f) => /=\s*import\.meta\b(?!\.)/.test(readFileSync(join(src, f), 'utf8')));
    assert.deepStrictEqual(offenders, []);
  });
});
