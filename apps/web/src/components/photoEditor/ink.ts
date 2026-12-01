// ─── Ink layer: strokes as data, replayed on demand ─────────────────────────
// Strokes are kept as vectors instead of bitmap snapshots: undo is a replay of
// the remaining list, memory stays tiny, and a blur stroke re-derives its blurred
// source from the photo plus everything drawn before it — so a replay is
// pixel-identical to the live drawing.
import { blurLayerOf, compositeCanvas } from "./canvas";
import { drawTexts } from "./textLayout";
import type { Point, Stroke, TextOverlay } from "./types";

/** Quadratic smoothing through the midpoints of the sampled pointer path. */
function tracePath(ctx: CanvasRenderingContext2D, points: Point[]): void {
  if (points.length === 0) return;
  ctx.beginPath();
  if (points.length === 1) {
    ctx.moveTo(points[0].x, points[0].y);
    ctx.lineTo(points[0].x + 0.01, points[0].y);
    return;
  }
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i += 1) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);
}

/** Arrow head at the release point, oriented along the tail of the stroke. */
function traceArrowHead(ctx: CanvasRenderingContext2D, points: Point[], size: number): void {
  if (points.length < 2) return;
  const tip = points[points.length - 1];
  let tail = points[0];
  for (let i = points.length - 2; i >= 0; i -= 1) {
    if (Math.hypot(points[i].x - tip.x, points[i].y - tip.y) > size * 0.5) {
      tail = points[i];
      break;
    }
  }
  const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
  const length = Math.max(size * 3.4, 16);
  const spread = Math.PI / 7;
  ctx.beginPath();
  ctx.moveTo(tip.x - length * Math.cos(angle - spread), tip.y - length * Math.sin(angle - spread));
  ctx.lineTo(tip.x, tip.y);
  ctx.lineTo(tip.x - length * Math.cos(angle + spread), tip.y - length * Math.sin(angle + spread));
  ctx.stroke();
}

function stampBlur(
  ctx: CanvasRenderingContext2D,
  layer: HTMLCanvasElement,
  x: number,
  y: number,
  radius: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, radius), 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
}

function stampBlurAlong(
  ctx: CanvasRenderingContext2D,
  layer: HTMLCanvasElement,
  points: Point[],
  radius: number,
): void {
  if (points.length === 0) return;
  stampBlur(ctx, layer, points[0].x, points[0].y, radius);
  for (let i = 1; i < points.length; i += 1) {
    const from = points[i - 1];
    const to = points[i];
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.ceil(distance / Math.max(2, radius / 2)));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      stampBlur(ctx, layer, from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, radius);
    }
  }
}

/**
 * Applies one stroke onto the ink canvas. `photo` is the untouched image: the
 * blur brush blurs the photo *with everything drawn so far*, so the layer has to
 * be rebuilt from the current ink state.
 */
export function applyStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  photo: HTMLCanvasElement,
): void {
  const points = stroke.points;
  if (points.length === 0) return;

  if (stroke.tool === "blur") {
    const composite = compositeCanvas(photo, ctx.canvas);
    const layer = blurLayerOf(composite, stroke.size);
    if (!layer) return;
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    stampBlurAlong(ctx, layer, points, stroke.size / 2);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = stroke.size;
  ctx.strokeStyle = stroke.color;
  ctx.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
  tracePath(ctx, points);
  ctx.stroke();
  if (stroke.tool === "arrow") traceArrowHead(ctx, points, stroke.size);
  ctx.restore();
}

/** Blur stamp layer for a stroke that is about to start. */
export function blurLayerFor(
  photo: HTMLCanvasElement,
  ink: HTMLCanvasElement,
  brushSize: number,
): HTMLCanvasElement | null {
  return blurLayerOf(compositeCanvas(photo, ink), brushSize);
}

/**
 * Incremental live segment while the finger is down. Straight lines only: the
 * committed stroke is replayed with smoothing (and an arrow head) on release,
 * so the live pass only has to keep up with the pointer.
 */
export function drawSegment(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  from: Point,
  to: Point,
  blurLayer: HTMLCanvasElement | null,
): void {
  if (stroke.tool === "blur") {
    if (blurLayer) stampBlurAlong(ctx, blurLayer, [from, to], stroke.size / 2);
    return;
  }
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = stroke.size;
  ctx.strokeStyle = stroke.color;
  ctx.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.restore();
}

/** Rebuilds the whole ink layer from scratch (undo, redo, committed stroke). */
export function renderInk(
  ctx: CanvasRenderingContext2D,
  strokes: Stroke[],
  photo: HTMLCanvasElement,
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
  strokes.forEach((stroke) => applyStroke(ctx, stroke, photo));
}

/** Photo + ink + text plates, at the photo's own resolution. */
export function bakePaint(
  photo: HTMLCanvasElement,
  strokes: Stroke[],
  texts: TextOverlay[],
): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = photo.width;
  out.height = photo.height;
  const ctx = out.getContext("2d");
  if (!ctx) return out;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(photo, 0, 0);

  const ink = document.createElement("canvas");
  ink.width = photo.width;
  ink.height = photo.height;
  const inkCtx = ink.getContext("2d");
  if (inkCtx) {
    renderInk(inkCtx, strokes, photo);
    ctx.drawImage(ink, 0, 0);
  }
  drawTexts(ctx, texts, photo.width, photo.height);
  return out;
}
