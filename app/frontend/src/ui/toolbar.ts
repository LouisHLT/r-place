/**
 * The dock: active tool and brush size. Keeps the buttons' `active` class in sync and tells the
 * caller when the tool or the brush changes.
 */

import { dom } from './dom.js';
import { BRUSH_PIXEL_COUNTS, type BrushSize } from '../domain/brush.js';

export type Tool = 'draw' | 'pan' | 'pipette' | 'inspect';

/** Brush sizes by keyboard key 1-4. */
export const BRUSH_BY_KEY: Record<string, BrushSize> = { '1': 1, '2': 3, '3': 5, '4': 9 };

export class Toolbar {
  private currentTool: Tool = 'draw';
  private currentBrush: BrushSize = 1;

  constructor(
    private readonly onToolChange: (tool: Tool) => void,
    private readonly onBrushChange: (pixelsPerStroke: number) => void
  ) {}

  public get tool(): Tool {
    return this.currentTool;
  }

  public get brush(): BrushSize {
    return this.currentBrush;
  }

  public get pixelsPerStroke(): number {
    return BRUSH_PIXEL_COUNTS[this.currentBrush] || 1;
  }

  public mount(): void {
    dom.toolDraw.addEventListener('click', () => this.setTool('draw'));
    dom.toolPan.addEventListener('click', () => this.setTool('pan'));
    dom.toolPipette?.addEventListener('click', () => this.setTool('pipette'));
    dom.toolInspect?.addEventListener('click', () => this.setTool('inspect'));
    for (const button of dom.brushButtons) {
      button.addEventListener('click', () => this.setBrush(Number(button.dataset.size || '1') as BrushSize));
    }
  }

  // The active button already shows the tool: no toast on a switch.
  public setTool(tool: Tool): void {
    this.currentTool = tool;
    dom.toolDraw.classList.toggle('active', tool === 'draw');
    dom.toolPan.classList.toggle('active', tool === 'pan');
    dom.toolPipette?.classList.toggle('active', tool === 'pipette');
    dom.toolInspect?.classList.toggle('active', tool === 'inspect');
    this.onToolChange(tool);
  }

  public setBrush(size: BrushSize): void {
    this.currentBrush = size;
    for (const button of dom.brushButtons) {
      button.classList.toggle('active', button.dataset.size === String(size));
    }
    this.onBrushChange(this.pixelsPerStroke);
  }
}
