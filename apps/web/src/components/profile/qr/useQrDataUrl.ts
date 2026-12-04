import { useEffect, useState } from "react";
import QRCode from "qrcode";

interface QrDataUrlOptions {
  /** Module colour (dark). */
  dark: string;
  /** Background colour (light) — must match the card so the quiet zone blends. */
  light: string;
  /** Skip generation entirely while the page is closed. */
  enabled?: boolean;
}

/**
 * Renders the payload into a PNG data URL. Re-renders whenever the payload or
 * the colours change, but keeps the previous image on screen while the new one
 * is generated so colour picking never flickers back to the skeleton.
 */
export function useQrDataUrl(text: string, { dark, light, enabled = true }: QrDataUrlOptions): string | null {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !text) {
      setSrc(null);
      return;
    }
    let alive = true;
    QRCode.toDataURL(text, {
      errorCorrectionLevel: "H",
      // Two modules of quiet zone; the card's own padding adds the rest.
      margin: 2,
      // Rendered well above the largest on-screen box (and the 1:1 download
      // card), so the modules stay crisp at every size.
      width: 1024,
      color: { dark, light },
    })
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => {
        if (alive) setSrc(null);
      });
    return () => {
      alive = false;
    };
  }, [text, dark, light, enabled]);

  return src;
}
