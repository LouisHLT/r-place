/**
 * One stroke, from the click to the server:
 * 1. checks: inside the grid, online, signed in, not paused, enough tokens;
 * 2. shown at once as pending (half transparent), tokens spent;
 * 3. posted to the Web Draw Proxy -> Pub/Sub -> worker. A 202 only means "queued": the worker answers
 *    the browser nothing, so the pixel stays pending until a chunk snapshot carries it;
 * 4. refused by the API: removed at once, tokens given back. Never confirmed: removed by `expire`.
 */

import { getBrushPixels, validateBrushStroke, type BrushSize } from '../domain/brush.js';
import { CANVAS_SIZE } from '../domain/viewport.js';
import { drawApiClient } from '../services/api.js';
import type { CanvasRenderer } from '../render/canvas-renderer.js';
import type { RealtimeManager } from '../realtime/realtime-manager.js';
import type { Session } from './session.js';
import type { ToastType } from '../ui/toast.js';

const PIXEL_COUNT_STORAGE_KEY = 'pixel_canvas_user_pixels_drawn';

export interface DrawingContext {
  renderer: CanvasRenderer;
  realtime: RealtimeManager;
  session: Session;
  isPaused(): boolean;
  requestRender(): void;
  toast(message: string, type: ToastType): void;
  /** A stroke was accepted by the proxy (to remember its colour and count its pixels). */
  onSent(color: string, pixelCount: number): void;
}

export function loadPixelCount(): number {
  try {
    return Number(localStorage.getItem(PIXEL_COUNT_STORAGE_KEY) || '0');
  } catch {
    return 0;
  }
}

export function savePixelCount(count: number): void {
  try {
    localStorage.setItem(PIXEL_COUNT_STORAGE_KEY, String(count));
  } catch {
    // Storage blocked: the counter only lasts for this page.
  }
}

export class Drawing {
  constructor(private readonly ctx: DrawingContext) {}

  public async stroke(worldX: number, worldY: number, brush: BrushSize, color: string): Promise<void> {
    const { renderer, realtime, session, toast } = this.ctx;
    if (worldX < 0 || worldX >= CANVAS_SIZE || worldY < 0 || worldY >= CANVAS_SIZE) return;

    const batch = getBrushPixels(worldX, worldY, brush, color);
    if (batch.length === 0) return;

    // Nothing is queued offline: a pixel shown but never sent would vanish on the next reload.
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast('⚠️ You are offline: the pixel was not sent.', 'error');
      return;
    }

    if (!session.isSignedIn()) {
      toast(session.isDiscordLoggedIn() ? 'Connecting your session… try again in a moment.' : 'Sign in with Discord to draw.', 'error');
      return;
    }

    const now = Date.now();
    const validation = validateBrushStroke(
      batch.length,
      session.availableTokens(now),
      session.limit(),
      this.ctx.isPaused(),
      session.secondsUntil(batch.length, now)
    );
    if (!validation.allowed) {
      toast(validation.message || 'Unable to perform action.', 'error');
      return;
    }

    // Only a Discord-linked Firebase session may draw: the gateway verifies this ID token.
    const token = await session.idToken();
    if (!token && drawApiClient.isRemote()) {
      toast('Sign in with Discord to draw.', 'error');
      return;
    }

    const author = session.username();
    session.spend(batch.length, now);
    renderer.addPending(batch, author, now);
    this.ctx.requestRender();

    // Local in-memory provider only (no Firebase): echoes the draw like the worker would.
    void realtime.publishDraw(batch, author);

    const result = await drawApiClient.submitDraw(batch, token ?? undefined);
    if ('error' in result && result.error) {
      renderer.dropPending(batch);
      session.refund(batch.length);
      this.ctx.requestRender();
      toast(result.error, 'error');
      return;
    }
    this.ctx.onSent(color, batch.length);
  }

  /** Removes the pixels the server never applied, and says so. */
  public expire(now: number = Date.now()): void {
    const { renderer, realtime } = this.ctx;
    const before = renderer.getPendingCount();
    const refused = renderer.expirePending(now, (cx, cy) => realtime.isListening(cx, cy));
    if (renderer.getPendingCount() !== before) this.ctx.requestRender();
    if (refused > 0) {
      const reason = this.ctx.isPaused() ? 'the canvas is paused' : 'rate limit reached or server error';
      this.ctx.toast(`${refused} pixel${refused > 1 ? 's were' : ' was'} not applied by the server (${reason}) and removed.`, 'warning');
    }
  }
}
