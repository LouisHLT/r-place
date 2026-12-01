/**
 * Demo mode (`npm run dev:demo`): simulated players and a control panel standing in for the cloud.
 *
 * - Simulated players draw small shapes, one pixel at a time, in the chunks the user is looking at, so
 *   the real-time updates are visible without a second browser.
 * - The panel sets the simulated worker (latency, refused strokes) and plays the Discord admin
 *   commands (/admin pause, /admin resume, /admin clear).
 */

import type { DemoRealtimeProvider } from '../realtime/demo-provider.js';
import { CHUNK_SIZE } from '../realtime/realtime-manager.js';
import { CANVAS_SIZE } from '../domain/viewport.js';
import { PALETTE_COLORS } from '../domain/palette.js';
import { icon, type IconName } from '../ui/icons.js';

type Activity = 'off' | 'calm' | 'busy';

const PLAYERS = ['pixel_fox', 'mira', 'Kestrel', 'tofu_dev', 'nyx', 'bramble', 'oak', 'lumen', 'quill', 'sable'];
const ACTIVITY: Record<Activity, { players: number; tickMs: number }> = {
  off: { players: 0, tickMs: 0 },
  calm: { players: 3, tickMs: 350 },
  busy: { players: 10, tickMs: 90 },
};
const LATENCIES = [
  { label: 'Fast', ms: 150 },
  { label: 'Normal', ms: 700 },
  { label: 'Slow', ms: 2500 },
];

interface Job {
  player: string;
  pixels: Array<{ x: number; y: number; color: string }>;
}

function randomInt(max: number): number {
  return Math.floor(Math.random() * max);
}

function pick<T>(items: readonly T[]): T {
  return items[randomInt(items.length)]!;
}

/** A small shape at (x, y), as a list of pixels in drawing order. */
function shape(x: number, y: number): Job['pixels'] {
  const color = pick(PALETTE_COLORS.filter((c) => c !== '#ffffff'));
  const pixels: Job['pixels'] = [];
  const kind = randomInt(4);
  if (kind === 0) {
    const size = 3 + randomInt(6);
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) pixels.push({ x: x + dx, y: y + dy, color });
  } else if (kind === 1) {
    const radius = 2 + randomInt(4);
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.abs(Math.hypot(dx, dy) - radius) < 0.6) pixels.push({ x: x + dx, y: y + dy, color });
      }
    }
    pixels.sort((a, b) => Math.atan2(a.y - y, a.x - x) - Math.atan2(b.y - y, b.x - x));
  } else if (kind === 2) {
    const length = 6 + randomInt(14);
    const horizontal = Math.random() < 0.5;
    for (let i = 0; i < length; i++) pixels.push({ x: horizontal ? x + i : x, y: horizontal ? y : y + i, color });
  } else {
    const other = pick(PALETTE_COLORS);
    for (let dy = 0; dy < 6; dy++) for (let dx = 0; dx < 6; dx++) pixels.push({ x: x + dx, y: y + dy, color: (dx + dy) % 2 ? color : other });
  }
  return pixels.filter((p) => p.x >= 0 && p.y >= 0 && p.x < CANVAS_SIZE && p.y < CANVAS_SIZE);
}

class SimulatedPlayers {
  private timer: number | null = null;
  private jobs: Job[] = [];
  private activity: Activity = 'calm';

  constructor(private readonly provider: DemoRealtimeProvider) {}

  public get level(): Activity {
    return this.activity;
  }

  public set(activity: Activity): void {
    this.activity = activity;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.jobs = [];
    const { tickMs } = ACTIVITY[activity];
    if (tickMs > 0) this.timer = window.setInterval(() => this.tick(), tickMs);
  }

  private tick(): void {
    if (this.provider.isPaused()) return;
    const chunks = this.provider.listenedChunks();
    if (chunks.length === 0) return;

    while (this.jobs.length < ACTIVITY[this.activity].players) {
      const chunk = pick(chunks);
      const pixels = shape(chunk.cx * CHUNK_SIZE + randomInt(CHUNK_SIZE), chunk.cy * CHUNK_SIZE + randomInt(CHUNK_SIZE));
      this.jobs.push({ player: PLAYERS[this.jobs.length % PLAYERS.length]!, pixels });
    }
    for (const job of this.jobs) {
      const next = job.pixels.shift();
      if (next) this.provider.simulateExternalDraw(next.x, next.y, next.color, job.player);
    }
    this.jobs = this.jobs.filter((job) => job.pixels.length > 0);
  }
}

// ---------------------------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------------------------

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function segmented<T extends string | number>(
  options: Array<{ label: string; value: T }>,
  current: T,
  onChange: (value: T) => void
): HTMLElement {
  const group = element('div', 'segmented');
  const buttons = options.map((option) => {
    const button = element('button', 'segmented-btn', option.label);
    button.type = 'button';
    button.classList.toggle('active', option.value === current);
    button.addEventListener('click', () => {
      for (const b of buttons) b.classList.toggle('active', b === button);
      onChange(option.value);
    });
    return button;
  });
  group.append(...buttons);
  return group;
}

function row(label: string, control: HTMLElement): HTMLElement {
  const wrapper = element('div', 'demo-row');
  wrapper.append(element('span', 'demo-label', label), control);
  return wrapper;
}

function actionButton(iconName: IconName, label: string, className = 'btn btn-secondary'): HTMLButtonElement {
  const button = element('button', className);
  button.type = 'button';
  button.append(icon(iconName), element('span', undefined, label));
  return button;
}

/** Starts the simulated players and adds the demo panel to the right column. */
export function mountDemo(provider: DemoRealtimeProvider, container: HTMLElement | null): void {
  const players = new SimulatedPlayers(provider);
  players.set('calm');
  document.body.classList.add('is-demo');

  if (!container) return;

  const panel = element('section', 'panel demo-panel');
  panel.setAttribute('aria-label', 'Demo controls');

  const header = element('button', 'demo-header');
  header.type = 'button';
  header.setAttribute('aria-expanded', 'true');
  const chevron = icon('ChevronDown');
  chevron.classList.add('demo-chevron');
  header.append(icon('FlaskConical'), element('span', 'demo-title', 'Demo mode'), element('span', 'demo-badge', 'local'), chevron);

  const body = element('div', 'demo-body');
  body.append(
    element('p', 'demo-intro', 'No cloud: strokes go through a simulated gateway, worker and Firestore.'),
    row(
      'Other players',
      segmented<Activity>(
        [
          { label: 'Off', value: 'off' },
          { label: 'Calm', value: 'calm' },
          { label: 'Busy', value: 'busy' },
        ],
        players.level,
        (value) => players.set(value)
      )
    ),
    row(
      'Worker latency',
      segmented(
        LATENCIES.map((l) => ({ label: l.label, value: l.ms })),
        provider.settings.latencyMs,
        (ms) => (provider.settings.latencyMs = ms)
      )
    ),
    row(
      'Refused strokes',
      segmented(
        [
          { label: 'None', value: 0 },
          { label: '30 %', value: 0.3 },
          { label: 'All', value: 1 },
        ],
        provider.settings.dropRate,
        (rate) => (provider.settings.dropRate = rate)
      )
    )
  );

  const admin = element('div', 'demo-actions');
  const pause = actionButton('CirclePause', 'Pause');
  const clear = actionButton('Trash2', 'Clear canvas', 'btn btn-danger');
  const renderPause = () => {
    const paused = provider.isPaused();
    pause.replaceChildren(icon(paused ? 'Play' : 'CirclePause'), element('span', undefined, paused ? 'Resume' : 'Pause'));
  };
  pause.addEventListener('click', () => {
    provider.setPaused(!provider.isPaused());
    renderPause();
  });
  clear.addEventListener('click', () => provider.clearCanvas());
  admin.append(pause, clear);
  body.append(element('span', 'demo-section', 'Admin (Discord commands)'), admin);

  header.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    header.setAttribute('aria-expanded', String(!collapsed));
  });

  // On a small screen the panel would cover the canvas: it starts folded.
  if (window.matchMedia('(max-width: 960px)').matches) {
    panel.classList.add('collapsed');
    header.setAttribute('aria-expanded', 'false');
  }

  panel.append(header, body);
  container.prepend(panel);
}
