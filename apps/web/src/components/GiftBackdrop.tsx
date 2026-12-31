import type { CSSProperties } from "react";
import "./GiftBackdrop.css";

/** Global upgraded-gift backdrop palette (Telegram-style 4-colour backdrop). */
export interface GiftBackdropData {
  id?: string;
  name: string;
  center_color: string;
  edge_color: string;
  pattern_color: string;
  text_color: string;
  /** Drop weight in percent of the total (all weights sum to 100 in the launch set). */
  weight?: number;
}

export function giftBackdropCssVars(backdrop: GiftBackdropData): CSSProperties {
  return {
    "--gb-center": backdrop.center_color,
    "--gb-edge": backdrop.edge_color,
    "--gb-pattern": backdrop.pattern_color,
    "--gb-text": backdrop.text_color,
  } as CSSProperties;
}

/**
 * Absolute-fill backdrop layer: radial centre→edge gradient in the backdrop's
 * palette colours. Place inside a relative/overflow hidden container; the gift
 * artwork should sit on a higher stacking layer.
 */
export function GiftBackdropFill({
  backdrop,
}: {
  backdrop?: GiftBackdropData | null;
}) {
  if (!backdrop) return null;
  return (
    <span
      className="gift-backdrop-fill"
      style={giftBackdropCssVars(backdrop)}
      aria-hidden="true"
    />
  );
}
