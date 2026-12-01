/**
 * Demo provider (`npm run dev:demo`): the in-memory provider, plus what the cloud would do, so the whole
 * drawing loop can be tried without Firebase, API Gateway or Discord.
 *
 * - a stroke is applied after a short delay, like POST /draw -> Pub/Sub -> draw-worker -> Firestore
 *   -> snapshot, so the pending (half transparent) then confirmed states are visible;
 * - the simulated worker can drop a share of the strokes, to see a refused stroke expire;
 * - an admin can pause, resume and clear the canvas (config/system);
 * - the canvas starts with some artwork, and the listened chunks are known so simulated players
 *   (app/demo.ts) draw where the user is looking.
 */

import type { DrawnPixel } from '../domain/brush.js';
import { CANVAS_SIZE } from '../domain/viewport.js';
import { MockRealtimeProvider } from './mock-provider.js';
import { CHUNK_SIZE, parseChunkId } from './realtime-manager.js';

export interface DemoSettings {
  /** Delay between the click and the snapshot that carries the stroke. */
  latencyMs: number;
  /** Share of the strokes the simulated worker refuses (0 to 1). */
  dropRate: number;
}

const SEED_AUTHORS = ['pixel_fox', 'mira', 'Kestrel', 'tofu_dev', 'nyx', 'bramble'];

/** A heart, 9 x 8: `#` filled, `.` empty. */
const HEART = ['.##...##.', '####.####', '#########', '#########', '.#######.', '..#####..', '...###...', '....#....'];

export class DemoRealtimeProvider extends MockRealtimeProvider {
  public readonly settings: DemoSettings = { latencyMs: 700, dropRate: 0 };

  constructor() {
    super();
    this.seed();
  }

  /** Like the cloud: the stroke reaches the listeners later, or never when the worker refuses it. */
  public override async publishDraw(batch: DrawnPixel[], author: string): Promise<boolean> {
    if (this.systemState.paused || Math.random() < this.settings.dropRate) return true;
    const jitter = this.settings.latencyMs * (0.75 + Math.random() * 0.5);
    setTimeout(() => {
      if (this.systemState.paused) return;
      for (const p of batch) this.simulateExternalDraw(p.x, p.y, p.color, author);
    }, jitter);
    return true;
  }

  /** Chunks someone is listening to: where the user is looking. */
  public listenedChunks(): Array<{ cx: number; cy: number }> {
    const chunks: Array<{ cx: number; cy: number }> = [];
    for (const id of this.listeners.keys()) {
      const coords = parseChunkId(id);
      if (coords) chunks.push(coords);
    }
    return chunks;
  }

  public setPaused(paused: boolean): void {
    this.setSystemState({ paused, updatedAt: Date.now() });
  }

  public isPaused(): boolean {
    return this.systemState.paused;
  }

  /** `/admin clear`: empties every chunk, then announces it through config/system. */
  public clearCanvas(): void {
    this.chunkState.clear();
    this.setSystemState({ lastClearedAt: Date.now(), updatedAt: Date.now() });
  }

  /** Writes a pixel without notifying: used for the initial artwork, before anyone listens. */
  private put(x: number, y: number, color: string, author: string, timestamp: number): void {
    if (x < 0 || y < 0 || x >= CANVAS_SIZE || y >= CANVAS_SIZE) return;
    const chunkId = `chunk_${Math.floor(x / CHUNK_SIZE)}_${Math.floor(y / CHUNK_SIZE)}`;
    let chunk = this.chunkState.get(chunkId);
    if (!chunk) {
      chunk = {};
      this.chunkState.set(chunkId, chunk);
    }
    chunk[`${x % CHUNK_SIZE},${y % CHUNK_SIZE}`] = { color, author, timestamp };
  }

  private rect(x: number, y: number, w: number, h: number, color: string, author: string, timestamp: number): void {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) this.put(x + dx, y + dy, color, author, timestamp);
  }

  /** Some artwork around the centre (5000, 5000), where the view opens. */
  private seed(): void {
    const now = Date.now();
    const author = (i: number) => SEED_AUTHORS[i % SEED_AUTHORS.length]!;
    const ago = (i: number) => now - (i % 50) * 61_000;

    // A palette strip above the centre.
    const strip = ['#e50000', '#ff8f00', '#ffd635', '#00a368', '#3690ea', '#2450a4', '#811e9f', '#ff99aa'];
    strip.forEach((color, i) => this.rect(4920 + i * 20, 4900, 20, 12, color, author(i), ago(i)));

    // A heart, scaled 8 times, in the middle.
    HEART.forEach((row, y) =>
      [...row].forEach((cell, x) => {
        if (cell === '#') this.rect(4964 + x * 8, 4940 + y * 8, 8, 8, '#e50000', 'mira', ago(3));
      })
    );

    // A framed square and a checkerboard on either side.
    this.rect(4840, 4950, 48, 48, '#000000', 'Kestrel', ago(7));
    this.rect(4844, 4954, 40, 40, '#ffffff', 'Kestrel', ago(7));
    this.rect(4852, 4962, 24, 24, '#3690ea', 'Kestrel', ago(8));
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 6; x++) {
        this.rect(5090 + x * 8, 4950 + y * 8, 8, 8, (x + y) % 2 ? '#000000' : '#ffd635', 'nyx', ago(11));
      }
    }

    // Scattered blocks, as on a canvas already in use.
    let state = 42;
    const random = () => ((state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let i = 0; i < 160; i++) {
      const size = 2 + Math.floor(random() * 9);
      const x = Math.floor(4600 + random() * 800);
      const y = Math.floor(4600 + random() * 800);
      if (x > 4820 && x < 5160 && y > 4880 && y < 5020) continue;
      this.rect(x, y, size, size, strip[Math.floor(random() * strip.length)]!, author(i), ago(i));
    }
  }
}
