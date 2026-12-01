/**
 * Toast notifications (styles/toast.css).
 * - an error replaces the error already shown (never a stack of errors) and blinks red again;
 * - the same message is not shown twice: its timer restarts;
 * - every error also shakes the token gauge, the usual reason a stroke is refused.
 */

import { dom } from './dom.js';

export type ToastType = 'info' | 'error' | 'success' | 'warning';

const TOAST_DURATION_MS = 3500;
const timers = new Map<HTMLElement, number>();

/** Restarts a CSS animation by removing the class, forcing a reflow, then adding it back. */
function replayAnimation(element: HTMLElement, className: string): void {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
}

function alertTokenGauge(): void {
  if (dom.tokensContainer) replayAnimation(dom.tokensContainer, 'tokens-alert');
}

function scheduleRemoval(toast: HTMLElement): void {
  const previous = timers.get(toast);
  if (previous !== undefined) clearTimeout(previous);
  timers.set(
    toast,
    window.setTimeout(() => {
      toast.remove();
      timers.delete(toast);
    }, TOAST_DURATION_MS)
  );
}

export function showToast(message: string, type: ToastType = 'info'): void {
  const container = dom.toastContainer;

  const existing =
    type === 'error'
      ? container.querySelector<HTMLElement>('.toast-error')
      : Array.from(container.querySelectorAll<HTMLElement>(`.toast-${type}`)).find((el) => el.textContent === message);

  if (existing) {
    existing.textContent = message;
    if (type === 'error') {
      replayAnimation(existing, 'toast-blink-red');
      alertTokenGauge();
    }
    scheduleRemoval(existing);
    return;
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  if (type === 'error') {
    toast.classList.add('toast-blink-red');
    alertTokenGauge();
  }
  container.appendChild(toast);
  scheduleRemoval(toast);
}
