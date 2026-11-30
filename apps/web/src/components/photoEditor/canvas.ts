// ─── Canvas primitives shared by every photo-editor screen ──────────────────

/** Longest side of the exported photo. The upload pipeline caps at 2560 too. */
export const MAX_EDIT_DIMENSION = 2560;
/**
 * Mobile GPUs cap source textures well below desktop (usually 4096px): a single
 * drawImage of a larger decoded image paints nothing (black) on Android
 * Chrome/WebView and can exhaust iOS memory. Downscale such sources first.
 */
const SAFE_TEXTURE_DIMENSION = 4096;

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve(img);
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Не удалось загрузить изображение"));
    };
    img.onload = done;
    img.onerror = fail;
    img.src = src;
    // decode() resolves once the image is fully decoded (and works in jsdom
    // tests where onload never fires); onload stays as the browser fallback.
    if (typeof img.decode === "function") {
      img.decode().then(done).catch(() => {
        if (!settled) fail();
      });
    }
  });
}

/** Draw `img` at `dw×dh`, halving the source first when it exceeds the safe
    texture size so no single drawImage uploads an oversized texture. */
export function drawImageScaled(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): void {
  let source: CanvasImageSource = img;
  let sw = img instanceof HTMLImageElement ? img.naturalWidth : (img as HTMLCanvasElement).width;
  let sh = img instanceof HTMLImageElement ? img.naturalHeight : (img as HTMLCanvasElement).height;
  if (!sw || !sh) {
    ctx.drawImage(img, dx, dy, dw, dh);
    return;
  }
  while (sw > SAFE_TEXTURE_DIMENSION || sh > SAFE_TEXTURE_DIMENSION) {
    const nw = Math.max(1, Math.round(sw / 2));
    const nh = Math.max(1, Math.round(sh / 2));
    const step = document.createElement("canvas");
    step.width = nw;
    step.height = nh;
    const stepCtx = step.getContext("2d");
    if (!stepCtx) break;
    stepCtx.drawImage(source, 0, 0, nw, nh);
    source = step;
    sw = nw;
    sh = nh;
  }
  ctx.drawImage(source, dx, dy, dw, dh);
}

export type Orientation = {
  /** Fine rotation in degrees (-45..45). */
  angle: number;
  /** Quarter turns (0..3), applied before the fine angle. */
  rotate90: number;
  mirror: boolean;
};

export const IDENTITY_ORIENTATION: Orientation = { angle: 0, rotate90: 0, mirror: false };

/** Bounding box of a `w×h` rect rotated by `rotate90*90 + angle`. */
export function orientedSize(w: number, h: number, angle: number, rotate90: number): { w: number; h: number } {
  const radians = (((rotate90 % 4) * 90 + angle) * Math.PI) / 180;
  const c = Math.abs(Math.cos(radians));
  const s = Math.abs(Math.sin(radians));
  return { w: w * c + h * s, h: w * s + h * c };
}

/**
 * Renders the photo mirrored / rotated into a fresh canvas whose size is the
 * rotated bounding box (so a quarter turn never leaves empty corners).
 *
 * The photo is also scaled up just enough for the rotated rect to cover that
 * whole box: a straightened photo must never show empty corners inside the crop
 * frame — Telegram zooms the same way. `maxDim` caps the long side, so the crop
 * screen can preview at a small size and bake at full resolution with the exact
 * same geometry.
 */
export function renderOriented(
  img: HTMLImageElement,
  orientation: Orientation,
  maxDim: number,
): HTMLCanvasElement {
  const { angle, rotate90, mirror } = orientation;
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  const radians = (((rotate90 % 4) * 90 + angle) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const boxW = Math.max(1, sw * cos + sh * sin);
  const boxH = Math.max(1, sw * sin + sh * cos);

  // Smallest scale at which every corner of the output box lands inside the
  // (rotated) photo rect.
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  let cover = 1;
  for (const [x, y] of [
    [boxW / 2, boxH / 2],
    [-boxW / 2, boxH / 2],
    [boxW / 2, -boxH / 2],
    [-boxW / 2, -boxH / 2],
  ]) {
    const localX = x * c + y * s;
    const localY = -x * s + y * c;
    cover = Math.max(cover, (2 * Math.abs(localX)) / sw, (2 * Math.abs(localY)) / sh);
  }

  const scale = Math.min(1, maxDim / Math.max(boxW, boxH));
  const width = Math.max(1, Math.round(boxW * scale));
  const height = Math.max(1, Math.round(boxH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(width / 2, height / 2);
  ctx.rotate(radians);
  if (mirror) ctx.scale(-1, 1);
  const drawW = sw * cover * scale;
  const drawH = sh * cover * scale;
  drawImageScaled(ctx, img, -drawW / 2, -drawH / 2, drawW, drawH);
  return canvas;
}

/** Copies a pixel rect of `source` into a new canvas. */
export function cropCanvas(
  source: HTMLCanvasElement,
  box: { x: number; y: number; w: number; h: number },
): HTMLCanvasElement {
  const x = Math.max(0, Math.round(box.x));
  const y = Math.max(0, Math.round(box.y));
  const w = Math.max(1, Math.min(Math.round(box.w), source.width - x));
  const h = Math.max(1, Math.min(Math.round(box.h), source.height - y));
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");
  if (!ctx) return out;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, x, y, w, h, 0, 0, w, h);
  return out;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("readAsDataURL failed"));
    reader.readAsDataURL(blob);
  });
}

/** Encodes a canvas to a PNG data URL without blocking the calling task. */
export function canvasToDataUrl(canvas: HTMLCanvasElement): Promise<string> {
  const fallback = () => Promise.resolve(canvas.toDataURL("image/png"));
  if (typeof canvas.toBlob === "function") {
    try {
      return new Promise<string>((resolve) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blobToDataUrl(blob));
          else resolve(canvas.toDataURL("image/png"));
        }, "image/png");
      });
    } catch {
      // fall through
    }
  }
  return fallback();
}

export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/** Composite of the photo and everything already inked on it. */
export function compositeCanvas(photo: HTMLCanvasElement, ink: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = photo.width;
  out.height = photo.height;
  const ctx = out.getContext("2d");
  if (!ctx) return out;
  ctx.drawImage(photo, 0, 0);
  ctx.drawImage(ink, 0, 0);
  return out;
}

/**
 * Blurred copy of `source` for the blur brush. Uses a downscale-then-upscale
 * pass instead of `ctx.filter`, which Safari/iOS does not support. The factor
 * derives from the brush size, so the same brush looks the same on any photo.
 */
export function blurLayerOf(source: HTMLCanvasElement, brushSize: number): HTMLCanvasElement | null {
  const factor = Math.max(0.03, Math.min(0.5, 2.5 / Math.max(1, brushSize)));
  const tw = Math.max(1, Math.round(source.width * factor));
  const th = Math.max(1, Math.round(source.height * factor));
  const small = document.createElement("canvas");
  small.width = tw;
  small.height = th;
  const sctx = small.getContext("2d");
  if (!sctx) return null;
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(source, 0, 0, tw, th);

  const blur = document.createElement("canvas");
  blur.width = source.width;
  blur.height = source.height;
  const bctx = blur.getContext("2d");
  if (!bctx) return null;
  bctx.imageSmoothingEnabled = true;
  bctx.imageSmoothingQuality = "high";
  bctx.drawImage(small, 0, 0, source.width, source.height);
  return blur;
}
