/**
 * Reacts to `config/system`: admin pause / resume, and admin clear (`lastClearedAt`, new epoch).
 * Toasts only on a change, not on every update of the document.
 */

import type { RealtimeManager, SystemState } from '../realtime/realtime-manager.js';

export interface SystemStateEvents {
  onPausedChange(paused: boolean, announce: boolean): void;
  onCleared(): void;
}

export class SystemStateWatcher {
  private paused = false;
  private initialized = false;
  private lastClearedAt: number | null = null;

  constructor(
    private readonly realtime: RealtimeManager,
    private readonly events: SystemStateEvents
  ) {}

  public start(): void {
    this.realtime.subscribeSystemState((state) => this.apply(state));
  }

  public isPaused(): boolean {
    return this.paused;
  }

  /** After a sign-out: the next document is a first load again, not a clear. */
  public reset(): void {
    this.initialized = false;
  }

  private apply(state: SystemState): void {
    if (typeof state.epoch === 'number') {
      this.realtime.setEpoch(state.epoch);
    }

    const wasPaused = this.paused;
    this.paused = state.paused;
    if (this.paused !== wasPaused) {
      // Resuming is announced only when it happens while the page is open.
      this.events.onPausedChange(this.paused, this.paused || this.initialized);
    }

    // On the first document, only remember the last clear: the canvas loaded after it.
    if (!this.initialized) {
      this.initialized = true;
      this.lastClearedAt = state.lastClearedAt ?? null;
      return;
    }
    if (state.lastClearedAt && state.lastClearedAt !== this.lastClearedAt) {
      this.lastClearedAt = state.lastClearedAt;
      this.events.onCleared();
    }
  }
}
