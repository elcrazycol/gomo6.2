// ─── Text plates over a photo ───────────────────────────────────────────────
// One layout routine feeds both the canvas bake and the on-screen hit boxes, so
// what the reader drags is exactly what gets exported — line breaks included.
import { roundRectPath } from "./canvas";
import type { TextFont, TextOverlay, TextStyle } from "./types";

const FONT_STACKS: Record<TextFont, string> = {
  inter: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  heavy: '"Arial Black", Impact, "Haettenschweiler", system-ui, sans-serif',
};

export const TEXT_FONTS: { id: TextFont; label: string }[] = [
  { id: "inter", label: "Inter" },
  { id: "serif", label: "Serif" },
  { id: "mono", label: "Mono" },
  { id: "heavy", label: "Heavy" },
];

export const TEXT_STYLES: { id: TextStyle; label: string }[] = [
  { id: "plate", label: "Плашка" },
  { id: "outline", label: "Контур" },
  { id: "plain", label: "Текст" },
];

export function cssFont(font: TextFont, size: number, weight = 700): string {
  return `${weight} ${size}px ${FONT_STACKS[font]}`;
}

/** Just the family stack, for CSS that already sets its own size. */
export function fontFamily(font: TextFont): string {
  return FONT_STACKS[font];
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  if (typeof document === "undefined") {
    measureCtx = null;
    return null;
  }
  measureCtx = document.createElement("canvas").getContext("2d");
  return measureCtx;
}

/** Width of one line. Falls back to an estimate where canvas text is missing
    (jsdom), so wrapping still works in tests. */
export function measureLine(text: string, font: TextFont, size: number): number {
  const ctx = getMeasureCtx();
  if (!ctx) return text.length * size * 0.56;
  ctx.font = cssFont(font, size);
  return ctx.measureText(text).width;
}

export type TextLayout = {
  lines: string[];
  /** Plate size in image pixels, padding included. */
  width: number;
  height: number;
  padX: number;
  padY: number;
  lineHeight: number;
  fontCss: string;
};

/** Wraps and measures one plate at the given image width. */
export function layoutText(text: TextOverlay, imageWidth: number): TextLayout {
  const size = Math.max(8, text.size);
  const fontCss = cssFont(text.font, size);
  const padX = size * (text.style === "plate" ? 0.42 : 0.14);
  const padY = size * (text.style === "plate" ? 0.26 : 0.1);
  const lineHeight = size * 1.24;
  const maxLine = Math.max(size * 2, imageWidth * 0.82 - padX * 2);

  const lines: string[] = [];
  for (const paragraph of text.text.split("\n")) {
    if (!paragraph.trim()) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && measureLine(candidate, text.font, size) > maxLine) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    lines.push(current);
  }
  if (lines.length === 0) lines.push("");

  let widest = 0;
  for (const line of lines) widest = Math.max(widest, measureLine(line, text.font, size));

  return {
    lines,
    width: Math.max(size, widest + padX * 2),
    height: lines.length * lineHeight + padY * 2,
    padX,
    padY,
    lineHeight,
    fontCss,
  };
}

/** Draws one plate centred on its normalized position. */
export function drawText(
  ctx: CanvasRenderingContext2D,
  text: TextOverlay,
  imageWidth: number,
  imageHeight: number,
): void {
  const layout = layoutText(text, imageWidth);
  const cx = text.x * imageWidth;
  const cy = text.y * imageHeight;

  ctx.save();
  ctx.translate(cx, cy);
  if (text.rotation) ctx.rotate((text.rotation * Math.PI) / 180);

  const left = -layout.width / 2;
  const top = -layout.height / 2;

  if (text.style === "plate") {
    ctx.fillStyle = text.background;
    roundRectPath(ctx, left, top, layout.width, layout.height, Math.min(layout.width, layout.height) * 0.3);
    ctx.fill();
  }

  ctx.font = layout.fontCss;
  ctx.textBaseline = "middle";
  ctx.textAlign = text.align;
  const anchorX = text.align === "left"
    ? left + layout.padX
    : text.align === "right"
      ? left + layout.width - layout.padX
      : 0;

  layout.lines.forEach((line, index) => {
    const y = top + layout.padY + layout.lineHeight * (index + 0.5);
    if (text.style === "outline") {
      ctx.lineWidth = text.size * 0.18;
      ctx.strokeStyle = text.background;
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.strokeText(line, anchorX, y);
    } else if (text.style === "plain") {
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = text.size * 0.35;
      ctx.shadowOffsetY = text.size * 0.06;
    }
    ctx.fillStyle = text.color;
    ctx.fillText(line, anchorX, y);
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  });

  ctx.restore();
}

export function drawTexts(
  ctx: CanvasRenderingContext2D,
  texts: TextOverlay[],
  imageWidth: number,
  imageHeight: number,
): void {
  texts.forEach((text) => drawText(ctx, text, imageWidth, imageHeight));
}
