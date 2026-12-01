/**
 * Colour choice, always on screen in the colour bar: the 16-colour palette, the recent colours (kept
 * in localStorage), and the active colour swatch that opens the custom colour input. Each swatch gets
 * its colour through the `--swatch-color` custom property (styles/color-bar.css).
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

function createSwatch(className: string, hex: string, label: string): HTMLButtonElement {
  const swatch = document.createElement('button');
  swatch.type = 'button';
  swatch.className = `swatch ${className}`;
  swatch.dataset.color = normalizeColor(hex);
  swatch.style.setProperty('--swatch-color', hex);
  swatch.setAttribute('aria-label', label);
  swatch.dataset.tip = hex;
  swatch.dataset.tipPos = 'top';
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
        const swatch = createSwatch('palette-color', hex, `Color ${hex}`);
        swatch.addEventListener('click', () => {
          this.use(hex);
          this.onPicked();
        });
        return swatch;
      })
    );

    // `input` follows the picker live, `change` keeps the final choice among the recent colours.
    dom.customColorInput.addEventListener('input', () => this.select(dom.customColorInput.value));
    dom.customColorInput.addEventListener('change', () => {
      this.use(dom.customColorInput.value);
      this.onPicked();
    });

    this.select(this.current);
    this.renderRecent();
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
    setVisible(dom.recentPaletteGrid?.parentElement ?? null, this.recent.length > 0);
    grid.replaceChildren(
      ...this.recent.map((hex) => {
        const swatch = createSwatch('recent-color-swatch', hex, `Recent color ${hex}`);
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
      swatch.setAttribute('aria-selected', String(swatch.dataset.color === selected));
    });
  }
}
