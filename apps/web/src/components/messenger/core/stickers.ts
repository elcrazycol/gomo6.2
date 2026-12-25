import type { StickerMessagePayload } from "../types";

export interface ParsedSticker {
  stickerId: string;
  packId: string | null;
  imageUrl: string;
  name: string;
  isAnimated: boolean;
}

/** Extracts a sticker snapshot from a message payload, or null for non-sticker messages. */
export function parseStickerPayload(payload?: Record<string, unknown> | null): ParsedSticker | null {
  if (!payload || typeof payload.sticker_id !== "string" || !payload.sticker_id) return null;
  if (typeof payload.image_url !== "string" || !payload.image_url) return null;
  return {
    stickerId: payload.sticker_id,
    packId: typeof payload.pack_id === "string" ? payload.pack_id : null,
    imageUrl: payload.image_url,
    name: typeof payload.name === "string" && payload.name ? payload.name : "Стикер",
    isAnimated: payload.is_animated === true,
  };
}

export function stickerPayloadFrom(payload: StickerMessagePayload): Record<string, unknown> {
  return { ...payload };
}
