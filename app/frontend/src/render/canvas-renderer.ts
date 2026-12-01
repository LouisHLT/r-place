/**
 * Canvas Rendering Engine for the 10,000 x 10,000 Grid.
 * Fulfills Issue #80, #82 (C07 §3.4, §3.5).
 *
 * The grid is kept per chunk (64 x 64), as Firestore stores it:
 * - a chunk is "loaded" once its first snapshot arrived, even when it holds no pixel: it shows white;
 * - a chunk that never arrived shows grey, so an area still loading never looks like an empty canvas;
 * - each loaded chunk is drawn from a 64 x 64 bitmap, so the cost of a frame depends on the number of
 *   visible chunks, not on the number of pixels ever painted.
 *
 * A pixel the user just drew is "pending": shown half transparent on top of the chunk until a snapshot
 * of that chunk carries the same colour (confirmed), and removed when the server never applies it
 * (rate limit, pause, error): see `expirePending`.
 */

import { ViewportState, getVisibleWorldBounds, worldToScreen, CANVAS_SIZE } from '../domain/viewport.js';
import { DrawnPixel } from '../domain/brush.js';
import type { PixelMetadata } from '../domain/pixel.js';

export type { PixelMetadata };

export const CHUNK_SIZE = 64;
/** How long a drawn pixel may wait for its confirmation by a snapshot before it is removed. */
export const PENDING_TIMEOUT_MS = 20_000;

/**
 * Colours of the drawing surface. A 2D canvas is painted from code, not styled by CSS, so they live
 * here, next to the code that paints them. The page around the canvas is styled in src/styles.
 */
const BACKGROUND_COLOR = '#e4e4e7'; // the desk around the sheet (styles/base.css --bg-app)
const LOADED_COLOR = '#ffffff';
const UNLOADED_COLOR = '#ececf0'; // a chunk still loading: lighter than the desk, not white
const BORDER_COLOR = '#c4c4cc';
const SELECTION_COLOR = '#2563eb'; // styles/base.css --accent
const PENDING_ALPHA = 0.55;

/** A pixel of a chunk snapshot, in chunk-local coordinates. */
export interface ChunkPixel {
  lx: number;
  ly: number;
  color: string;
  author: string;
  timestamp: number;
}

interface Tile {
  pixels: Map<number, PixelMetadata>; // key = ly * CHUNK_SIZE + lx
  image: TileSurface | null;
  dirty: boolean;
}

interface PendingPixel {
  color: string;
  author: string;
  timestamp: number;
  expiresAt: number;
}

type TileSurface = HTMLCanvasElement | OffscreenCanvas;
type TileContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function tileKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

function createTileSurface(): TileSurface | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(CHUNK_SIZE, CHUNK_SIZE);
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const surface = document.createElement('canvas');
    surface.width = CHUNK_SIZE;
    surface.height = CHUNK_SIZE;
    return surface;
  }
  return null; // Node tests: the renderer falls back to one rectangle per pixel.
}

function parseHexColor(color: string): [number, number, number] | null {
  const match = /^#([0-9a-fA-F]{6})$/.exec(color);
  if (!match) return null;
  const value = parseInt(match[1]!, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

export class CanvasRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private readonly tiles: Map<string, Tile> = new Map();
  private readonly pending: Map<string, PendingPixel> = new Map(); // key = `${x},${y}`
  private selectedPixel: { x: number; y: number } | null = null;
  private showGridLines: boolean = true;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Unable to obtain Canvas 2D context.');
    }
    this.ctx = ctx;
  }

  public setShowGridLines(enabled: boolean): void {
    this.showGridLines = enabled;
  }

  public isGridLinesEnabled(): boolean {
    return this.showGridLines;
  }

  // ---------------------------------------------------------------------------------------------
  // Server state (chunks)
  // ---------------------------------------------------------------------------------------------

  /**
   * Replaces the whole content of a chunk with its latest snapshot and marks it loaded. Pending pixels
   * of the chunk that the snapshot now carries are confirmed (no longer pending).
   */
  public replaceChunk(cx: number, cy: number, pixels: Iterable<ChunkPixel>): void {
    const tile = this.ensureTile(cx, cy);
    tile.pixels.clear();
    for (const p of pixels) {
      if (p.lx < 0 || p.lx >= CHUNK_SIZE || p.ly < 0 || p.ly >= CHUNK_SIZE) continue;
      tile.pixels.set(p.ly * CHUNK_SIZE + p.lx, { color: p.color, author: p.author, timestamp: p.timestamp });
    }
    tile.dirty = true;

    const x0 = cx * CHUNK_SIZE;
    const y0 = cy * CHUNK_SIZE;
    for (const [key, pending] of this.pending) {
      const [x, y] = key.split(',').map(Number) as [number, number];
      if (x < x0 || x >= x0 + CHUNK_SIZE || y < y0 || y >= y0 + CHUNK_SIZE) continue;
      const confirmed = tile.pixels.get((y - y0) * CHUNK_SIZE + (x - x0));
      if (confirmed && confirmed.color.toLowerCase() === pending.color.toLowerCase()) {
        this.pending.delete(key);
      }
    }
  }

  public isChunkLoaded(cx: number, cy: number): boolean {
    return this.tiles.has(tileKey(cx, cy));
  }

  /** Sets one confirmed pixel (marks its chunk loaded). Used by tests and local tools. */
  public setPixel(x: number, y: number, color: string, author: string = 'Local User', timestamp: number = Date.now()): void {
    if (x < 0 || x >= CANVAS_SIZE || y < 0 || y >= CANVAS_SIZE) return;
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    const tile = this.ensureTile(cx, cy);
    tile.pixels.set((y - cy * CHUNK_SIZE) * CHUNK_SIZE + (x - cx * CHUNK_SIZE), { color, author, timestamp });
    tile.dirty = true;
  }

  /** Sets confirmed pixels directly (no confirmation wait). */
  public applyBatch(batch: DrawnPixel[], author: string = 'Local User'): void {
    const now = Date.now();
    for (const p of batch) {
      this.setPixel(p.x, p.y, p.color, author, now);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Pending pixels (drawn here, not yet applied by the server)
  // ---------------------------------------------------------------------------------------------

  public addPending(batch: DrawnPixel[], author: string, now: number = Date.now(), timeoutMs: number = PENDING_TIMEOUT_MS): void {
    for (const p of batch) {
      if (p.x < 0 || p.x >= CANVAS_SIZE || p.y < 0 || p.y >= CANVAS_SIZE) continue;
      this.pending.set(`${p.x},${p.y}`, { color: p.color, author, timestamp: now, expiresAt: now + timeoutMs });
    }
  }

  /** Removes the pending pixels of a batch the API refused. */
  public dropPending(batch: DrawnPixel[]): void {
    for (const p of batch) {
      const key = `${p.x},${p.y}`;
      const pending = this.pending.get(key);
      if (pending && pending.color.toLowerCase() === p.color.toLowerCase()) {
        this.pending.delete(key);
      }
    }
  }

  /**
   * Removes the pending pixels whose confirmation never came. Returns how many of them were in a chunk
   * for which `isWatched` is true: only there could a snapshot have confirmed them. A pixel of a chunk
   * no longer listened to (the user panned away) is removed too, but not counted as refused.
   */
  public expirePending(now: number = Date.now(), isWatched: (cx: number, cy: number) => boolean = () => true): number {
    let refused = 0;
    for (const [key, pending] of this.pending) {
      if (pending.expiresAt > now) continue;
      this.pending.delete(key);
      const [x, y] = key.split(',').map(Number) as [number, number];
      if (isWatched(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE))) refused++;
    }
    return refused;
  }

  public getPendingCount(): number {
    return this.pending.size;
  }

  // ---------------------------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------------------------

  public getPixel(x: number, y: number): PixelMetadata | undefined {
    const pending = this.pending.get(`${x},${y}`);
    if (pending) return { color: pending.color, author: pending.author, timestamp: pending.timestamp, pending: true };
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    const tile = this.tiles.get(tileKey(cx, cy));
    return tile?.pixels.get((y - cy * CHUNK_SIZE) * CHUNK_SIZE + (x - cx * CHUNK_SIZE));
  }

  public getPixelColor(x: number, y: number): string {
    const meta = this.getPixel(x, y);
    return meta ? meta.color : '#ffffff';
  }

  /** Visits every known pixel (confirmed, then pending on top). */
  public forEachPixel(visit: (x: number, y: number, meta: PixelMetadata) => void): void {
    for (const [key, tile] of this.tiles) {
      const [cx, cy] = key.split(',').map(Number) as [number, number];
      for (const [index, meta] of tile.pixels) {
        visit(cx * CHUNK_SIZE + (index % CHUNK_SIZE), cy * CHUNK_SIZE + Math.floor(index / CHUNK_SIZE), meta);
      }
    }
    for (const [key, p] of this.pending) {
      const [x, y] = key.split(',').map(Number) as [number, number];
      visit(x, y, { color: p.color, author: p.author, timestamp: p.timestamp, pending: true });
    }
  }

  public setSelectedPixel(coord: { x: number; y: number } | null): void {
    this.selectedPixel = coord;
  }

  public getSelectedPixel(): { x: number; y: number } | null {
    return this.selectedPixel;
  }

  /** Empties every pixel (admin clear): loaded chunks stay loaded, now white. */
  public clearAll(): void {
    for (const tile of this.tiles.values()) {
      tile.pixels.clear();
      tile.dirty = true;
    }
    this.pending.clear();
    this.selectedPixel = null;
  }

  /** Forgets everything, loaded state included (sign-out: the canvas can no longer be read). */
  public reset(): void {
    this.tiles.clear();
    this.pending.clear();
    this.selectedPixel = null;
  }

  // ---------------------------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------------------------

  public render(viewport: ViewportState): void {
    const { ctx, canvas } = this;

    // 1. Background, then the canvas area in grey: the colour of a chunk that is not loaded.
    ctx.fillStyle = BACKGROUND_COLOR;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const origin = worldToScreen(0, 0, viewport);
    const canvasPx = CANVAS_SIZE * viewport.zoom;
    ctx.fillStyle = UNLOADED_COLOR;
    ctx.fillRect(origin.screenX, origin.screenY, canvasPx, canvasPx);

    // 2. Loaded chunks: white, then their pixels.
    const bounds = getVisibleWorldBounds(viewport);
    for (const [key, tile] of this.tiles) {
      const [cx, cy] = key.split(',').map(Number) as [number, number];
      const x0 = cx * CHUNK_SIZE;
      const y0 = cy * CHUNK_SIZE;
      if (x0 > bounds.maxX || y0 > bounds.maxY || x0 + CHUNK_SIZE <= bounds.minX || y0 + CHUNK_SIZE <= bounds.minY) continue;
      this.drawTile(tile, x0, y0, viewport);
    }

    // 3. Pending pixels, half transparent: drawn here, not yet confirmed by the server.
    if (this.pending.size > 0) {
      const size = Math.ceil(Math.max(1, viewport.zoom));
      ctx.globalAlpha = PENDING_ALPHA;
      for (const [key, p] of this.pending) {
        const [x, y] = key.split(',').map(Number) as [number, number];
        if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) continue;
        const screen = worldToScreen(x, y, viewport);
        ctx.fillStyle = p.color;
        ctx.fillRect(screen.screenX, screen.screenY, size, size);
      }
      ctx.globalAlpha = 1;
    }

    // 4. Border, grid on top of the pixels, selection reticle.
    ctx.strokeStyle = BORDER_COLOR;
    ctx.lineWidth = 1;
    ctx.strokeRect(origin.screenX, origin.screenY, canvasPx, canvasPx);

    if (this.showGridLines) {
      this.renderGridLines(viewport);
    }

    if (this.selectedPixel) {
      const { x, y } = this.selectedPixel;
      if (x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY) {
        const pixelSize = Math.ceil(Math.max(1, viewport.zoom));
        const screen = worldToScreen(x, y, viewport);
        ctx.strokeStyle = SELECTION_COLOR;
        ctx.lineWidth = Math.max(1.5, Math.min(3, viewport.zoom * 0.2));
        ctx.strokeRect(screen.screenX - 1, screen.screenY - 1, pixelSize + 2, pixelSize + 2);
      }
    }
  }

  private ensureTile(cx: number, cy: number): Tile {
    const key = tileKey(cx, cy);
    let tile = this.tiles.get(key);
    if (!tile) {
      tile = { pixels: new Map(), image: null, dirty: true };
      this.tiles.set(key, tile);
    }
    return tile;
  }

  private drawTile(tile: Tile, x0: number, y0: number, viewport: ViewportState): void {
    const { ctx } = this;
    // Chunks of the last row and column overflow the 10,000 grid: draw only the part inside it.
    const width = Math.min(CHUNK_SIZE, CANVAS_SIZE - x0);
    const height = Math.min(CHUNK_SIZE, CANVAS_SIZE - y0);
    // Whole device pixels on both edges, so neighbouring chunks never leave a hairline between them.
    const left = Math.floor(worldToScreen(x0, y0, viewport).screenX);
    const top = Math.floor(worldToScreen(x0, y0, viewport).screenY);
    const right = Math.floor(worldToScreen(x0 + width, y0 + height, viewport).screenX);
    const bottom = Math.floor(worldToScreen(x0 + width, y0 + height, viewport).screenY);
    const w = Math.max(1, right - left);
    const h = Math.max(1, bottom - top);

    ctx.fillStyle = LOADED_COLOR;
    ctx.fillRect(left, top, w, h);
    if (tile.pixels.size === 0) return;

    const image = this.tileImage(tile);
    if (image && typeof ctx.drawImage === 'function') {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, 0, 0, width, height, left, top, w, h);
      return;
    }

    // Fallback without an offscreen surface: one rectangle per pixel.
    const size = Math.ceil(Math.max(1, viewport.zoom));
    for (const [index, meta] of tile.pixels) {
      const screen = worldToScreen(x0 + (index % CHUNK_SIZE), y0 + Math.floor(index / CHUNK_SIZE), viewport);
      ctx.fillStyle = meta.color;
      ctx.fillRect(screen.screenX, screen.screenY, size, size);
    }
  }

  /** The 64 x 64 bitmap of a chunk, rebuilt only after the chunk changed. */
  private tileImage(tile: Tile): TileSurface | null {
    if (!tile.image) {
      tile.image = createTileSurface();
      if (!tile.image) return null;
      tile.dirty = true;
    }
    if (!tile.dirty) return tile.image;

    const tileCtx = tile.image.getContext('2d') as TileContext | null;
    if (!tileCtx || typeof tileCtx.createImageData !== 'function') return null;
    const data = tileCtx.createImageData(CHUNK_SIZE, CHUNK_SIZE);
    for (const [index, meta] of tile.pixels) {
      const rgb = parseHexColor(meta.color);
      if (!rgb) continue;
      const offset = index * 4;
      data.data[offset] = rgb[0];
      data.data[offset + 1] = rgb[1];
      data.data[offset + 2] = rgb[2];
      data.data[offset + 3] = 255;
    }
    tileCtx.putImageData(data, 0, 0);
    tile.dirty = false;
    return tile.image;
  }

  /**
   * Grid adapted to the zoom, clipped to the 10,000 x 10,000 area:
   * - zoomed in (a cell of 6 device px or more): a line per cell, plus a stronger line every 10 cells;
   * - zoomed out: a line every 100 cells, to keep a sense of position on the large grid.
   * The minor lines fade in with the zoom so they never turn the canvas grey.
   */
  private renderGridLines(viewport: ViewportState): void {
    const zoom = viewport.zoom;
    if (zoom >= 6) {
      const minorAlpha = Math.min(0.22, 0.1 + (zoom - 6) * 0.012);
      this.strokeGrid(viewport, 1, `rgba(0, 0, 0, ${minorAlpha.toFixed(3)})`);
      this.strokeGrid(viewport, 10, 'rgba(0, 0, 0, 0.35)');
    } else if (zoom * 100 >= 24) {
      // A 100-cell block is at least 24 device px wide.
      this.strokeGrid(viewport, 100, 'rgba(0, 0, 0, 0.18)');
    }
  }

  /** One crisp 1 device-pixel line every `step` cells, inside the canvas bounds only. */
  private strokeGrid(viewport: ViewportState, step: number, color: string): void {
    const { ctx } = this;
    const bounds = getVisibleWorldBounds(viewport);
    const firstX = Math.max(0, Math.ceil(bounds.minX / step) * step);
    const lastX = Math.min(CANVAS_SIZE, bounds.maxX + 1);
    const firstY = Math.max(0, Math.ceil(bounds.minY / step) * step);
    const lastY = Math.min(CANVAS_SIZE, bounds.maxY + 1);

    const topLeft = worldToScreen(0, 0, viewport);
    const bottomRight = worldToScreen(CANVAS_SIZE, CANVAS_SIZE, viewport);
    const top = Math.max(0, topLeft.screenY);
    const bottom = Math.min(this.canvas.height, bottomRight.screenY);
    const left = Math.max(0, topLeft.screenX);
    const right = Math.min(this.canvas.width, bottomRight.screenX);

    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = firstX; x <= lastX; x += step) {
      const sx = Math.round(worldToScreen(x, 0, viewport).screenX) + 0.5;
      ctx.moveTo(sx, top);
      ctx.lineTo(sx, bottom);
    }
    for (let y = firstY; y <= lastY; y += step) {
      const sy = Math.round(worldToScreen(0, y, viewport).screenY) + 0.5;
      ctx.moveTo(left, sy);
      ctx.lineTo(right, sy);
    }
    ctx.stroke();
  }
}
