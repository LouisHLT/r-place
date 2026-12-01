/**
 * Main Frontend Application Entry Point.
 * Coordinates Viewport, User Input, Palette, Canvas Renderer, Discord Auth,
 * Real-time Listeners, Pixel Inspector, and API Proxy client.
 * Fulfills C07 §3.1–§3.6 (Issues #77, #80, #81, #82, #83, #76).
 */

import {
  createDefaultViewport,
  screenToWorld,
  zoomAtPoint,
  panViewport,
  centerAtWorld,
  parseUrlHash,
  formatUrlHash,
  getVisibleWorldBounds,
  ViewportState,
} from './viewport.js';
import { CanvasRenderer } from './canvas.js';
import { Minimap } from './minimap.js';
import { getBrushPixels, validateBrushStroke, BRUSH_PIXEL_COUNTS, BrushSize } from './brush.js';
import { RealtimeManager, SystemState, MAX_VIEWPORT_CHUNKS, CHUNK_SIZE } from './realtime.js';
import { createRealtimeProvider } from './firestore-provider.js';
import { ensureFirebaseSession, getFirebaseIdToken, isFirebaseEnabled, onFirebaseUserChange } from './firebase.js';
import { authManager, UserProfile } from './auth.js';
import { drawApiClient } from './api.js';
import { formatPixelInspection } from './inspector.js';
import {
  TokenBucket,
  availableTokens,
  bucketFromDoc,
  consumeTokens,
  fullBucket,
  refundTokens,
  secondsUntilAvailable,
} from './tokens.js';

// 16 Standard Palette Colors
const PALETTE_COLORS = [
  '#ffffff', '#d3d3d3', '#808080', '#000000',
  '#ff0000', '#ffa500', '#ffff00', '#00ff00',
  '#008000', '#00ffff', '#0000ff', '#000080',
  '#800080', '#ff00ff', '#ffc0cb', '#8b4513',
];

// App State
let currentColor = '#ff0000';
let currentBrushSize: BrushSize = 1;
let currentTool: 'draw' | 'pan' | 'pipette' | 'inspect' = 'draw';
let isSpacePressed = false;
let isCanvasPaused = false;
let lastClearedAtTimestamp: number | null = null;
let systemStateInitialized = false;

let userPixelsCount = 0;
try {
  userPixelsCount = Number(localStorage.getItem('pixel_canvas_user_pixels_drawn') || '0');
} catch {
  userPixelsCount = 0;
}

// Drawing budget: the worker's bucket (`ratelimits/{userId}`), read live once signed in (tokens.ts).
let bucket: TokenBucket = fullBucket(Date.now());

// Firestore is only readable by a signed-in user: until then, nothing is listened to.
const firebaseEnabled = isFirebaseEnabled();
let firebaseUid: string | null = null;
let stopRateLimitListener: (() => void) | null = null;
let listenerRefused = false;

// DOM Elements
const canvas = document.getElementById('viewport-canvas') as HTMLCanvasElement;
const renderer = new CanvasRenderer(canvas);
// Device pixels, like the canvas backing store (resizeCanvas): the view starts centred on HiDPI too.
const initialDpr = window.devicePixelRatio || 1;
let viewport: ViewportState = createDefaultViewport(window.innerWidth * initialDpr, window.innerHeight * initialDpr);

const coordDisplay = document.getElementById('coord-display') as HTMLElement;
const zoomDisplay = document.getElementById('zoom-display') as HTMLElement;
const btnZoomIn = document.getElementById('btn-zoom-in') as HTMLButtonElement | null;
const btnZoomOut = document.getElementById('btn-zoom-out') as HTMLButtonElement | null;
const streamStatus = document.getElementById('stream-status') as HTMLElement;
const tokensDisplay = document.getElementById('tokens-display') as HTMLElement;
const toastContainer = document.getElementById('toast-container') as HTMLElement;
const pauseBanner = document.getElementById('pause-banner') as HTMLElement;
const brushHint = document.getElementById('brush-hint') as HTMLElement;
const paletteContainer = document.getElementById('palette-grid') as HTMLElement;
const palettePopover = document.getElementById('palette-popover') as HTMLElement | null;
const btnTogglePalette = document.getElementById('btn-toggle-palette') as HTMLButtonElement | null;
const btnClosePalette = document.getElementById('btn-close-palette') as HTMLButtonElement | null;
const activeColorIndicator = document.getElementById('active-color-indicator') as HTMLElement | null;
const customColorInput = document.getElementById('custom-color') as HTMLInputElement;
const colorHexLabel = document.getElementById('color-hex-label') as HTMLElement;
const toolDrawBtn = document.getElementById('tool-draw') as HTMLButtonElement;
const toolPanBtn = document.getElementById('tool-pan') as HTMLButtonElement;
const toolPipetteBtn = document.getElementById('tool-pipette') as HTMLButtonElement | null;
const toolInspectBtn = document.getElementById('tool-inspect') as HTMLButtonElement | null;
const btnToggleGrid = document.getElementById('btn-toggle-grid') as HTMLButtonElement | null;
const btnQuickEraser = document.getElementById('btn-quick-eraser') as HTMLButtonElement | null;
const recentPaletteGrid = document.getElementById('recent-palette-grid') as HTMLElement | null;
const statPixelsPainted = document.getElementById('stat-pixels-painted') as HTMLElement | null;
const networkStatus = document.getElementById('network-status') as HTMLElement | null;
const resetViewBtn = document.getElementById('btn-reset-view') as HTMLButtonElement;
const exportViewBtn = document.getElementById('btn-export-view') as HTMLButtonElement | null;

// Shortcuts Modal Elements
const btnShortcuts = document.getElementById('btn-shortcuts') as HTMLButtonElement | null;
const modalShortcuts = document.getElementById('modal-shortcuts') as HTMLElement | null;
const btnCloseShortcuts = document.getElementById('btn-close-shortcuts') as HTMLButtonElement | null;
const btnOkShortcuts = document.getElementById('btn-ok-shortcuts') as HTMLButtonElement | null;

// Minimap DOM Elements
const minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement | null;
const minimapBody = document.getElementById('minimap-body') as HTMLElement | null;
const btnToggleMinimap = document.getElementById('btn-toggle-minimap') as HTMLButtonElement | null;

// Token progress fill
const tokenProgressFill = document.getElementById('token-progress-fill') as HTMLElement | null;

// Go-To Coordinates Modal Elements
const btnGoto = document.getElementById('btn-goto') as HTMLButtonElement | null;
const modalGoto = document.getElementById('modal-goto') as HTMLElement | null;
const btnCloseGoto = document.getElementById('btn-close-goto') as HTMLButtonElement | null;
const btnCancelGoto = document.getElementById('btn-cancel-goto') as HTMLButtonElement | null;
const btnConfirmGoto = document.getElementById('btn-confirm-goto') as HTMLButtonElement | null;
const inputGotoX = document.getElementById('goto-x') as HTMLInputElement | null;
const inputGotoY = document.getElementById('goto-y') as HTMLInputElement | null;
const inputGotoZoom = document.getElementById('goto-zoom') as HTMLInputElement | null;

// Auth DOM Elements
const btnDiscordLogin = document.getElementById('btn-discord-login') as HTMLButtonElement;
const userDisplay = document.getElementById('user-display') as HTMLElement;
const userName = document.getElementById('user-name') as HTMLElement;
const btnLogout = document.getElementById('btn-logout') as HTMLButtonElement;

// Canvas state overlay (sign-in, loading) and zoom hint
const canvasOverlay = document.getElementById('canvas-overlay') as HTMLElement | null;
const canvasOverlayText = document.getElementById('canvas-overlay-text') as HTMLElement | null;
const canvasOverlayLogin = document.getElementById('canvas-overlay-login') as HTMLButtonElement | null;
const canvasOverlaySpinner = document.getElementById('canvas-overlay-spinner') as HTMLElement | null;
const canvasHint = document.getElementById('canvas-hint') as HTMLElement | null;

// Inspector elements
const inspectSwatch = document.getElementById('inspect-swatch') as HTMLElement | null;
const inspectCoords = document.getElementById('inspect-coords') as HTMLElement;
const inspectAuthor = document.getElementById('inspect-author') as HTMLElement;
const inspectTime = document.getElementById('inspect-time') as HTMLElement;
const inspectColor = document.getElementById('inspect-color') as HTMLElement;
const btnClearInspect = document.getElementById('btn-clear-inspect') as HTMLButtonElement;
const inspectorPanel = document.getElementById('inspector') as HTMLElement | null;

// Real-time Provider & Manager (Zero polling, strictly event-driven)
const realtimeProvider = createRealtimeProvider();
const realtimeManager = new RealtimeManager(
  realtimeProvider,
  renderer,
  () => requestRender(),
  (count) => {
    if (streamStatus) {
      streamStatus.textContent = `⚡ ${count} tiles`;
    }
  }
);

// Signed out, the rules refuse every read: open the listeners only once Firebase has a user.
if (firebaseEnabled) {
  realtimeManager.stop();
}

realtimeManager.onListenerError((error) => {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'permission-denied' && !listenerRefused) {
    listenerRefused = true;
    updateCanvasOverlay();
  }
});

// Subscribe to global system state (pause / resume / admin clear)
realtimeManager.subscribeSystemState((state: SystemState) => {
  if (typeof state.epoch === 'number') {
    realtimeManager.setEpoch(state.epoch);
  }

  // Toast only on a change, not on every update of config/system.
  const wasPaused = isCanvasPaused;
  isCanvasPaused = state.paused;
  if (pauseBanner) {
    pauseBanner.classList.toggle('hidden', !isCanvasPaused);
  }
  if (isCanvasPaused && !wasPaused) {
    showToast('⏸️ Canvas is paused: edits are temporarily suspended.', 'error');
  } else if (!isCanvasPaused && wasPaused && systemStateInitialized) {
    showToast('▶️ Drawing is allowed again.', 'success');
  }

  // Handle global grid reset (/admin clear): on initial load, record the last clear date without wiping the canvas.
  if (!systemStateInitialized) {
    systemStateInitialized = true;
    lastClearedAtTimestamp = state.lastClearedAt ?? null;
    return;
  }

  if (state.lastClearedAt && state.lastClearedAt !== lastClearedAtTimestamp) {
    lastClearedAtTimestamp = state.lastClearedAt;
    renderer.clearAll();
    clearInspect();
    requestRender();
    showToast('🧹 Canvas has been cleared by an administrator.', 'info');
  }
});

// The Firestore rules only serve signed-in users. Open the listeners as soon as Firebase has a user
// (login, or session restored on reload), close them and forget the canvas on sign-out.
onFirebaseUserChange((uid) => {
  firebaseUid = uid;
  listenerRefused = false;
  stopRateLimitListener?.();
  stopRateLimitListener = null;
  bucket = fullBucket(Date.now());

  if (uid) {
    realtimeManager.restart(viewport);
    const discordId = /^discord:(\d+)$/.exec(uid)?.[1];
    if (discordId) {
      stopRateLimitListener = realtimeManager.subscribeRateLimit(discordId, (doc) => {
        bucket = bucketFromDoc(doc, Date.now());
        updateTokensDisplay();
        updateBrushHint();
      });
    }
  } else {
    realtimeManager.stop();
    renderer.reset();
    systemStateInitialized = false;
    clearInspect();
  }
  updateTokensDisplay();
  updateCanvasOverlay();
  requestRender();
});

// Minimap Radar Initialization
let minimap: Minimap | null = null;
if (minimapCanvas) {
  try {
    minimap = new Minimap(minimapCanvas, {
      size: 140,
      onNavigate: (worldX, worldY) => {
        viewport = centerAtWorld(worldX, worldY, viewport.zoom, viewport);
        realtimeManager.updateViewport(viewport);
        requestRender();
        syncUrlHash();
      },
    });
  } catch (err) {
    console.warn('Minimap initialization skipped:', err);
  }
}

if (btnToggleMinimap && minimapBody) {
  btnToggleMinimap.addEventListener('click', () => {
    const isCollapsed = minimapBody.classList.toggle('collapsed');
    btnToggleMinimap.textContent = isCollapsed ? '▸' : '▾';
  });
}

function syncUrlHash(): void {
  if (typeof window === 'undefined') return;
  const hash = formatUrlHash(viewport);
  window.history.replaceState(null, '', hash);
}

function updateTokensDisplay(): void {
  const available = availableTokens(bucket, Date.now());
  if (tokensDisplay) {
    tokensDisplay.textContent = `🪙 ${Math.floor(available)}/${bucket.limit}`;
  }
  if (tokenProgressFill) {
    // Full bar when the bucket is full, otherwise the progress towards the next token.
    const progress = available >= bucket.limit ? 1 : available - Math.floor(available);
    tokenProgressFill.style.width = `${Math.floor(progress * 100)}%`;
    tokenProgressFill.classList.toggle('empty', available < 1);
  }
}

/**
 * What the canvas area shows on top of the grid:
 * - signed out (real Firestore only): the canvas cannot be read, ask to sign in;
 * - signed in but Firebase session not ready yet: "connecting";
 * - listeners refused: the session is no longer accepted, ask to sign in again;
 * - nothing of the visible area loaded yet: "loading" (grey chunks are areas still loading);
 * - zoomed out beyond the listened area: a hint to zoom in.
 */
function updateCanvasOverlay(): void {
  if (!canvasOverlay || !canvasOverlayText) return;

  let message: string | null = null;
  let showLogin = false;
  let showSpinner = false;

  if (firebaseEnabled && !firebaseUid) {
    if (authManager.isAuthenticated()) {
      message = 'Connecting your session…';
      showSpinner = true;
    } else {
      message = 'Sign in with Discord to see the canvas live and paint on it.';
      showLogin = true;
    }
  } else if (listenerRefused) {
    message = 'The canvas could not be read: your session is no longer accepted. Sign in again.';
    showLogin = true;
  } else if (realtimeManager.isActive()) {
    const listened = realtimeManager.getActiveSubscriptionCount();
    if (listened > 0 && realtimeManager.getLoadingChunkCount() === listened) {
      message = 'Loading the canvas…';
      showSpinner = true;
    }
  }

  canvasOverlay.classList.toggle('hidden', message === null);
  canvasOverlayText.textContent = message ?? '';
  canvasOverlayLogin?.classList.toggle('hidden', !showLogin);
  canvasOverlaySpinner?.classList.toggle('hidden', !showSpinner);

  if (canvasHint) {
    canvasHint.classList.toggle('hidden', message !== null || !isViewportTruncated());
  }
}

/** True when more chunks are visible than are listened to (zoomed far out). */
function isViewportTruncated(): boolean {
  const bounds = getVisibleWorldBounds(viewport);
  const clampChunk = (value: number) => Math.max(0, Math.min(156, Math.floor(value / CHUNK_SIZE)));
  const columns = clampChunk(bounds.maxX) - clampChunk(bounds.minX) + 1;
  const rows = clampChunk(bounds.maxY) - clampChunk(bounds.minY) + 1;
  return columns * rows > MAX_VIEWPORT_CHUNKS;
}

const activeToastTimers = new Map<HTMLElement, number>();

function triggerTokenBatteryAlert(): void {
  const container = document.querySelector('.tokens-container');
  if (container) {
    container.classList.remove('tokens-alert');
    void (container as HTMLElement).offsetWidth;
    container.classList.add('tokens-alert');
  }
}

function showToast(message: string, type: 'info' | 'error' | 'success' | 'warning' = 'info'): void {
  if (!toastContainer) return;

  // If this is an error, deduplicate with any existing error toast so we never stack errors
  if (type === 'error') {
    const existingErrorToast = toastContainer.querySelector('.toast-error') as HTMLElement | null;
    if (existingErrorToast) {
      existingErrorToast.textContent = message;

      // Re-trigger the red blink animation
      existingErrorToast.classList.remove('toast-blink-red');
      void existingErrorToast.offsetWidth; // Force reflow
      existingErrorToast.classList.add('toast-blink-red');

      // Trigger token battery alert pulse in HUD
      triggerTokenBatteryAlert();

      // Reset auto-dismiss timer
      const oldTimer = activeToastTimers.get(existingErrorToast);
      if (oldTimer !== undefined) clearTimeout(oldTimer);

      const newTimer = window.setTimeout(() => {
        existingErrorToast.remove();
        activeToastTimers.delete(existingErrorToast);
      }, 3500);
      activeToastTimers.set(existingErrorToast, newTimer);
      return;
    }
  }

  // Deduplicate exact same message if already showing
  const existingSameToast = Array.from(toastContainer.querySelectorAll('.toast')).find(
    (el) => el.textContent === message && el.classList.contains(`toast-${type}`)
  ) as HTMLElement | undefined;

  if (existingSameToast) {
    if (type === 'error') {
      existingSameToast.classList.remove('toast-blink-red');
      void existingSameToast.offsetWidth;
      existingSameToast.classList.add('toast-blink-red');
      triggerTokenBatteryAlert();
    }
    const oldTimer = activeToastTimers.get(existingSameToast);
    if (oldTimer !== undefined) clearTimeout(oldTimer);

    const newTimer = window.setTimeout(() => {
      existingSameToast.remove();
      activeToastTimers.delete(existingSameToast);
    }, 3500);
    activeToastTimers.set(existingSameToast, newTimer);
    return;
  }

  // Create new toast element
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;

  if (type === 'error') {
    toast.classList.add('toast-blink-red');
    triggerTokenBatteryAlert();
  }

  toastContainer.appendChild(toast);

  const timer = window.setTimeout(() => {
    toast.remove();
    activeToastTimers.delete(toast);
  }, 3500);
  activeToastTimers.set(toast, timer);
}

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  viewport.screenWidth = canvas.width;
  viewport.screenHeight = canvas.height;
  realtimeManager.updateViewport(viewport);
  requestRender();
}

// At most one frame per display refresh, however many pointer moves or snapshots arrive in between.
let renderScheduled = false;

function requestRender(): void {
  if (renderScheduled) return;
  renderScheduled = true;
  window.requestAnimationFrame(() => {
    renderScheduled = false;
    renderNow();
  });
}

function renderNow(): void {
  renderer.render(viewport);
  if (minimap) {
    minimap.render(viewport, renderer);
  }
  zoomDisplay.textContent = `${Math.round(viewport.zoom * 100)}%`;
  updateTokensDisplay();
  updateCanvasOverlay();
}

// Build Palette UI & Recent Colors
const MAX_RECENT_COLORS = 6;

function loadRecentColors(): string[] {
  try {
    const raw = localStorage.getItem('pixel_canvas_recent_colors');
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((c) => typeof c === 'string' && c.startsWith('#')) : [];
  } catch {
    return [];
  }
}

let recentColors = loadRecentColors();

function addRecentColor(hex: string): void {
  const normalized = hex.toLowerCase();
  recentColors = [normalized, ...recentColors.filter((c) => c.toLowerCase() !== normalized)].slice(0, MAX_RECENT_COLORS);
  try {
    localStorage.setItem('pixel_canvas_recent_colors', JSON.stringify(recentColors));
  } catch {
    // Ignore storage quota errors
  }
  renderRecentColors();
}

function renderRecentColors(): void {
  if (!recentPaletteGrid) return;
  recentPaletteGrid.innerHTML = '';
  for (const hex of recentColors) {
    const swatch = document.createElement('div');
    swatch.className = 'recent-color-swatch';
    swatch.style.backgroundColor = hex;
    swatch.title = `Recent color: ${hex}`;
    if (hex.toLowerCase() === currentColor.toLowerCase()) {
      swatch.classList.add('selected');
    }
    swatch.addEventListener('click', () => {
      selectColor(hex);
      setTool('draw');
    });
    recentPaletteGrid.appendChild(swatch);
  }
}

function initPalette(): void {
  paletteContainer.innerHTML = '';
  PALETTE_COLORS.forEach((hex) => {
    const swatch = document.createElement('div');
    swatch.className = 'palette-color';
    swatch.style.backgroundColor = hex;
    if (hex === currentColor) swatch.classList.add('selected');

    swatch.addEventListener('click', () => {
      selectColor(hex);
      addRecentColor(hex);
    });

    paletteContainer.appendChild(swatch);
  });
  if (activeColorIndicator) {
    activeColorIndicator.style.backgroundColor = currentColor;
  }
  renderRecentColors();
}

function selectColor(hex: string): void {
  currentColor = hex;
  customColorInput.value = hex;
  colorHexLabel.textContent = hex;

  if (activeColorIndicator) {
    activeColorIndicator.style.backgroundColor = hex;
  }

  document.querySelectorAll('.palette-color').forEach((el) => {
    const div = el as HTMLElement;
    if (div.style.backgroundColor === hex || rgbToHex(div.style.backgroundColor) === hex) {
      div.classList.add('selected');
    } else {
      div.classList.remove('selected');
    }
  });

  document.querySelectorAll('.recent-color-swatch').forEach((el) => {
    const div = el as HTMLElement;
    if (div.style.backgroundColor === hex || rgbToHex(div.style.backgroundColor) === hex) {
      div.classList.add('selected');
    } else {
      div.classList.remove('selected');
    }
  });
}

customColorInput.addEventListener('change', () => {
  selectColor(customColorInput.value);
  addRecentColor(customColorInput.value);
});

function rgbToHex(rgbStr: string): string {
  const match = rgbStr.match(/\d+/g);
  if (!match || match.length < 3) return rgbStr;
  const [r, g, b] = match.map(Number);
  return '#' + ((1 << 24) + (r! << 16) + (g! << 8) + b!).toString(16).slice(1);
}

function updateBrushHint(): void {
  if (!brushHint) return;
  const count = BRUSH_PIXEL_COUNTS[currentBrushSize] || 1;
  if (count > bucket.limit) {
    brushHint.textContent = `${count} pixels / stroke ⚠️ (Exceeds max capacity of ${bucket.limit})`;
    brushHint.classList.add('warning');
  } else {
    brushHint.textContent = `${count} pixel${count > 1 ? 's' : ''} / stroke (${count} token${count > 1 ? 's' : ''})`;
    brushHint.classList.remove('warning');
  }
}

// Brush selectors
document.querySelectorAll('.btn-brush').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    document.querySelectorAll('.btn-brush').forEach((b) => b.classList.remove('active'));
    const target = e.currentTarget as HTMLElement;
    target.classList.add('active');
    currentBrushSize = Number(target.dataset.size || '1') as BrushSize;
    updateBrushHint();
  });
});

// Tools switch & management
function setTool(tool: 'draw' | 'pan' | 'pipette' | 'inspect'): void {
  currentTool = tool;
  toolDrawBtn.classList.toggle('active', tool === 'draw');
  toolPanBtn.classList.toggle('active', tool === 'pan');
  toolPipetteBtn?.classList.toggle('active', tool === 'pipette');
  toolInspectBtn?.classList.toggle('active', tool === 'inspect');

  canvas.style.cursor = toolCursor();
}

// The active button already shows the tool: no toast on a tool switch.
toolDrawBtn.addEventListener('click', () => setTool('draw'));
toolPanBtn.addEventListener('click', () => setTool('pan'));
toolPipetteBtn?.addEventListener('click', () => setTool('pipette'));
toolInspectBtn?.addEventListener('click', () => setTool('inspect'));

// Palette Popover Toggle & Close
if (btnTogglePalette && palettePopover) {
  btnTogglePalette.addEventListener('click', (e) => {
    e.stopPropagation();
    palettePopover.classList.toggle('hidden');
  });
}

if (btnClosePalette && palettePopover) {
  btnClosePalette.addEventListener('click', () => {
    palettePopover.classList.add('hidden');
  });
}

document.addEventListener('click', (e) => {
  if (palettePopover && !palettePopover.classList.contains('hidden')) {
    const target = e.target as HTMLElement;
    if (!palettePopover.contains(target) && !btnTogglePalette?.contains(target)) {
      palettePopover.classList.add('hidden');
    }
  }
});

// Zoom In & Out Buttons
if (btnZoomIn) {
  btnZoomIn.addEventListener('click', () => {
    viewport = zoomAtPoint(canvas.width / 2, canvas.height / 2, 1.25, viewport);
    realtimeManager.updateViewport(viewport);
    requestRender();
    syncUrlHash();
  });
}

if (btnZoomOut) {
  btnZoomOut.addEventListener('click', () => {
    viewport = zoomAtPoint(canvas.width / 2, canvas.height / 2, 0.8, viewport);
    realtimeManager.updateViewport(viewport);
    requestRender();
    syncUrlHash();
  });
}

// Gridlines toggle
btnToggleGrid?.addEventListener('click', () => {
  const newEnabled = !renderer.isGridLinesEnabled();
  renderer.setShowGridLines(newEnabled);
  // Only the label: replacing the button's text would drop its icon.
  const label = btnToggleGrid.querySelector('.btn-text');
  if (label) label.textContent = `Grid: ${newEnabled ? 'ON' : 'OFF'}`;
  btnToggleGrid.classList.toggle('active', newEnabled);
  requestRender();
});

// Quick Eraser (White)
btnQuickEraser?.addEventListener('click', () => {
  selectColor('#ffffff');
  setTool('draw');
});

resetViewBtn.addEventListener('click', () => {
  viewport = createDefaultViewport(canvas.width, canvas.height);
  realtimeManager.updateViewport(viewport);
  requestRender();
  syncUrlHash();
});

if (exportViewBtn) {
  exportViewBtn.addEventListener('click', () => {
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.download = `pixel-canvas-export-${Date.now()}.png`;
      link.href = dataUrl;
      link.click();
      showToast('📷 Viewport exported successfully as PNG!', 'success');
    } catch {
      showToast('Failed to export image.', 'error');
    }
  });
}

// Go-To Coordinates Modal Handlers
function openGotoModal(): void {
  if (!modalGoto) return;
  const center = screenToWorld(viewport.screenWidth / 2, viewport.screenHeight / 2, viewport);
  if (inputGotoX) inputGotoX.value = String(Math.max(0, Math.min(9999, center.x)));
  if (inputGotoY) inputGotoY.value = String(Math.max(0, Math.min(9999, center.y)));
  if (inputGotoZoom) inputGotoZoom.value = String(Math.round(viewport.zoom * 100));
  modalGoto.classList.remove('hidden');
  inputGotoX?.focus();
}

function closeGotoModal(): void {
  modalGoto?.classList.add('hidden');
}

function executeGoto(): void {
  const x = Number(inputGotoX?.value || '5000');
  const y = Number(inputGotoY?.value || '5000');
  const zoomPct = Number(inputGotoZoom?.value || '100');
  const targetZoom = Math.max(0.05, Math.min(50, zoomPct / 100));

  viewport = centerAtWorld(x, y, targetZoom, viewport);
  realtimeManager.updateViewport(viewport);
  requestRender();
  syncUrlHash();
  closeGotoModal();
  showToast(`📍 View centered on (${Math.round(x)}, ${Math.round(y)})`, 'info');
}

// Quick Preset Chips in Goto Modal
document.querySelectorAll('.preset-chip').forEach((chip) => {
  chip.addEventListener('click', (e) => {
    const target = e.currentTarget as HTMLElement;
    const x = target.dataset.x;
    const y = target.dataset.y;
    if (x && inputGotoX) inputGotoX.value = x;
    if (y && inputGotoY) inputGotoY.value = y;
  });
});

if (btnGoto) {
  btnGoto.addEventListener('click', openGotoModal);
}

if (coordDisplay) {
  coordDisplay.addEventListener('click', openGotoModal);
}

if (btnCloseGoto) {
  btnCloseGoto.addEventListener('click', closeGotoModal);
}

if (btnCancelGoto) {
  btnCancelGoto.addEventListener('click', closeGotoModal);
}

if (btnConfirmGoto) {
  btnConfirmGoto.addEventListener('click', executeGoto);
}

modalGoto?.addEventListener('click', (e) => {
  if (e.target === modalGoto) {
    closeGotoModal();
  }
});

modalGoto?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    executeGoto();
  } else if (e.key === 'Escape') {
    closeGotoModal();
  }
});

// Shortcuts Modal Handlers
function openShortcutsModal(): void {
  modalShortcuts?.classList.remove('hidden');
}

function closeShortcutsModal(): void {
  modalShortcuts?.classList.add('hidden');
}

if (btnShortcuts) {
  btnShortcuts.addEventListener('click', openShortcutsModal);
}

if (btnCloseShortcuts) {
  btnCloseShortcuts.addEventListener('click', closeShortcutsModal);
}

if (btnOkShortcuts) {
  btnOkShortcuts.addEventListener('click', closeShortcutsModal);
}

modalShortcuts?.addEventListener('click', (e) => {
  if (e.target === modalShortcuts) {
    closeShortcutsModal();
  }
});

// Discord Auth Event Listeners
authManager.onAuthStateChanged((user: UserProfile | null) => {
  if (user) {
    btnDiscordLogin.classList.add('hidden');
    userDisplay.classList.remove('hidden');
    userName.textContent = user.username;
    // No toast here: this also runs when the session is restored on every reload.
    void ensureFirebaseSession(user.id, authManager.getSessionToken()).then((ok) => {
      if (!ok && authManager.getCurrentUser()?.id === user.id) {
        // The saved Firebase session is gone and the login token has expired: sign in again.
        authManager.logout();
        showToast('Your session has expired: sign in with Discord again.', 'warning');
      }
    });
  } else {
    btnDiscordLogin.classList.remove('hidden');
    userDisplay.classList.add('hidden');
    userName.textContent = '';
  }
  updateCanvasOverlay();
});

function startDiscordLogin(): void {
  // Real Discord OAuth2 when the app ID is configured at build time; simulated login in local dev only.
  const discordClientId = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_DISCORD_CLIENT_ID;
  authManager.loginWithDiscord(discordClientId || undefined);
}

btnDiscordLogin.addEventListener('click', startDiscordLogin);
canvasOverlayLogin?.addEventListener('click', () => {
  if (authManager.isAuthenticated()) authManager.logout();
  startDiscordLogin();
});

btnLogout.addEventListener('click', () => {
  authManager.logout();
  showToast('Logged out', 'info');
});

// Check for OAuth return parameters (?code=...&state=...)
if (typeof window !== 'undefined' && window.location.search) {
  const urlParams = new URLSearchParams(window.location.search);
  const authCode = urlParams.get('code');
  const authState = urlParams.get('state');
  if (authCode && authState) {
    window.history.replaceState({}, document.title, window.location.pathname);
    void authManager.handleOAuthReturn(authCode, authState).then((res) => {
      if (res.success) {
        showToast('Discord login successful!', 'success');
      } else {
        showToast(`Discord login failed: ${res.error || 'Error'}`, 'error');
      }
    });
  }
}

// Canvas Interaction Listeners
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dpr = window.devicePixelRatio || 1;
  // Proportional to the scroll distance: a mouse notch zooms about 1.25x, a trackpad zooms smoothly
  // instead of jumping 1.25x on each of its many small events.
  const deltaPx = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  const factor = Math.max(0.5, Math.min(2, Math.exp(-deltaPx * 0.0022)));
  viewport = zoomAtPoint(e.clientX * dpr, e.clientY * dpr, factor, viewport);
  realtimeManager.updateViewport(viewport);
  requestRender();
  syncUrlHash();
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
    return;
  }

  if (e.code === 'Space' && !isSpacePressed) {
    isSpacePressed = true;
    canvas.style.cursor = 'grab';
  } else if (e.key === 'b' || e.key === 'B') {
    setTool('draw');
  } else if (e.key === 'v' || e.key === 'V') {
    setTool('inspect');
  } else if (e.key === 'h' || e.key === 'H') {
    setTool('pan');
  } else if (e.key === 'i' || e.key === 'I') {
    setTool('pipette');
  } else if (e.key === 'e' || e.key === 'E') {
    btnQuickEraser?.click();
  } else if (e.key === 'g' || e.key === 'G') {
    btnToggleGrid?.click();
  } else if (e.key === 'j' || e.key === 'J') {
    openGotoModal();
  } else if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
    openShortcutsModal();
  } else if (['1', '2', '3', '4'].includes(e.key)) {
    const sizeMap: Record<string, BrushSize> = { '1': 1, '2': 3, '3': 5, '4': 9 };
    const size = sizeMap[e.key];
    if (size) {
      currentBrushSize = size;
      document.querySelectorAll('.btn-brush').forEach((btn) => {
        const el = btn as HTMLElement;
        if (el.dataset.size === String(size)) {
          el.classList.add('active');
        } else {
          el.classList.remove('active');
        }
      });
      updateBrushHint();
    }
  } else if (e.key === '+' || e.key === '=') {
    viewport = zoomAtPoint(canvas.width / 2, canvas.height / 2, 1.25, viewport);
    realtimeManager.updateViewport(viewport);
    requestRender();
    syncUrlHash();
  } else if (e.key === '-' || e.key === '_') {
    viewport = zoomAtPoint(canvas.width / 2, canvas.height / 2, 0.8, viewport);
    realtimeManager.updateViewport(viewport);
    requestRender();
    syncUrlHash();
  } else if (e.key === '0' || e.key === 'c' || e.key === 'C') {
    viewport = createDefaultViewport(canvas.width, canvas.height);
    realtimeManager.updateViewport(viewport);
    requestRender();
    syncUrlHash();
  } else if (e.key === 'Escape') {
    if (modalGoto && !modalGoto.classList.contains('hidden')) {
      closeGotoModal();
    } else if (modalShortcuts && !modalShortcuts.classList.contains('hidden')) {
      closeShortcutsModal();
    } else if (palettePopover && !palettePopover.classList.contains('hidden')) {
      palettePopover.classList.add('hidden');
    } else {
      clearInspect();
    }
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    isSpacePressed = false;
    canvas.style.cursor = toolCursor();
  }
});

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

// Unified pointer input (mouse, pen and touch), the same on desktop and on a phone:
// - a click or a tap without movement applies the current tool (draw, inspect, pick);
// - a drag pans the view whatever the tool, so drawing and moving never need a mode switch;
// - two fingers pinch to zoom and pan together;
// - right click inspects, middle click or Space + drag pans.
// Drawing on release (not on press) is what makes a drag or a pinch never draw by accident.
const DRAG_THRESHOLD_CSS_PX = 6;
const activePointers = new Map<number, { x: number; y: number }>(); // device pixels
interface PointerGesture {
  startClientX: number;
  startClientY: number;
  moved: boolean;
  button: number;
  altKey: boolean;
  panOnly: boolean;
}
let gesture: PointerGesture | null = null;
let pinchDistance = 0;
let pinchMidpoint = { x: 0, y: 0 };

function devicePoint(e: PointerEvent): { x: number; y: number } {
  const dpr = window.devicePixelRatio || 1;
  return { x: e.clientX * dpr, y: e.clientY * dpr };
}

function pinchMetrics(): { distance: number; midpoint: { x: number; y: number } } {
  const [a, b] = Array.from(activePointers.values()) as [{ x: number; y: number }, { x: number; y: number }];
  return {
    distance: Math.hypot(b.x - a.x, b.y - a.y),
    midpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  };
}

function isInsideGrid(x: number, y: number): boolean {
  return x >= 0 && x < 10000 && y >= 0 && y < 10000;
}

function toolCursor(): string {
  if (isSpacePressed || currentTool === 'pan') return 'grab';
  if (currentTool === 'pipette') return 'copy';
  if (currentTool === 'inspect') return 'help';
  return 'crosshair';
}

function updateCoordDisplay(screenX: number, screenY: number): void {
  const world = screenToWorld(screenX, screenY, viewport);
  coordDisplay.textContent = isInsideGrid(world.x, world.y) ? `X: ${world.x} , Y: ${world.y}` : 'X: — , Y: —';
}

/** What a click or a tap does, at the end of a pointer that did not move. */
function applyToolAt(screenX: number, screenY: number, button: number, altKey: boolean): void {
  const world = screenToWorld(screenX, screenY, viewport);
  if (!isInsideGrid(world.x, world.y)) return;

  if (button === 2 || currentTool === 'inspect') {
    inspectPixel(world.x, world.y);
    return;
  }
  if (currentTool === 'pipette' || altKey) {
    const pickedColor = renderer.getPixelColor(world.x, world.y);
    selectColor(pickedColor);
    addRecentColor(pickedColor);
    setTool('draw');
    showToast(`💉 Color picked: ${pickedColor}`, 'info');
    return;
  }
  if (currentTool === 'draw') {
    void handleDraw(screenX, screenY);
  }
}

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  activePointers.set(e.pointerId, devicePoint(e));

  if (activePointers.size === 2) {
    // A second finger turns the gesture into a pinch: the first finger will not draw.
    gesture = null;
    const metrics = pinchMetrics();
    pinchDistance = metrics.distance;
    pinchMidpoint = metrics.midpoint;
    return;
  }
  if (activePointers.size > 2) return;

  const panOnly = isSpacePressed || currentTool === 'pan' || e.button === 1;
  gesture = {
    startClientX: e.clientX,
    startClientY: e.clientY,
    moved: false,
    button: e.button,
    altKey: e.altKey,
    panOnly,
  };
  if (panOnly) canvas.style.cursor = 'grabbing';
});

canvas.addEventListener('pointermove', (e) => {
  const point = devicePoint(e);
  if (e.pointerType === 'mouse') updateCoordDisplay(point.x, point.y);

  const previous = activePointers.get(e.pointerId);
  if (!previous) return;
  activePointers.set(e.pointerId, point);

  if (activePointers.size === 2) {
    const { distance, midpoint } = pinchMetrics();
    if (pinchDistance > 0 && distance > 0) {
      viewport = zoomAtPoint(midpoint.x, midpoint.y, distance / pinchDistance, viewport);
    }
    viewport = panViewport(midpoint.x - pinchMidpoint.x, midpoint.y - pinchMidpoint.y, viewport);
    pinchDistance = distance;
    pinchMidpoint = midpoint;
    realtimeManager.updateViewport(viewport);
    requestRender();
    return;
  }

  if (!gesture || gesture.button === 2) return;
  if (!gesture.moved) {
    const travelled = Math.hypot(e.clientX - gesture.startClientX, e.clientY - gesture.startClientY);
    if (travelled < DRAG_THRESHOLD_CSS_PX) return;
    gesture.moved = true;
    canvas.style.cursor = 'grabbing';
  }
  viewport = panViewport(point.x - previous.x, point.y - previous.y, viewport);
  realtimeManager.updateViewport(viewport);
  requestRender();
});

function endPointer(e: PointerEvent, cancelled: boolean): void {
  if (!activePointers.has(e.pointerId)) return;
  const point = devicePoint(e);
  activePointers.delete(e.pointerId);

  if (gesture && !cancelled && !gesture.moved && !gesture.panOnly && activePointers.size === 0) {
    applyToolAt(point.x, point.y, gesture.button, gesture.altKey);
  }

  if (activePointers.size === 1) {
    // End of a pinch: the finger left on the screen keeps panning, it never draws.
    gesture = { startClientX: 0, startClientY: 0, moved: true, button: 0, altKey: false, panOnly: true };
  } else if (activePointers.size === 0) {
    gesture = null;
    pinchDistance = 0;
    canvas.style.cursor = toolCursor();
    syncUrlHash();
  }
}

canvas.addEventListener('pointerup', (e) => endPointer(e, false));
canvas.addEventListener('pointercancel', (e) => endPointer(e, true));
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse' && !activePointers.has(e.pointerId)) coordDisplay.textContent = 'X: — , Y: —';
});

if (btnClearInspect) {
  btnClearInspect.addEventListener('click', () => {
    clearInspect();
  });
}

async function handleDraw(screenX: number, screenY: number): Promise<void> {
  const world = screenToWorld(screenX, screenY, viewport);
  if (world.x < 0 || world.x >= 10000 || world.y < 0 || world.y >= 10000) {
    return;
  }

  const batch = getBrushPixels(world.x, world.y, currentBrushSize, currentColor);
  if (batch.length === 0) return;

  // Nothing is queued offline: a pixel shown but never sent would vanish on the next reload.
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    showToast('⚠️ You are offline: the pixel was not sent.', 'error');
    return;
  }

  if (firebaseEnabled && !firebaseUid) {
    showToast(authManager.isAuthenticated() ? 'Connecting your session… try again in a moment.' : 'Sign in with Discord to draw.', 'error');
    return;
  }

  const now = Date.now();
  const available = availableTokens(bucket, now);
  const validation = validateBrushStroke(
    batch.length,
    available,
    bucket.limit,
    isCanvasPaused,
    secondsUntilAvailable(bucket, batch.length, now)
  );
  if (!validation.allowed) {
    showToast(validation.message || 'Unable to perform action.', 'error');
    return;
  }

  // Only a Discord-linked Firebase session may draw: the gateway verifies this ID token.
  const token = await getFirebaseIdToken();
  if (!token && drawApiClient.isRemote()) {
    showToast('Sign in with Discord to draw.', 'error');
    return;
  }

  bucket = consumeTokens(bucket, batch.length, now);
  updateTokensDisplay();

  const author = authManager.getCurrentUser()?.username || 'Anonymous';

  // 1. Shown at once, half transparent: pending until a chunk snapshot carries it, removed if it never
  //    does (rate limit, pause or error on the worker, which answers the browser nothing).
  renderer.addPending(batch, author, now);
  requestRender();
  addRecentColor(currentColor);

  // 2. Local in-memory provider only (no Firebase): echoes the draw like the worker would.
  void realtimeManager.publishDraw(batch, author);

  // 3. Web Draw Proxy -> Pub/Sub -> worker. 202 only means "queued", not "drawn".
  const result = await drawApiClient.submitDraw(batch, token ?? undefined);
  if ('error' in result && result.error) {
    renderer.dropPending(batch);
    bucket = refundTokens(bucket, batch.length, Date.now());
    updateTokensDisplay();
    requestRender();
    showToast(result.error, 'error');
    return;
  }
  updateUserPixelsCount(batch.length);
}

/** Removes the pixels the server never applied, and says so. */
function expirePendingPixels(): void {
  const before = renderer.getPendingCount();
  const removed = renderer.expirePending(Date.now(), (cx, cy) => realtimeManager.isListening(cx, cy));
  if (renderer.getPendingCount() !== before) requestRender();
  if (removed > 0) {
    const reason = isCanvasPaused ? 'the canvas is paused' : 'rate limit reached or server error';
    showToast(`${removed} pixel${removed > 1 ? 's were' : ' was'} not applied by the server (${reason}) and removed.`, 'warning');
  }
}

function updateUserPixelsCount(added: number): void {
  userPixelsCount += added;
  try {
    localStorage.setItem('pixel_canvas_user_pixels_drawn', String(userPixelsCount));
  } catch {
    // Ignore storage errors
  }
  if (statPixelsPainted) {
    statPixelsPainted.textContent = `🎯 ${userPixelsCount} px`;
  }
}

function updateNetworkStatus(): void {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  if (networkStatus) {
    networkStatus.classList.toggle('hidden', isOnline);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    updateNetworkStatus();
    showToast('✅ Network connection restored.', 'success');
  });

  window.addEventListener('offline', () => {
    updateNetworkStatus();
    showToast('⚠️ Network connection lost. Offline mode active.', 'error');
  });
}

function inspectPixel(x: number, y: number): void {
  renderer.setSelectedPixel({ x, y });
  requestRender();

  const pixel = renderer.getPixel(x, y);
  const info = formatPixelInspection(pixel, x, y);

  inspectCoords.textContent = info.coordsText;
  inspectAuthor.textContent = info.authorText;
  inspectTime.textContent = info.timeText;
  inspectColor.textContent = info.colorText;
  inspectColor.style.color = info.hexColor;

  if (inspectSwatch) {
    inspectSwatch.style.backgroundColor = info.hexColor;
  }

  if (btnClearInspect) {
    btnClearInspect.classList.remove('hidden');
  }
  inspectorPanel?.classList.remove('is-empty');
}

function clearInspect(): void {
  renderer.setSelectedPixel(null);
  requestRender();

  inspectCoords.textContent = '—';
  inspectAuthor.textContent = 'Empty';
  inspectTime.textContent = '—';
  inspectColor.textContent = '—';
  inspectColor.style.color = '#e1e1e6';

  if (inspectSwatch) {
    inspectSwatch.style.backgroundColor = '#38bdf8';
  }

  if (btnClearInspect) {
    btnClearInspect.classList.add('hidden');
  }
  // On a small screen the panel only shows while a pixel is selected (style.css).
  inspectorPanel?.classList.add('is-empty');
}

function loadFromUrlHash(): void {
  if (typeof window === 'undefined' || !window.location.hash) return;
  const parsed = parseUrlHash(window.location.hash);
  if (parsed) {
    const targetX = parsed.x ?? 5000;
    const targetY = parsed.y ?? 5000;
    const targetZoom = parsed.zoom !== undefined ? parsed.zoom : viewport.zoom;
    viewport = centerAtWorld(targetX, targetY, targetZoom, viewport);
    realtimeManager.updateViewport(viewport);
    requestRender();
  }
}

// Initial setup
if (typeof window !== 'undefined') {
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('hashchange', loadFromUrlHash);
  initPalette();
  resizeCanvas();
  loadFromUrlHash();
  updateTokensDisplay();
  updateBrushHint();
  updateNetworkStatus();
  updateCanvasOverlay();
  if (statPixelsPainted) {
    statPixelsPainted.textContent = `🎯 ${userPixelsCount} px`;
  }
  // UI clock only (no network): refills the token gauge and removes the pixels never confirmed.
  // The canvas itself is only updated by Firestore snapshots, never by polling.
  window.setInterval(() => {
    updateTokensDisplay();
    expirePendingPixels();
  }, 500);
}
