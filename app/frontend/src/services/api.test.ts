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
    // What Firebase Hosting answers to /api/draw: its SPA fallback, index.html with a 200.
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
});

describe('Vite build-time configuration', () => {
  // Vite inlines only the exact expression `import.meta.env`. Read through a variable that holds
  // import.meta, the configuration is undefined in the production bundle:
  // that sent the draws to Hosting and disabled Firestore in v1.0.0.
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
