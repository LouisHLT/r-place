/**
 * Lucide icons (https://lucide.dev). index.html writes `<i data-lucide="name">` placeholders and
 * `mountIcons` turns them into inline SVG once, at start-up. Code that builds elements later (toasts,
 * the demo panel) calls `icon(name)`. Only the icons listed here end up in the bundle.
 */

import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CirclePause,
  Clock,
  Coins,
  Eraser,
  FlaskConical,
  Grid3x3,
  Hand,
  ImageDown,
  Info,
  Keyboard,
  LoaderCircle,
  LocateFixed,
  LogIn,
  LogOut,
  MapPin,
  Minus,
  Palette,
  Pencil,
  Pipette,
  Play,
  Plus,
  ScanSearch,
  Trash2,
  TriangleAlert,
  User,
  Users,
  WifiOff,
  X,
  ZoomIn,
  createElement,
  createIcons,
  type IconNode,
} from 'lucide';

const ICONS = {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CirclePause,
  Clock,
  Coins,
  Eraser,
  FlaskConical,
  Grid3x3,
  Hand,
  ImageDown,
  Info,
  Keyboard,
  LoaderCircle,
  LocateFixed,
  LogIn,
  LogOut,
  MapPin,
  Minus,
  Palette,
  Pencil,
  Pipette,
  Play,
  Plus,
  ScanSearch,
  Trash2,
  TriangleAlert,
  User,
  Users,
  WifiOff,
  X,
  ZoomIn,
} satisfies Record<string, IconNode>;

export type IconName = keyof typeof ICONS;

/** Replaces every `<i data-lucide>` placeholder of the page with its SVG. */
export function mountIcons(): void {
  createIcons({ icons: ICONS, attrs: { 'stroke-width': 1.75, 'aria-hidden': 'true' } });
}

/** A new icon element, for markup built from code. */
export function icon(name: IconName): SVGElement {
  const svg = createElement(ICONS[name], { 'stroke-width': 1.75, 'aria-hidden': 'true' });
  svg.classList.add('lucide');
  return svg;
}
