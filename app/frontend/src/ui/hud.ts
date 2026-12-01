/**
 * Status read-outs of the HUD: token gauge, brush hint, zoom, listened tiles, pause banner, network
 * badge, pixel counter, and the canvas status card. Only writes text, classes and custom properties:
 * the look is in styles/hud.css and styles/canvas-overlay.css.
 */

import { dom, setVisible } from './dom.js';
import type { CanvasStatus } from '../app/canvas-status.js';

export function renderTokens(available: number, limit: number): void {
  dom.tokensDisplay.textContent = `${Math.floor(available)}/${limit}`;
  const fill = dom.tokenProgressFill;
  if (fill) {
    // Full bar when the bucket is full, otherwise the progress towards the next token.
    const progress = available >= limit ? 1 : available - Math.floor(available);
    fill.style.setProperty('--progress', `${Math.floor(progress * 100)}%`);
    fill.classList.toggle('empty', available < 1);
  }
}

export function renderBrushHint(pixelsPerStroke: number, limit: number): void {
  const hint = dom.brushHint;
  const tooLarge = pixelsPerStroke > limit;
  hint.textContent = tooLarge
    ? `${pixelsPerStroke} px: above your ${limit} budget`
    : `${pixelsPerStroke} pixel${pixelsPerStroke > 1 ? 's' : ''} per click`;
  hint.classList.toggle('warning', tooLarge);
}

export function renderZoom(zoom: number): void {
  dom.zoomDisplay.textContent = `${Math.round(zoom * 100)}%`;
}

export function renderListenedTiles(count: number): void {
  dom.streamStatus.textContent = `${count} tile${count === 1 ? '' : 's'}`;
}

export function renderCoordinates(world: { x: number; y: number } | null): void {
  dom.coordLabel.textContent = world ? `${world.x}, ${world.y}` : '—, —';
}

export function renderPaused(paused: boolean): void {
  setVisible(dom.pauseBanner, paused);
  document.body.classList.toggle('is-paused', paused);
}

export function renderNetwork(online: boolean): void {
  setVisible(dom.networkStatus, !online);
  document.body.classList.toggle('is-offline', !online);
}

export function renderPixelCount(count: number): void {
  if (dom.statPixelsPainted) dom.statPixelsPainted.textContent = `${count.toLocaleString('en-US')} px`;
}

export function renderCanvasStatus(status: CanvasStatus): void {
  if (!dom.canvasOverlay || !dom.canvasOverlayText) return;
  setVisible(dom.canvasOverlay, status.message !== null);
  dom.canvasOverlayText.textContent = status.message ?? '';
  setVisible(dom.canvasOverlayLogin, status.showLogin);
  setVisible(dom.canvasOverlaySpinner, status.showSpinner);
  setVisible(dom.canvasHint, status.showZoomHint);
}

export function renderUser(username: string | null): void {
  setVisible(dom.btnDiscordLogin, username === null);
  setVisible(dom.userDisplay, username !== null);
  dom.userName.textContent = username ?? '';
}
