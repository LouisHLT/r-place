/**
 * The view: owns the viewport (in device pixels, like the canvas backing store), schedules frames,
 * keeps the realtime subscriptions and the URL hash in step with it, and drives the minimap.
 */

import {
  CANVAS_SIZE,
  ViewportState,
  centerAtWorld,
  createDefaultViewport,
  formatUrlHash,
  getVisibleWorldBounds,
  panViewport,
  parseUrlHash,
  screenToWorld,
  zoomAtPoint,
} from '../domain/viewport.js';
import type { CanvasRenderer } from '../render/canvas-renderer.js';
import type { Minimap } from '../render/minimap.js';
import { CHUNK_SIZE, MAX_CHUNK_INDEX, MAX_VIEWPORT_CHUNKS, type RealtimeManager } from '../realtime/realtime-manager.js';

/** Zoom step of the buttons and of the + / - keys. */
export const ZOOM_STEP = 1.25;

function devicePixelRatio(): number {
  return window.devicePixelRatio || 1;
}

export class ViewController {
  private state: ViewportState;
  private frameScheduled = false;
  private minimap: Minimap | null = null;

  /**
   * @param afterFrame runs after each frame, to refresh the HUD read-outs
   */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly renderer: CanvasRenderer,
    private readonly realtime: RealtimeManager,
    private readonly afterFrame: () => void
  ) {
    const dpr = devicePixelRatio();
    this.state = createDefaultViewport(window.innerWidth * dpr, window.innerHeight * dpr);
  }

  public get viewport(): ViewportState {
    return this.state;
  }

  public attachMinimap(minimap: Minimap): void {
    this.minimap = minimap;
  }

  /** Moves the view: updates the listened chunks and draws. `commit` also writes the URL hash. */
  public set(viewport: ViewportState, commit = false): void {
    this.state = viewport;
    this.realtime.updateViewport(viewport);
    this.requestRender();
    if (commit) this.syncUrlHash();
  }

  public pan(dx: number, dy: number): void {
    this.set(panViewport(dx, dy, this.state));
  }

  public zoomAt(screenX: number, screenY: number, factor: number, commit = false): void {
    this.set(zoomAtPoint(screenX, screenY, factor, this.state), commit);
  }

  /** Zooms around the centre of the screen (buttons, keyboard). */
  public zoomCentered(factor: number): void {
    this.zoomAt(this.canvas.width / 2, this.canvas.height / 2, factor, true);
  }

  public centerOn(worldX: number, worldY: number, zoom: number = this.state.zoom): void {
    this.set(centerAtWorld(worldX, worldY, zoom, this.state), true);
  }

  public reset(): void {
    this.set(createDefaultViewport(this.canvas.width, this.canvas.height), true);
  }

  /** World pixel under a point of the screen (device pixels). */
  public worldAt(screenX: number, screenY: number): { x: number; y: number } {
    return screenToWorld(screenX, screenY, this.state);
  }

  /** World pixel at the centre of the screen. */
  public center(): { x: number; y: number } {
    return this.worldAt(this.state.screenWidth / 2, this.state.screenHeight / 2);
  }

  /** Fits the canvas backing store to the window, in device pixels. */
  public resize(): void {
    const dpr = devicePixelRatio();
    this.canvas.width = window.innerWidth * dpr;
    this.canvas.height = window.innerHeight * dpr;
    this.set({ ...this.state, screenWidth: this.canvas.width, screenHeight: this.canvas.height });
  }

  /** Opens the view given by the URL hash (`#x=5000&y=5000&z=1`), if any. */
  public loadFromUrlHash(): void {
    if (!window.location.hash) return;
    const parsed = parseUrlHash(window.location.hash);
    if (parsed) {
      this.set(centerAtWorld(parsed.x ?? CANVAS_SIZE / 2, parsed.y ?? CANVAS_SIZE / 2, parsed.zoom ?? this.state.zoom, this.state));
    }
  }

  public syncUrlHash(): void {
    window.history.replaceState(null, '', formatUrlHash(this.state));
  }

  /** True when more chunks are visible than are listened to (zoomed far out). */
  public isTruncated(): boolean {
    const bounds = getVisibleWorldBounds(this.state);
    const chunk = (value: number) => Math.max(0, Math.min(MAX_CHUNK_INDEX, Math.floor(value / CHUNK_SIZE)));
    const columns = chunk(bounds.maxX) - chunk(bounds.minX) + 1;
    const rows = chunk(bounds.maxY) - chunk(bounds.minY) + 1;
    return columns * rows > MAX_VIEWPORT_CHUNKS;
  }

  /** At most one frame per display refresh, however many moves or snapshots arrive in between. */
  public requestRender(): void {
    if (this.frameScheduled) return;
    this.frameScheduled = true;
    window.requestAnimationFrame(() => {
      this.frameScheduled = false;
      this.renderer.render(this.state);
      this.minimap?.render(this.state, this.renderer);
      this.afterFrame();
    });
  }
}
