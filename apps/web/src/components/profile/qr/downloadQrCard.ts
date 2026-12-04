// Exports the QR card as a PNG: a rounded card in the chosen colour with the
// code, the brand mark in its middle and the nickname underneath. Drawn by hand
// on a canvas (no html-to-image dependency); the mark is taken from the card
// already on screen so its geometry never drifts from the component.

export interface QrCardImageOptions {
  /** Data URL of the rendered code (see useQrDataUrl). */
  qrSrc: string;
  /** Card colour, `#rrggbb`. */
  background: string;
  /** Module/label colour, `#rrggbb`. */
  ink: string;
  /** Nickname printed under the code, e.g. "@demo". */
  label: string;
  /** File name without extension. */
  fileName?: string;
}

const CARD_WIDTH = 1080;
const PADDING = 96;
const LABEL_BLOCK = 200;
const RADIUS = 84;
const FONT_STACK =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("image load failed"));
    image.src = src;
  });
}

/** The brand mark as a drawable image, recoloured to `color`. Serialised from
 *  the live SVG so the canvas copy is the exact same silhouette. */
async function markImage(color: string, size = 512): Promise<HTMLImageElement | null> {
  const node = document.querySelector<SVGSVGElement>("svg[data-gomo6-mark]");
  if (!node) return null;
  const clone = node.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute("class");
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(size));
  clone.setAttribute("height", String(size));
  clone.querySelectorAll("g").forEach((group) => {
    group.setAttribute("fill", color);
    group.setAttribute("stroke", color);
  });
  const markup = new XMLSerializer().serializeToString(clone);
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  try {
    return await loadImage(url);
  } catch {
    return null;
  }
}

/** File name for the card, derived from the nickname. */
export function qrCardFileName(label: string): string {
  const base = label.replace(/^@/, "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
  return `gomo6-qr-${base || "profile"}.png`;
}

/**
 * Paints the card into a PNG blob. Throws when the canvas/PNG pipeline is
 * unavailable — the caller turns that into a toast.
 */
export async function renderQrCardBlob({
  qrSrc,
  background,
  ink,
  label,
}: QrCardImageOptions): Promise<Blob> {
  const qrSize = CARD_WIDTH - PADDING * 2;
  const height = PADDING + qrSize + LABEL_BLOCK;

  const [qr, logo] = await Promise.all([loadImage(qrSrc), markImage(ink)]);

  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");

  // Rounded card on a transparent background, so the PNG drops into any chat.
  roundRectPath(ctx, 0, 0, CARD_WIDTH, height, RADIUS);
  ctx.fillStyle = background;
  ctx.fill();

  ctx.drawImage(qr, PADDING, PADDING, qrSize, qrSize);

  // Logo chip — a background-coloured square over the code's middle (the code
  // is rendered with error correction H, so the covered modules are rebuilt).
  if (logo) {
    const chip = qrSize * 0.23;
    const chipX = (CARD_WIDTH - chip) / 2;
    const chipY = PADDING + (qrSize - chip) / 2;
    roundRectPath(ctx, chipX, chipY, chip, chip, chip * 0.24);
    ctx.fillStyle = background;
    ctx.fill();
    const inner = chip * 0.66;
    ctx.drawImage(logo, chipX + (chip - inner) / 2, chipY + (chip - inner) / 2, inner, inner);
  }

  // Nickname — shrinks to fit instead of overflowing the card.
  const text = label.toUpperCase();
  const maxWidth = CARD_WIDTH - PADDING * 1.4;
  let fontSize = 66;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = ink;
  do {
    ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
    fontSize -= 4;
  } while (ctx.measureText(text).width > maxWidth && fontSize > 28);
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "6px";
  ctx.fillText(text, CARD_WIDTH / 2, PADDING + qrSize + 116);
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "0px";

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("png encoding failed");
  return blob;
}

/** Paints the card and saves it as a file. */
export async function downloadQrCardImage(options: QrCardImageOptions): Promise<void> {
  const blob = await renderQrCardBlob(options);

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = options.fileName || qrCardFileName(options.label);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give the browser a beat to start the download before revoking the blob.
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
