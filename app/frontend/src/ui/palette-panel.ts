/**
 * Colour choice: the 16-colour palette popover, the recent colours (kept in localStorage), the custom
 * colour input and the active colour swatch of the dock. Each swatch gets its colour through the
 * `--swatch-color` custom property (styles/palette.css, styles/dock.css).
 */

import { dom, setVisible } from './dom.js';
import { DEFAULT_COLOR, PALETTE_COLORS, isHexColor, normalizeColor, pushRecentColor } from '../domain/palette.js';

const RECENT_STORAGE_KEY = 'pixel_canvas_recent_colors';

function loadRecentColors(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter(isHexColor) : [];
  } catch {
    return [];
  }
}

function saveRecentColors(colors: string[]): void {
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(colors));
  } catch {
    // Storage full or blocked: the recent colours only last for this page.
  }
}

function createSwatch(className: string, hex: string, title?: string): HTMLElement {
  const swatch = document.createElement('div');
  swatch.className = className;
  swatch.dataset.color = normalizeColor(hex);
  swatch.style.setProperty('--swatch-color', hex);
  if (title) swatch.title = title;
  return swatch;
}

export class PalettePanel {
  private current = DEFAULT_COLOR;
  private recent = loadRecentColors();

  /** `onPicked` runs when the user picks a colour from the panel (to switch back to the Draw tool). */
  constructor(private readonly onPicked: () => void = () => {}) {}

  public get color(): string {
    return this.current;
  }

  public mount(): void {
    dom.paletteGrid.replaceChildren(
      ...PALETTE_COLORS.map((hex) => {
        const swatch = createSwatch('palette-color', hex);
        swatch.addEventListener('click', () => this.use(hex));
        return swatch;
      })
    );

    dom.customColorInput.addEventListener('change', () => this.use(dom.customColorInput.value));

    dom.btnTogglePalette?.addEventListener('click', (event) => {
      event.stopPropagation();
      dom.palettePopover?.classList.toggle('hidden');
    });
    dom.btnClosePalette?.addEventListener('click', () => this.close());
    document.addEventListener('click', (event) => {
      const target = event.target as Node;
      if (this.isOpen() && !dom.palettePopover?.contains(target) && !dom.btnTogglePalette?.contains(target)) {
        this.close();
      }
    });

    this.select(this.current);
    this.renderRecent();
  }

  public isOpen(): boolean {
    return !!dom.palettePopover && !dom.palettePopover.classList.contains('hidden');
  }

  public close(): void {
    setVisible(dom.palettePopover, false);
  }

  /** Makes `hex` the current colour and remembers it among the recent ones. */
  public use(hex: string): void {
    this.select(hex);
    this.remember(hex);
  }

  /** Makes `hex` the current colour. */
  public select(hex: string): void {
    this.current = hex;
    dom.customColorInput.value = hex;
    dom.colorHexLabel.textContent = hex;
    dom.activeColorIndicator?.style.setProperty('--swatch-color', hex);
    this.markSelected();
  }

  /** Adds `hex` to the recent colours (after a stroke or a pick). */
  public remember(hex: string): void {
    this.recent = pushRecentColor(this.recent, hex);
    saveRecentColors(this.recent);
    this.renderRecent();
  }

  private renderRecent(): void {
    const grid = dom.recentPaletteGrid;
    if (!grid) return;
    grid.replaceChildren(
      ...this.recent.map((hex) => {
        const swatch = createSwatch('recent-color-swatch', hex, `Recent color: ${hex}`);
        swatch.addEventListener('click', () => {
          this.select(hex);
          this.onPicked();
        });
        return swatch;
      })
    );
    this.markSelected();
  }

  private markSelected(): void {
    const selected = normalizeColor(this.current);
    document.querySelectorAll<HTMLElement>('.palette-color, .recent-color-swatch').forEach((swatch) => {
      swatch.classList.toggle('selected', swatch.dataset.color === selected);
    });
  }
}
