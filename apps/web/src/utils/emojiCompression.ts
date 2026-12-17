const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_DIMENSION = 512;
// Keep the client output comfortably below the server's static cap so the
// backend can preserve an already-normalized WebP without re-encoding it.
const TARGET_OUTPUT_BYTES = 480 * 1024;

export interface CompressionResult {
  file: File;
  width: number;
  height: number;
  isAnimated: boolean;
  originalBytes: number;
  outputBytes: number;
}

const isAnimatedType = (type: string) => type === 'image/gif' || type === 'image/webp';

/** Detect animation without decoding/re-encoding the asset. Canvas only draws
 * the first frame, so this distinction must happen before processing. */
async function detectAnimation(file: File): Promise<boolean> {
  if (file.type === 'image/gif') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 13) return true;
    let offset = 13;
    const packed = bytes[10];
    if (packed & 0x80) offset += 3 * (2 ** ((packed & 0x07) + 1));
    let frames = 0;
    while (offset < bytes.length) {
      const marker = bytes[offset++];
      if (marker === 0x2c) {
        if (offset + 9 > bytes.length) return true;
        frames++;
        const descriptorPacked = bytes[offset + 8];
        offset += 9;
        if (descriptorPacked & 0x80) offset += 3 * (2 ** ((descriptorPacked & 0x07) + 1));
        if (offset >= bytes.length) return true;
        offset++; // LZW minimum code size.
        while (offset < bytes.length) {
          const blockSize = bytes[offset++];
          if (blockSize === 0) break;
          offset += blockSize;
        }
        if (frames > 1) return true;
      } else if (marker === 0x21) {
        if (offset >= bytes.length) return true;
        offset++;
        while (offset < bytes.length) {
          const blockSize = bytes[offset++];
          if (blockSize === 0) break;
          offset += blockSize;
        }
      } else if (marker === 0x3b) {
        return false;
      } else {
        return true;
      }
    }
    return true;
  }

  if (file.type === 'image/webp') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 16 || String.fromCharCode(...bytes.slice(0, 4)) !== 'RIFF' || String.fromCharCode(...bytes.slice(8, 12)) !== 'WEBP') return true;
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const chunk = String.fromCharCode(...bytes.slice(offset, offset + 4));
      const size = bytes[offset + 4] | (bytes[offset + 5] << 8) | (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24);
      if (chunk === 'ANIM') return true;
      if (chunk === 'VP8X' && offset + 9 < bytes.length) return (bytes[offset + 8] & 0x02) !== 0;
      offset += 8 + size + (size & 1);
    }
  }
  return file.type === 'image/gif';
}

type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
};

async function decodeImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
        premultiplyAlpha: 'default',
      });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Fall back to HTMLImageElement (older browsers without EXIF-aware bitmaps).
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (!img.naturalWidth || !img.naturalHeight) {
        reject(new Error('Не удалось прочитать изображение'));
        return;
      }
      resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Не удалось прочитать изображение'));
    };
    img.src = url;
  });
}

const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality));

/**
 * Normalizes a static image locally so uploads are small and instant: the long
 * edge is capped at 512px and the image is encoded as WebP (alpha preserved) or
 * JPEG (photos). High-resolution sources are compressed automatically — the
 * user is never asked to resize anything themselves.
 */
async function processStaticEmoji(file: File): Promise<CompressionResult> {
  const decoded = await decodeImage(file);
  try {
    const scale = Math.min(1, MAX_DIMENSION / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Браузер не поддерживает обработку изображения');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(decoded.source, 0, 0, width, height);

    let outputType = 'image/webp';
    let extension = 'webp';
    let blob: Blob | null = null;

    if (file.type === 'image/jpeg') {
      outputType = 'image/jpeg';
      extension = 'jpg';
      for (const quality of [0.9, 0.82, 0.74, 0.66]) {
        blob = await canvasToBlob(canvas, outputType, quality);
        if (blob && blob.size <= TARGET_OUTPUT_BYTES) break;
      }
    } else {
      for (const quality of [0.9, 0.82, 0.74, 0.66]) {
        const candidate = await canvasToBlob(canvas, 'image/webp', quality);
        // Some browsers silently fall back to PNG when WebP encoding is
        // unavailable; only accept a real WebP blob.
        if (candidate && candidate.size > 0 && candidate.type === 'image/webp') {
          blob = candidate;
          if (blob.size <= TARGET_OUTPUT_BYTES) break;
        } else {
          blob = null;
          break;
        }
      }
      if (!blob) {
        // Very old browser without WebP encoding: keep alpha with PNG, or use
        // JPEG for photographic inputs.
        if (file.type === 'image/jpeg') {
          outputType = 'image/jpeg';
          extension = 'jpg';
          blob = await canvasToBlob(canvas, outputType, 0.9);
        } else {
          outputType = 'image/png';
          extension = 'png';
          blob = await canvasToBlob(canvas, outputType, 1);
        }
      }
    }
    if (!blob || blob.size === 0) throw new Error('Не удалось сжать изображение');

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'emoji';
    const outputFile = new File([blob], `${baseName}.${extension}`, {
      type: outputType,
      lastModified: Date.now(),
    });
    return {
      file: outputFile,
      width,
      height,
      isAnimated: false,
      originalBytes: file.size,
      outputBytes: outputFile.size,
    };
  } finally {
    decoded.close?.();
  }
}

/**
 * Animated GIF/WebP cannot be re-encoded with canvas without destroying the
 * animation. The upload pipeline (and our backend) handles them specially, so
 * they pass through untouched up to a generous source cap.
 */
async function processAnimatedEmoji(file: File): Promise<CompressionResult> {
  const decoded = await decodeImage(file).catch(() => null);
  let width = 0;
  let height = 0;
  if (decoded) {
    width = decoded.width;
    height = decoded.height;
    decoded.close?.();
  } else {
    const url = URL.createObjectURL(file);
    try {
      width = await new Promise<number>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img.naturalWidth || 0);
        img.onerror = () => resolve(0);
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return {
    file,
    width,
    height,
    isAnimated: true,
    originalBytes: file.size,
    outputBytes: file.size,
  };
}

export async function processEmojiImage(file: File): Promise<CompressionResult> {
  const validation = validateEmojiFile(file);
  if (!validation.valid) throw new Error(validation.error || 'Invalid file');
  return isAnimatedType(file.type) && await detectAnimation(file)
    ? processAnimatedEmoji(file)
    : processStaticEmoji(file);
}

export function validateEmojiFile(file: File): { valid: boolean; error?: string } {
  const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (!allowedTypes.includes(file.type)) {
    return { valid: false, error: 'Поддерживаются PNG, JPG, WebP и GIF.' };
  }
  if (file.size === 0) {
    return { valid: false, error: 'Файл пустой.' };
  }
  if (file.size > MAX_SOURCE_BYTES) {
    return {
      valid: false,
      error: `Файл слишком большой: ${(file.size / 1024 / 1024).toFixed(1)} МБ (максимум ${MAX_SOURCE_BYTES / 1024 / 1024} МБ)`,
    };
  }
  return { valid: true };
}

export const EMOJI_LIMITS = {
  maxDimension: MAX_DIMENSION,
  animatedMaxBytes: 2 * 1024 * 1024,
} as const;
