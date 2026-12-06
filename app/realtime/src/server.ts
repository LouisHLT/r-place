/**
 * HTTP handler of the realtime service.
 *
 * GET /stream?chunks=chunk_1_2,chunk_1_3   (Authorization: Bearer <Firebase ID token>)
 *   An SSE stream (text/event-stream) that sends, at once and then on every change:
 *   - `system`    the canvas state (config/system: pause, epoch, last clear);
 *   - `chunk`     the full state of each requested chunk (chunks/<id>);
 *   - `ratelimit` the user's own drawing budget (ratelimits/<discord id>).
 *   The browser opens a new stream when its viewport changes; the chunk values come from the hub's
 *   cache, so that costs no Firestore read. Comments (`: ping`) keep idle connections open.
 * GET /health   200 "ok" (not /healthz: Cloud Run reserves paths ending in "z").
 *
 * The browser never reads Firestore: this service does, with its own service account.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DocHub } from './hub.js';
import type { VerifyToken } from './auth.js';
import { parseChunkId, toChunkEvent, toRateLimitEvent, toSystemEvent } from './payload.js';

/** Same cap as the browser (MAX_VIEWPORT_CHUNKS in app/frontend/src/realtime/realtime-manager.ts). */
export const MAX_CHUNKS_PER_STREAM = 400;

export interface HandlerOptions {
  hub: DocHub;
  verifyToken: VerifyToken;
  /** The only origin allowed by CORS (the frontend). */
  frontendOrigin: string;
  heartbeatMs?: number;
  log?: (entry: Record<string, unknown>) => void;
}

export function parseChunkList(raw: string | null): { chunkIds: string[] } | { error: string } {
  if (!raw) return { chunkIds: [] };
  const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length > MAX_CHUNKS_PER_STREAM) return { error: `At most ${MAX_CHUNKS_PER_STREAM} chunks per stream.` };
  for (const id of ids) {
    if (!parseChunkId(id)) return { error: `Invalid chunk id: ${id.slice(0, 40)}` };
  }
  return { chunkIds: ids };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function createHandler(options: HandlerOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const { hub, verifyToken, frontendOrigin } = options;
  const heartbeatMs = options.heartbeatMs ?? 20_000;
  const log = options.log ?? ((entry) => console.log(JSON.stringify(entry)));

  return (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', frontendOrigin);
    res.setHeader('Vary', 'Origin');

    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization',
        'Access-Control-Max-Age': '3600',
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }

    if (req.method !== 'GET' || url.pathname !== '/stream') {
      sendJson(res, 404, { error: 'Not found.' });
      return;
    }

    const parsed = parseChunkList(url.searchParams.get('chunks'));
    if ('error' in parsed) {
      sendJson(res, 400, { error: parsed.error });
      return;
    }

    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      sendJson(res, 401, { error: 'Missing authentication. Sign in with Discord first.' });
      return;
    }

    void verifyToken(token).then((user) => {
      if (res.destroyed || req.destroyed) return;
      if (!user) {
        sendJson(res, 401, { error: 'Invalid or expired session.' });
        return;
      }
      openStream(req, res, parsed.chunkIds, user.uid);
    });
  };

  function openStream(req: IncomingMessage, res: ServerResponse, chunkIds: string[], uid: string): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const send = (event: string, data: unknown): void => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const stops: Array<() => void> = [];
    stops.push(
      hub.subscribe('config/system', (data) => send('system', toSystemEvent(data)), () =>
        send('error', { scope: 'system', message: 'System state listener failed.' })
      )
    );
    for (const chunkId of chunkIds) {
      stops.push(
        hub.subscribe(`chunks/${chunkId}`, (data) => send('chunk', toChunkEvent(chunkId, data)), () =>
          send('error', { scope: 'chunk', chunkId, message: 'Chunk listener failed.' })
        )
      );
    }
    // The rate-limit bucket of this user only (UID discord:<id> -> ratelimits/<id>).
    const discordId = /^discord:(\d{5,25})$/.exec(uid)?.[1];
    if (discordId) {
      stops.push(hub.subscribe(`ratelimits/${discordId}`, (data) => send('ratelimit', toRateLimitEvent(data))));
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, heartbeatMs);
    heartbeat.unref();

    const openedAt = Date.now();
    log({ severity: 'INFO', message: 'stream opened', chunks: chunkIds.length, watched: hub.watchedCount() });

    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      for (const stop of stops) stop();
      log({ severity: 'INFO', message: 'stream closed', durationMs: Date.now() - openedAt, watched: hub.watchedCount() });
    };
    req.on('close', close);
    res.on('close', close);
  }
}
