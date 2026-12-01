/**
 * The two modals: jump to coordinates (J) and keyboard shortcuts (?). Each closes on its ✕ / Cancel
 * button, on a click on the backdrop, and on Escape (handled by ui/input.ts).
 */

import { dom, setVisible } from './dom.js';
import { CANVAS_SIZE, MAX_ZOOM, MIN_ZOOM } from '../domain/viewport.js';

export interface Modal {
  open(): void;
  close(): void;
  isOpen(): boolean;
}

function closeOnBackdrop(backdrop: HTMLElement | null, close: () => void): void {
  backdrop?.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
}

function isShown(element: HTMLElement | null): boolean {
  return !!element && !element.classList.contains('hidden');
}

export function mountShortcutsModal(): Modal {
  const modal: Modal = {
    open: () => setVisible(dom.modalShortcuts, true),
    close: () => setVisible(dom.modalShortcuts, false),
    isOpen: () => isShown(dom.modalShortcuts),
  };
  dom.btnShortcuts?.addEventListener('click', modal.open);
  dom.btnCloseShortcuts?.addEventListener('click', modal.close);
  dom.btnOkShortcuts?.addEventListener('click', modal.close);
  closeOnBackdrop(dom.modalShortcuts, modal.close);
  return modal;
}

export interface GotoTarget {
  x: number;
  y: number;
  zoom: number;
}

/**
 * @param current where the view is now, to prefill the form
 * @param go      moves the view
 */
export function mountGotoModal(current: () => GotoTarget, go: (target: GotoTarget) => void): Modal {
  const { inputGotoX: inputX, inputGotoY: inputY, inputGotoZoom: inputZoom } = dom;

  const open = (): void => {
    if (!dom.modalGoto) return;
    const view = current();
    if (inputX) inputX.value = String(Math.max(0, Math.min(CANVAS_SIZE - 1, view.x)));
    if (inputY) inputY.value = String(Math.max(0, Math.min(CANVAS_SIZE - 1, view.y)));
    if (inputZoom) inputZoom.value = String(Math.round(view.zoom * 100));
    setVisible(dom.modalGoto, true);
    inputX?.focus();
  };
  const close = (): void => setVisible(dom.modalGoto, false);
  const confirm = (): void => {
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(inputZoom?.value || '100') / 100));
    go({ x: Number(inputX?.value || '5000'), y: Number(inputY?.value || '5000'), zoom });
    close();
  };

  dom.btnGoto?.addEventListener('click', open);
  dom.coordDisplay.addEventListener('click', open);
  dom.btnCloseGoto?.addEventListener('click', close);
  dom.btnCancelGoto?.addEventListener('click', close);
  dom.btnConfirmGoto?.addEventListener('click', confirm);
  closeOnBackdrop(dom.modalGoto, close);
  dom.modalGoto?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') confirm();
    else if (event.key === 'Escape') close();
  });

  // Quick preset chips fill the form.
  for (const chip of dom.presetChips) {
    chip.addEventListener('click', () => {
      if (chip.dataset.x && inputX) inputX.value = chip.dataset.x;
      if (chip.dataset.y && inputY) inputY.value = chip.dataset.y;
    });
  }

  return { open, close, isOpen: () => isShown(dom.modalGoto) };
}
