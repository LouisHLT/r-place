/**
 * Every element of index.html the code uses, looked up once. A missing required element fails at
 * start-up with its id, instead of a null error later.
 */

function required<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`index.html has no element #${id}`);
  return element as T;
}

function optional<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export const dom = {
  canvas: required<HTMLCanvasElement>('viewport-canvas'),

  // Top HUD
  coordDisplay: required<HTMLButtonElement>('coord-display'),
  coordLabel: required('coord-label'),
  zoomDisplay: required('zoom-display'),
  btnZoomIn: optional<HTMLButtonElement>('btn-zoom-in'),
  btnZoomOut: optional<HTMLButtonElement>('btn-zoom-out'),
  btnResetView: required<HTMLButtonElement>('btn-reset-view'),
  streamStatus: required('stream-status'),
  tokensDisplay: required('tokens-display'),
  tokensContainer: document.querySelector<HTMLElement>('.tokens-container'),
  tokenProgressFill: optional('token-progress-fill'),
  statPixelsPainted: optional('stat-pixels-painted'),
  networkStatus: optional('network-status'),
  btnShortcuts: optional<HTMLButtonElement>('btn-shortcuts'),

  // Discord login
  btnDiscordLogin: required<HTMLButtonElement>('btn-discord-login'),
  userDisplay: required('user-display'),
  userName: required('user-name'),
  btnLogout: required<HTMLButtonElement>('btn-logout'),

  // Banners, overlay and toasts
  pauseBanner: required('pause-banner'),
  canvasOverlay: optional('canvas-overlay'),
  canvasOverlayText: optional('canvas-overlay-text'),
  canvasOverlayLogin: optional<HTMLButtonElement>('canvas-overlay-login'),
  canvasOverlaySpinner: optional('canvas-overlay-spinner'),
  canvasHint: optional('canvas-hint'),
  toastContainer: required('toast-container'),

  // Tool rail, brushes, colour bar
  toolDraw: required<HTMLButtonElement>('tool-draw'),
  toolPan: required<HTMLButtonElement>('tool-pan'),
  toolPipette: optional<HTMLButtonElement>('tool-pipette'),
  toolInspect: optional<HTMLButtonElement>('tool-inspect'),
  btnQuickEraser: optional<HTMLButtonElement>('btn-quick-eraser'),
  btnToggleGrid: optional<HTMLButtonElement>('btn-toggle-grid'),
  btnExportView: optional<HTMLButtonElement>('btn-export-view'),
  brushButtons: Array.from(document.querySelectorAll<HTMLElement>('.btn-brush')),
  brushHint: required('brush-hint'),
  activeColorIndicator: optional('active-color-indicator'),
  colorHexLabel: required('color-hex-label'),
  customColorInput: required<HTMLInputElement>('custom-color'),

  // Palette
  paletteGrid: required('palette-grid'),
  recentPaletteGrid: optional('recent-palette-grid'),

  // Right column, inspector
  sideStack: optional('side-stack'),
  inspectorPanel: optional('inspector'),
  inspectSwatch: optional('inspect-swatch'),
  inspectCoords: required('inspect-coords'),
  inspectAuthor: required('inspect-author'),
  inspectTime: required('inspect-time'),
  inspectColor: required('inspect-color'),
  btnClearInspect: required<HTMLButtonElement>('btn-clear-inspect'),
  btnInspectUseColor: optional<HTMLButtonElement>('btn-inspect-use-color'),

  // Minimap
  minimapCanvas: optional<HTMLCanvasElement>('minimap-canvas'),
  minimapContainer: optional('minimap-container'),
  minimapBody: optional('minimap-body'),
  btnToggleMinimap: optional<HTMLButtonElement>('btn-toggle-minimap'),

  // Go-to modal
  modalGoto: optional('modal-goto'),
  btnCloseGoto: optional<HTMLButtonElement>('btn-close-goto'),
  btnCancelGoto: optional<HTMLButtonElement>('btn-cancel-goto'),
  btnConfirmGoto: optional<HTMLButtonElement>('btn-confirm-goto'),
  inputGotoX: optional<HTMLInputElement>('goto-x'),
  inputGotoY: optional<HTMLInputElement>('goto-y'),
  inputGotoZoom: optional<HTMLInputElement>('goto-zoom'),
  presetChips: Array.from(document.querySelectorAll<HTMLElement>('.preset-chip')),

  // Shortcuts modal
  modalShortcuts: optional('modal-shortcuts'),
  btnCloseShortcuts: optional<HTMLButtonElement>('btn-close-shortcuts'),
};

/** Shows or hides an element (the `.hidden` utility of styles/utilities.css). */
export function setVisible(element: HTMLElement | null, visible: boolean): void {
  element?.classList.toggle('hidden', !visible);
}
