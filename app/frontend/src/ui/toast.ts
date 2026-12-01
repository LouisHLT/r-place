/**
 * Toast notifications (styles/toast.css).
 * - an error replaces the error already shown (never a stack of errors) and blinks red again;
 * - the same message is not shown twice: its timer restarts;
 * - every error also shakes the token gauge, the usual reason a stroke is refused.
 */

import { dom } from './dom.js';
import { icon, type IconName } from './icons.js';

export type ToastType = 'info' | 'error' | 'success' | 'warning';

const TOAST_DURATION_MS = 3500;
const ERROR_DURATION_MS = 6000;

const TOAST_ICONS: Record<ToastType, IconName> = {
  info: 'Info',
  success: 'CircleCheck',
  warning: 'TriangleAlert',
  error: 'CircleAlert',
};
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

function dismiss(toast: HTMLElement): void {
  const timer = timers.get(toast);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(toast);
  toast.remove();
}

function scheduleRemoval(toast: HTMLElement, duration: number): void {
  const previous = timers.get(toast);
  if (previous !== undefined) clearTimeout(previous);
  timers.set(toast, window.setTimeout(() => dismiss(toast), duration));
}

function messageOf(toast: HTMLElement): string {
  return toast.querySelector('.toast-text')?.textContent ?? '';
}

export function showToast(message: string, type: ToastType = 'info'): void {
  const container = dom.toastContainer;

  const duration = type === 'error' ? ERROR_DURATION_MS : TOAST_DURATION_MS;
  const existing =
    type === 'error'
      ? container.querySelector<HTMLElement>('.toast-error')
      : Array.from(container.querySelectorAll<HTMLElement>(`.toast-${type}`)).find((el) => messageOf(el) === message);

  if (existing) {
    const text = existing.querySelector('.toast-text');
    if (text) text.textContent = message;
    if (type === 'error') {
      replayAnimation(existing, 'toast-blink-red');
      alertTokenGauge();
    }
    scheduleRemoval(existing, duration);
    return;
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.appendChild(icon('X'));
  close.addEventListener('click', () => dismiss(toast));
  toast.append(icon(TOAST_ICONS[type]), text, close);
  if (type === 'error') {
    toast.classList.add('toast-blink-red');
    alertTokenGauge();
  }
  container.appendChild(toast);
  scheduleRemoval(toast, duration);
}
