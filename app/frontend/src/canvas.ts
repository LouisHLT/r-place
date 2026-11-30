/**
 * Canvas Rendering Engine for the 10,000 x 10,000 Grid.
 * Only draws visible tiles/pixels in the viewport (Frustum Culling).
 * Fulfills Issue #80, #82 (C07 §3.4, §3.5).
 */

import { ViewportState, getVisibleWorldBounds, worldToScreen, CANVAS_SIZE } from './viewport.js';
import { DrawnPixel } from './brush.js';

export interface PixelMetadata {
  color: string;
  author: string;
  timestamp: number;
}

export class CanvasRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private readonly pixels: Map<string, PixelMetadata> = new Map();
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

  public getPixelColor(x: number, y: number): string {
    const meta = this.getPixel(x, y);
    return meta ? meta.color : '#ffffff';
  }

  public setPixel(x: number, y: number, color: string, author: string = 'Local User', timestamp: number = Date.now()): void {
    if (x >= 0 && x < CANVAS_SIZE && y >= 0 && y < CANVAS_SIZE) {
      this.pixels.set(`${x},${y}`, { color, author, timestamp });
    }
  }

  public applyBatch(batch: DrawnPixel[], author: string = 'Local User'): void {
    const now = Date.now();
    for (const p of batch) {
      this.setPixel(p.x, p.y, p.color, author, now);
    }
  }

  public getPixel(x: number, y: number): PixelMetadata | undefined {
    return this.pixels.get(`${x},${y}`);
  }

  public getAllPixels(): Map<string, PixelMetadata> {
    return this.pixels;
  }

  public setSelectedPixel(coord: { x: number; y: number } | null): void {
    this.selectedPixel = coord;
  }

  public getSelectedPixel(): { x: number; y: number } | null {
    return this.selectedPixel;
  }

  public clearAll(): void {
    this.pixels.clear();
    this.selectedPixel = null;
  }

  public render(viewport: ViewportState): void {
    const { ctx, canvas } = this;
    const width = canvas.width;
    const height = canvas.height;

    // 1. Clear background
    ctx.fillStyle = '#18181b';
    ctx.fillRect(0, 0, width, height);

    // 2. Draw canvas bounds (10,000 x 10,000 white square)
    const origin = worldToScreen(0, 0, viewport);
    const canvasPxWidth = CANVAS_SIZE * viewport.zoom;
    const canvasPxHeight = CANVAS_SIZE * viewport.zoom;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(origin.screenX, origin.screenY, canvasPxWidth, canvasPxHeight);

    // Border around canvas
    ctx.strokeStyle = '#484852';
    ctx.lineWidth = 1;
    ctx.strokeRect(origin.screenX, origin.screenY, canvasPxWidth, canvasPxHeight);

    // 3. Frustum culling: render only visible pixels
    const bounds = getVisibleWorldBounds(viewport);
    const pixelSize = Math.max(1, viewport.zoom);

    for (const [key, meta] of this.pixels.entries()) {
      const commaIdx = key.indexOf(',');
      const px = Number(key.substring(0, commaIdx));
      const py = Number(key.substring(commaIdx + 1));

      // Frustum check
      if (px >= bounds.minX && px <= bounds.maxX && py >= bounds.minY && py <= bounds.maxY) {
        const screen = worldToScreen(px, py, viewport);
        ctx.fillStyle = meta.color;
        // Ceil size to avoid sub-pixel gaps
        ctx.fillRect(screen.screenX, screen.screenY, Math.ceil(pixelSize), Math.ceil(pixelSize));
      }
    }

    // 4. Grid on top of the pixels, so it stays visible over painted areas too
    if (this.showGridLines) {
      this.renderGridLines(viewport);
    }

    // 5. Draw selected pixel highlight (reticle)
    if (this.selectedPixel) {
      const { x, y } = this.selectedPixel;
      if (x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY) {
        const screen = worldToScreen(x, y, viewport);
        ctx.strokeStyle = '#06b6d4'; // Cyan highlight
        ctx.lineWidth = Math.max(1.5, Math.min(3, viewport.zoom * 0.2));
        ctx.strokeRect(
          screen.screenX - 1,
          screen.screenY - 1,
          Math.ceil(pixelSize) + 2,
          Math.ceil(pixelSize) + 2
        );
      }
    }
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
