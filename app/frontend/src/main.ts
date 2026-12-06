/**
 * Entry point: builds the objects and wires them together. No logic of its own.
 * Fulfills C07 §3.1–§3.6 (Issues #76, #77, #80, #81, #82, #83).
 *
 *   domain/    pure rules (viewport maths, brush, token bucket, palette, inspector text)
 *   render/    painting the grid and the minimap on a 2D canvas
 *   realtime/  stream from the realtime service (chunks, config/system, own rate-limit bucket), mock for local dev
 *   services/  API Gateway, Discord login, Firebase
 *   app/       behaviour: view, session, drawing, system state, canvas status
 *   ui/        DOM: elements, HUD, toasts, palette, toolbar, modals, inspector, input
 *   styles/    the CSS, one file per component
 */

import { dom } from './ui/dom.js';
import { mountIcons } from './ui/icons.js';
import { showToast } from './ui/toast.js';
import * as hud from './ui/hud.js';
import { PalettePanel } from './ui/palette-panel.js';
import { Toolbar } from './ui/toolbar.js';
import { mountGotoModal, mountShortcutsModal } from './ui/modals.js';
import { clearPixelInfo, showPixelInfo } from './ui/inspector-panel.js';
import { CanvasInput } from './ui/input.js';
import { CanvasRenderer } from './render/canvas-renderer.js';
import { Minimap } from './render/minimap.js';
import { RealtimeManager } from './realtime/realtime-manager.js';
import { createRealtimeProvider } from './realtime/create-provider.js';
import { DemoRealtimeProvider } from './realtime/demo-provider.js';
import { mountDemo } from './app/demo.js';
import { ViewController, ZOOM_STEP } from './app/view.js';
import { Session } from './app/session.js';
import { SystemStateWatcher } from './app/system-state.js';
import { Drawing, loadPixelCount, savePixelCount } from './app/drawing.js';
import { canvasStatus } from './app/canvas-status.js';
import { formatPixelInspection } from './domain/inspector.js';
import { ERASER_COLOR } from './domain/palette.js';
import { CANVAS_SIZE } from './domain/viewport.js';

// ---------------------------------------------------------------------------------------------
// Core objects
// ---------------------------------------------------------------------------------------------

const renderer = new CanvasRenderer(dom.canvas);
const provider = createRealtimeProvider();
const realtime = new RealtimeManager(provider, renderer, () => view.requestRender(), hud.renderListenedTiles);
const view = new ViewController(dom.canvas, renderer, realtime, refreshHud);
let listenerRefused = false;
let pixelCount = loadPixelCount();

const session = new Session(realtime, {
  onFirebaseUser: (uid) => {
    listenerRefused = false;
    if (uid) {
      realtime.restart(view.viewport);
    } else {
      // Signed out: the rules refuse every read, forget the canvas.
      realtime.stop();
      renderer.reset();
      systemState.reset();
      clearSelection();
    }
    view.requestRender();
  },
  onDiscordUser: (user) => {
    hud.renderUser(user?.username ?? null);
    refreshHud();
  },
  onBudget: () => {
    refreshTokens();
    hud.renderBrushHint(toolbar.pixelsPerStroke, session.limit());
  },
  toast: showToast,
});

// Signed out, the rules refuse every read: open the listeners only once Firebase has a user.
if (session.firebaseEnabled) realtime.stop();

realtime.onListenerError((error) => {
  if ((error as { code?: string } | null)?.code === 'permission-denied' && !listenerRefused) {
    listenerRefused = true;
    refreshHud();
  }
});

const systemState = new SystemStateWatcher(realtime, {
  onPausedChange: (paused, announce) => {
    hud.renderPaused(paused);
    if (!announce) return;
    if (paused) showToast('Canvas paused by an administrator: drawing is suspended.', 'warning');
    else showToast('Drawing is allowed again.', 'success');
  },
  onCleared: () => {
    renderer.clearAll();
    clearSelection();
    view.requestRender();
    showToast('The canvas was cleared by an administrator.', 'info');
  },
});

const palette = new PalettePanel(() => toolbar.setTool('draw'));
const toolbar = new Toolbar(
  () => input.updateCursor(),
  (pixelsPerStroke) => hud.renderBrushHint(pixelsPerStroke, session.limit())
);

const drawing = new Drawing({
  renderer,
  realtime,
  session,
  isPaused: () => systemState.isPaused(),
  requestRender: () => view.requestRender(),
  toast: showToast,
  onSent: (color, count) => {
    palette.remember(color);
    pixelCount += count;
    savePixelCount(pixelCount);
    hud.renderPixelCount(pixelCount);
  },
});

const gotoModal = mountGotoModal(
  () => ({ ...view.center(), zoom: view.viewport.zoom }),
  ({ x, y, zoom }) => {
    view.centerOn(x, y, zoom);
  }
);
const shortcutsModal = mountShortcutsModal();

const input = new CanvasInput(view, toolbar, {
  applyTool: (screenX, screenY, button, altKey) => {
    const world = view.worldAt(screenX, screenY);
    if (world.x < 0 || world.x >= CANVAS_SIZE || world.y < 0 || world.y >= CANVAS_SIZE) return;
    if (button === 2 || toolbar.tool === 'inspect') {
      inspect(world.x, world.y);
    } else if (toolbar.tool === 'pipette' || altKey) {
      const picked = renderer.getPixelColor(world.x, world.y);
      palette.use(picked);
      toolbar.setTool('draw');
      showToast(`Color picked: ${picked}`, 'info');
    } else if (toolbar.tool === 'draw') {
      void drawing.stroke(world.x, world.y, toolbar.brush, palette.color);
    }
  },
  hover: (screenX, screenY) => {
    const world = screenX === null || screenY === null ? null : view.worldAt(screenX, screenY);
    const inside = world && world.x >= 0 && world.x < CANVAS_SIZE && world.y >= 0 && world.y < CANVAS_SIZE;
    hud.renderCoordinates(inside ? world : null);
  },
  eraser: selectEraser,
  toggleGrid,
  openGoto: () => gotoModal.open(),
  openShortcuts: () => shortcutsModal.open(),
  escape: () => {
    if (gotoModal.isOpen()) gotoModal.close();
    else if (shortcutsModal.isOpen()) shortcutsModal.close();
    else clearSelection();
  },
});

// ---------------------------------------------------------------------------------------------
// HUD refresh
// ---------------------------------------------------------------------------------------------

function refreshTokens(): void {
  hud.renderTokens(session.availableTokens(), session.limit());
}

/** Runs after each frame and on state changes. */
function refreshHud(): void {
  hud.renderZoom(view.viewport.zoom);
  refreshTokens();
  hud.renderCanvasStatus(
    canvasStatus({
      firebaseEnabled: session.firebaseEnabled,
      firebaseSignedIn: session.hasFirebaseUser(),
      discordLoggedIn: session.isDiscordLoggedIn(),
      listenerRefused,
      listening: realtime.isActive(),
      listenedChunks: realtime.getActiveSubscriptionCount(),
      loadingChunks: realtime.getLoadingChunkCount(),
      viewportTruncated: view.isTruncated(),
    })
  );
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

function inspect(x: number, y: number): void {
  renderer.setSelectedPixel({ x, y });
  view.requestRender();
  showPixelInfo(formatPixelInspection(renderer.getPixel(x, y), x, y));
}

function clearSelection(): void {
  renderer.setSelectedPixel(null);
  view.requestRender();
  clearPixelInfo();
}

function selectEraser(): void {
  palette.select(ERASER_COLOR);
  toolbar.setTool('draw');
}

function toggleGrid(): void {
  const enabled = !renderer.isGridLinesEnabled();
  renderer.setShowGridLines(enabled);
  dom.btnToggleGrid?.classList.toggle('active', enabled);
  dom.btnToggleGrid?.setAttribute('aria-pressed', String(enabled));
  view.requestRender();
}

function exportView(): void {
  try {
    const link = document.createElement('a');
    link.download = `pixel-canvas-export-${Date.now()}.png`;
    link.href = dom.canvas.toDataURL('image/png');
    link.click();
    showToast('View exported as PNG.', 'success');
  } catch {
    showToast('Failed to export image.', 'error');
  }
}

// ---------------------------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------------------------

dom.btnZoomIn?.addEventListener('click', () => view.zoomCentered(ZOOM_STEP));
dom.btnZoomOut?.addEventListener('click', () => view.zoomCentered(1 / ZOOM_STEP));
dom.btnResetView.addEventListener('click', () => view.reset());
dom.btnToggleGrid?.addEventListener('click', toggleGrid);
dom.btnQuickEraser?.addEventListener('click', selectEraser);
dom.btnExportView?.addEventListener('click', exportView);
dom.btnClearInspect.addEventListener('click', clearSelection);
dom.btnInspectUseColor?.addEventListener('click', () => {
  const color = dom.btnInspectUseColor?.dataset.color;
  if (!color) return;
  palette.use(color);
  toolbar.setTool('draw');
});

dom.btnDiscordLogin.addEventListener('click', () => session.login());
dom.btnLogout.addEventListener('click', () => {
  session.logout();
  showToast('Signed out.', 'info');
});
dom.canvasOverlayLogin?.addEventListener('click', () => {
  if (session.isDiscordLoggedIn()) session.logout();
  session.login();
});

if (dom.minimapCanvas) {
  try {
    view.attachMinimap(new Minimap(dom.minimapCanvas, { size: 168, onNavigate: (x, y) => view.centerOn(x, y) }));
  } catch (err) {
    console.warn('Minimap initialization skipped:', err);
  }
}
dom.btnToggleMinimap?.addEventListener('click', () => {
  const collapsed = dom.minimapContainer?.classList.toggle('collapsed') ?? false;
  dom.btnToggleMinimap?.setAttribute('aria-expanded', String(!collapsed));
});

window.addEventListener('online', () => {
  hud.renderNetwork(true);
  showToast('Back online.', 'success');
});
window.addEventListener('offline', () => {
  hud.renderNetwork(false);
  showToast('Network lost: drawing is unavailable until you are back online.', 'error');
});
window.addEventListener('resize', () => view.resize());
window.addEventListener('hashchange', () => view.loadFromUrlHash());

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------

mountIcons();
palette.mount();
toolbar.mount();
input.mount();
input.updateCursor();
systemState.start();
session.start();
view.resize();
view.loadFromUrlHash();
hud.renderBrushHint(toolbar.pixelsPerStroke, session.limit());
hud.renderNetwork(navigator.onLine);
hud.renderPixelCount(pixelCount);
refreshHud();
if (provider instanceof DemoRealtimeProvider) mountDemo(provider, dom.sideStack);

// UI clock only (no network): refills the token gauge and removes the pixels never confirmed.
// The canvas itself is only updated by pushed chunk updates (realtime service stream), never by polling.
window.setInterval(() => {
  refreshTokens();
  drawing.expire();
}, 500);
