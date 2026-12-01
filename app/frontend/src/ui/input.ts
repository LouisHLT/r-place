/**
 * Canvas input: pointer (mouse, pen, touch), wheel and keyboard. The same rules on desktop and phone:
 * - a click or a tap without movement applies the current tool (draw, inspect, pick), on release;
 * - a drag pans the view whatever the tool, so drawing and moving never need a mode switch;
 * - two fingers pinch to zoom and pan together;
 * - right click inspects, middle click or Space + drag pans.
 * Drawing on release (not on press) is what makes a drag or a pinch never draw by accident.
 *
 * The cursor is set through `data-cursor` on the canvas (styles/base.css).
 */

import { dom } from './dom.js';
import { BRUSH_BY_KEY, type Tool, type Toolbar } from './toolbar.js';
import type { ViewController } from '../app/view.js';
import { ZOOM_STEP } from '../app/view.js';

const DRAG_THRESHOLD_CSS_PX = 6;

export interface InputActions {
  /** A click or tap that did not move, at a point of the screen (device pixels). */
  applyTool(screenX: number, screenY: number, button: number, altKey: boolean): void;
  /** The pointer moved over the grid (null when it left it). */
  hover(screenX: number | null, screenY: number | null): void;
  eraser(): void;
  toggleGrid(): void;
  openGoto(): void;
  openShortcuts(): void;
  /** Escape: closes what is open, otherwise clears the selection. */
  escape(): void;
}

interface PointerGesture {
  startClientX: number;
  startClientY: number;
  moved: boolean;
  button: number;
  altKey: boolean;
  panOnly: boolean;
}

type Point = { x: number; y: number };

function devicePoint(event: { clientX: number; clientY: number }): Point {
  const dpr = window.devicePixelRatio || 1;
  return { x: event.clientX * dpr, y: event.clientY * dpr };
}

export class CanvasInput {
  private spacePressed = false;
  private gesture: PointerGesture | null = null;
  private readonly pointers = new Map<number, Point>(); // device pixels
  private pinchDistance = 0;
  private pinchMidpoint: Point = { x: 0, y: 0 };

  constructor(
    private readonly view: ViewController,
    private readonly toolbar: Toolbar,
    private readonly actions: InputActions
  ) {}

  public mount(): void {
    const canvas = dom.canvas;
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.onPointerEnd(e, false));
    canvas.addEventListener('pointercancel', (e) => this.onPointerEnd(e, true));
    canvas.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !this.pointers.has(e.pointerId)) this.actions.hover(null, null);
    });
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spacePressed = false;
        this.updateCursor();
      }
    });
  }

  /** Cursor of the active tool, when no gesture is in progress. */
  public updateCursor(): void {
    dom.canvas.dataset.cursor = this.toolCursor(this.toolbar.tool);
  }

  private toolCursor(tool: Tool): string {
    if (this.spacePressed || tool === 'pan') return 'grab';
    if (tool === 'pipette') return 'pick';
    if (tool === 'inspect') return 'inspect';
    return 'draw';
  }

  private setCursor(cursor: string): void {
    dom.canvas.dataset.cursor = cursor;
  }

  // Proportional to the scroll distance: a mouse notch zooms about 1.25x, a trackpad zooms smoothly
  // instead of jumping 1.25x on each of its many small events.
  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const deltaPx = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const factor = Math.max(0.5, Math.min(2, Math.exp(-deltaPx * 0.0022)));
    const point = devicePoint(e);
    this.view.zoomAt(point.x, point.y, factor, true);
  }

  private pinchMetrics(): { distance: number; midpoint: Point } {
    const [a, b] = Array.from(this.pointers.values()) as [Point, Point];
    return { distance: Math.hypot(b.x - a.x, b.y - a.y), midpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  private onPointerDown(e: PointerEvent): void {
    dom.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, devicePoint(e));

    if (this.pointers.size === 2) {
      // A second finger turns the gesture into a pinch: the first finger will not draw.
      this.gesture = null;
      const { distance, midpoint } = this.pinchMetrics();
      this.pinchDistance = distance;
      this.pinchMidpoint = midpoint;
      return;
    }
    if (this.pointers.size > 2) return;

    const panOnly = this.spacePressed || this.toolbar.tool === 'pan' || e.button === 1;
    this.gesture = { startClientX: e.clientX, startClientY: e.clientY, moved: false, button: e.button, altKey: e.altKey, panOnly };
    if (panOnly) this.setCursor('grabbing');
  }

  private onPointerMove(e: PointerEvent): void {
    const point = devicePoint(e);
    if (e.pointerType === 'mouse') this.actions.hover(point.x, point.y);

    const previous = this.pointers.get(e.pointerId);
    if (!previous) return;
    this.pointers.set(e.pointerId, point);

    if (this.pointers.size === 2) {
      const { distance, midpoint } = this.pinchMetrics();
      if (this.pinchDistance > 0 && distance > 0) {
        this.view.zoomAt(midpoint.x, midpoint.y, distance / this.pinchDistance);
      }
      this.view.pan(midpoint.x - this.pinchMidpoint.x, midpoint.y - this.pinchMidpoint.y);
      this.pinchDistance = distance;
      this.pinchMidpoint = midpoint;
      return;
    }

    const gesture = this.gesture;
    if (!gesture || gesture.button === 2) return;
    if (!gesture.moved) {
      const travelled = Math.hypot(e.clientX - gesture.startClientX, e.clientY - gesture.startClientY);
      if (travelled < DRAG_THRESHOLD_CSS_PX) return;
      gesture.moved = true;
      this.setCursor('grabbing');
    }
    this.view.pan(point.x - previous.x, point.y - previous.y);
  }

  private onPointerEnd(e: PointerEvent, cancelled: boolean): void {
    if (!this.pointers.has(e.pointerId)) return;
    const point = devicePoint(e);
    this.pointers.delete(e.pointerId);

    const gesture = this.gesture;
    if (gesture && !cancelled && !gesture.moved && !gesture.panOnly && this.pointers.size === 0) {
      this.actions.applyTool(point.x, point.y, gesture.button, gesture.altKey);
    }

    if (this.pointers.size === 1) {
      // End of a pinch: the finger left on the screen keeps panning, it never draws.
      this.gesture = { startClientX: 0, startClientY: 0, moved: true, button: 0, altKey: false, panOnly: true };
    } else if (this.pointers.size === 0) {
      this.gesture = null;
      this.pinchDistance = 0;
      this.updateCursor();
      this.view.syncUrlHash();
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

    if (e.code === 'Space') {
      if (!this.spacePressed) {
        this.spacePressed = true;
        this.setCursor('grab');
      }
      return;
    }

    const key = e.key;
    const brush = BRUSH_BY_KEY[key];
    if (brush) {
      this.toolbar.setBrush(brush);
      return;
    }

    switch (key.toLowerCase()) {
      case 'b': this.toolbar.setTool('draw'); return;
      case 'v': this.toolbar.setTool('inspect'); return;
      case 'h': this.toolbar.setTool('pan'); return;
      case 'i': this.toolbar.setTool('pipette'); return;
      case 'e': this.actions.eraser(); return;
      case 'g': this.actions.toggleGrid(); return;
      case 'j': this.actions.openGoto(); return;
      case 'c':
      case '0': this.view.reset(); return;
      case '+':
      case '=': this.view.zoomCentered(ZOOM_STEP); return;
      case '-':
      case '_': this.view.zoomCentered(1 / ZOOM_STEP); return;
      case '?': this.actions.openShortcuts(); return;
      case '/': if (e.shiftKey) this.actions.openShortcuts(); return;
      case 'escape': this.actions.escape(); return;
    }
  }
}
