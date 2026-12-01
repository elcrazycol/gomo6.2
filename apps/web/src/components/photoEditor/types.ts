// ─── Photo editor model ─────────────────────────────────────────────────────
// Everything the editor draws is kept as data (strokes + text plates), never as
// a baked bitmap, until the reader leaves the screen. That keeps undo exact,
// lets a text plate be dragged after it was typed, and means the full-resolution
// bake happens once instead of on every gesture.

export type Point = { x: number; y: number };

export type StrokeTool = "marker" | "arrow" | "blur" | "eraser";

/** One freehand stroke in image pixels. */
export type Stroke = {
  id: string;
  tool: StrokeTool;
  /** Line width in image pixels. */
  size: number;
  color: string;
  points: Point[];
};

export type TextFont = "inter" | "serif" | "mono" | "heavy";
/** Filled plate, outlined letters, or plain letters with a soft shadow. */
export type TextStyle = "plate" | "outline" | "plain";
export type TextAlign = "left" | "center" | "right";

/** One text plate over the photo. */
export type TextOverlay = {
  id: string;
  text: string;
  /** Center of the plate, normalized 0..1 against the image box. */
  x: number;
  y: number;
  /** Font size in image pixels. */
  size: number;
  /** Rotation in degrees. */
  rotation: number;
  color: string;
  /** Plate / outline colour. */
  background: string;
  style: TextStyle;
  align: TextAlign;
  font: TextFont;
};

export type CropState = {
  /** Normalized 0..1 rect inside the rotated photo box. */
  x: number;
  y: number;
  w: number;
  h: number;
};

export const FULL_CROP: CropState = { x: 0, y: 0, w: 1, h: 1 };

let sequence = 0;
export function newId(prefix: string): string {
  sequence += 1;
  return `${prefix}_${Date.now().toString(36)}_${sequence}_${Math.random().toString(36).slice(2, 6)}`;
}
