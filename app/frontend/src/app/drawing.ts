/**
 * One stroke, from the click to the server:
 * 1. checks: inside the grid, online, signed in, not paused, enough tokens;
 * 2. shown at once as pending (half transparent), tokens spent;
 * 3. posted to the Web Draw Proxy -> Pub/Sub -> worker, ONE REQUEST PER PIXEL, all at once: a 9×9
 *    brush is a burst of 81 requests of 1 pixel. A 202 only means "queued": the worker answers the
 *    browser nothing, so the pixel stays pending until a chunk update carries it;
 * 4. a pixel refused by the API: removed at once, its token given back. A pixel the worker's rate
 *    limiter drops (budget spent) is never confirmed: removed by `expire`.
 *
 * The budget is not checked before sending: the server's rate limiter decides, pixel by pixel, so a
 * stroke bigger than the budget is partly applied and the rest is reported as refused.
 */

import { getBrushPixels, validateStrokeStart, type BrushSize } from '../domain/brush.js';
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
      toast('You are offline: the pixel was not sent.', 'error');
      return;
    }

    if (!session.isSignedIn()) {
      toast(session.isDiscordLoggedIn() ? 'Connecting your session… try again in a moment.' : 'Sign in with Discord to draw.', 'error');
      return;
    }

    const now = Date.now();
    const validation = validateStrokeStart(session.limit(), this.ctx.isPaused());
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

    const available = Math.max(0, Math.floor(session.availableTokens(now)));
    if (batch.length > available) {
      toast(
        `Sending ${batch.length} pixels one by one with ${available} left in your budget: the server applies what fits and refuses the rest.`,
        'warning'
      );
    }

    const author = session.username();
    session.spend(Math.min(batch.length, available), now);
    renderer.addPending(batch, author, now);
    this.ctx.requestRender();

    // Local in-memory provider only (no Firebase): echoes the draw like the worker would.
    void realtime.publishDraw(batch, author);

    const { accepted, refused } = await drawApiClient.submitPixels(batch, token ?? undefined);
    if (refused.length > 0) {
      renderer.dropPending(refused.map((r) => r.pixel));
      session.refund(refused.length);
      this.ctx.requestRender();
      const what = refused.length === batch.length ? 'The stroke was refused' : `${refused.length} of ${batch.length} pixels were refused`;
      toast(`${what}: ${refused[0]!.error}`, 'error');
    }
    if (accepted.length > 0) this.ctx.onSent(color, accepted.length);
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
