/**
 * Firestore documents -> the JSON events the browser receives. The shapes are the ones the frontend
 * already uses (app/frontend/src/realtime/realtime-manager.ts): ChunkPayload, SystemState, RateLimitDoc.
 */

import type { DocData } from './hub.js';

/** Highest chunk index on each axis: floor((10000 - 1) / 64). */
export const MAX_CHUNK_INDEX = 156;

const CHUNK_ID = /^chunk_(\d{1,3})_(\d{1,3})$/;

export function parseChunkId(chunkId: string): { cx: number; cy: number } | null {
  const match = CHUNK_ID.exec(chunkId);
  if (!match) return null;
  const cx = Number(match[1]);
  const cy = Number(match[2]);
  if (cx > MAX_CHUNK_INDEX || cy > MAX_CHUNK_INDEX) return null;
  return { cx, cy };
}

export interface ChunkEvent {
  chunkId: string;
  chunkX: number;
  chunkY: number;
  epoch: number;
  pixels: Record<string, unknown>;
  updatedAt: number;
}

/** A missing document is an empty chunk (nothing drawn yet, or cleared): the browser knows it is loaded. */
export function toChunkEvent(chunkId: string, data: DocData): ChunkEvent {
  const coords = parseChunkId(chunkId) ?? { cx: 0, cy: 0 };
  if (!data) return { chunkId, chunkX: coords.cx, chunkY: coords.cy, epoch: 1, pixels: {}, updatedAt: 0 };
  return {
    chunkId,
    chunkX: typeof data.chunkX === 'number' ? data.chunkX : coords.cx,
    chunkY: typeof data.chunkY === 'number' ? data.chunkY : coords.cy,
    epoch: typeof data.epoch === 'number' ? data.epoch : 1,
    pixels: (data.pixels && typeof data.pixels === 'object' ? data.pixels : {}) as Record<string, unknown>,
    updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
  };
}

export interface SystemEvent {
  paused: boolean;
  epoch?: number;
  lastClearedAt?: number | null;
  updatedAt?: number;
}

export function toSystemEvent(data: DocData): SystemEvent {
  if (!data) return { paused: false };
  return {
    paused: Boolean(data.paused),
    epoch: typeof data.epoch === 'number' ? data.epoch : 1,
    lastClearedAt: typeof data.lastClearedAt === 'number' ? data.lastClearedAt : null,
    updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
  };
}

export interface RateLimitEvent {
  tokens?: number;
  lastRefill?: number;
  overrideLimit?: number;
}

/** null: no bucket yet (the user never drew), the browser keeps its own estimate. */
export function toRateLimitEvent(data: DocData): RateLimitEvent | null {
  if (!data) return null;
  return {
    ...(typeof data.tokens === 'number' ? { tokens: data.tokens } : {}),
    ...(typeof data.lastRefill === 'number' ? { lastRefill: data.lastRefill } : {}),
    ...(typeof data.overrideLimit === 'number' ? { overrideLimit: data.overrideLimit } : {}),
  };
}
