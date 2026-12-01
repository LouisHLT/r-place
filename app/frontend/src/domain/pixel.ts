/**
 * What is known about one pixel of the grid.
 */
export interface PixelMetadata {
  color: string;
  author: string;
  timestamp: number;
  /** True while the pixel only exists in this browser, waiting for the server. */
  pending?: boolean;
}
