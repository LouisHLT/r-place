/**
 * The inspector panel: details of the selected pixel. The swatch and the hex text get the pixel's
 * colour through `--swatch-color` / `--pixel-color` (styles/inspector.css); without a selection they
 * fall back to the theme defaults. On a small screen the panel only shows while a pixel is selected
 * (class `is-empty`, styles/responsive.css).
 */

import { dom, setVisible } from './dom.js';
import type { PixelInspectionInfo } from '../domain/inspector.js';

export function showPixelInfo(info: PixelInspectionInfo): void {
  dom.inspectCoords.textContent = info.coordsText;
  dom.inspectAuthor.textContent = info.authorText;
  dom.inspectTime.textContent = info.timeText;
  dom.inspectColor.textContent = info.colorText;
  dom.inspectColor.style.setProperty('--pixel-color', info.hexColor);
  dom.inspectSwatch?.style.setProperty('--swatch-color', info.hexColor);
  setVisible(dom.btnClearInspect, true);
  dom.inspectorPanel?.classList.remove('is-empty');
}

export function clearPixelInfo(): void {
  dom.inspectCoords.textContent = '—';
  dom.inspectAuthor.textContent = 'Empty';
  dom.inspectTime.textContent = '—';
  dom.inspectColor.textContent = '—';
  dom.inspectColor.style.removeProperty('--pixel-color');
  dom.inspectSwatch?.style.removeProperty('--swatch-color');
  setVisible(dom.btnClearInspect, false);
  dom.inspectorPanel?.classList.add('is-empty');
}
