/**
 * Colours offered to the user. Pure data and helpers, no DOM.
 */

/** The 16 standard palette colours. */
export const PALETTE_COLORS: readonly string[] = [
  '#ffffff', '#d3d3d3', '#808080', '#000000',
  '#ff0000', '#ffa500', '#ffff00', '#00ff00',
  '#008000', '#00ffff', '#0000ff', '#000080',
  '#800080', '#ff00ff', '#ffc0cb', '#8b4513',
];

export const DEFAULT_COLOR = '#ff0000';
export const ERASER_COLOR = '#ffffff';
export const MAX_RECENT_COLORS = 6;

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

/** Lower-case `#rrggbb`, so two spellings of one colour compare equal. */
export function normalizeColor(hex: string): string {
  return hex.toLowerCase();
}

/** The recent colours after using `hex`: most recent first, no duplicate, at most `max`. */
export function pushRecentColor(recent: readonly string[], hex: string, max: number = MAX_RECENT_COLORS): string[] {
  const color = normalizeColor(hex);
  return [color, ...recent.filter((c) => normalizeColor(c) !== color)].slice(0, max);
}
