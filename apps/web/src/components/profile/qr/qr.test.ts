import { describe, it, expect } from "vitest";
import {
  DEFAULT_QR_COLOR,
  QR_CARD_COLORS,
  contrastRatio,
  parseHex,
  profileQrLabel,
  profileQrPayload,
  qrDesignFromCustomization,
  qrInkColor,
  qrPatternTiles,
  relativeLuminance,
} from "./qr";

describe("qr colour maths", () => {
  it("parses six-digit hex with or without a leading #", () => {
    expect(parseHex("#dbeafe")).toEqual({ r: 219, g: 234, b: 254 });
    expect(parseHex("dbeafe")).toEqual({ r: 219, g: 234, b: 254 });
    expect(parseHex("#fff")).toBeNull();
    expect(parseHex("nope")).toBeNull();
  });

  it("orders luminance light > dark", () => {
    expect(relativeLuminance("#ffffff")).toBeGreaterThan(relativeLuminance("#000000"));
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 0);
  });

  it("keeps a scannable module colour on every offered card colour", () => {
    for (const color of QR_CARD_COLORS) {
      const ink = qrInkColor(color);
      expect(parseHex(ink)).not.toBeNull();
      // AAA for text and far above what a decoder needs.
      expect(contrastRatio(ink, color)).toBeGreaterThanOrEqual(7);
    }
  });

  it("keeps the hue of the card (no flat black for tinted cards)", () => {
    // A blue card yields a blue ink: the blue channel must dominate.
    const ink = parseHex(qrInkColor("#dbeafe"))!;
    expect(ink.b).toBeGreaterThan(ink.r);
    expect(ink.b).toBeGreaterThan(ink.g);
  });

  it("falls back to a dark default for an invalid colour", () => {
    expect(qrInkColor("not-a-colour")).toBe("#18181b");
  });
});

describe("profileQrPayload", () => {
  it("prefers the public number over the UUID", () => {
    const url = profileQrPayload({ id: "uuid-1", public_id: 42, username: "demo" }, "https://gomo6.example");
    expect(url).toBe("https://gomo6.example/profile/42");
  });

  it("falls back to the UUID when no public number was issued", () => {
    const url = profileQrPayload({ id: "uuid-1", public_id: null, username: "demo" }, "https://gomo6.example");
    expect(url).toBe("https://gomo6.example/profile/uuid-1");
  });

  it("labels the card with @username, or the display name without one", () => {
    expect(profileQrLabel({ id: "1", username: "demo" })).toBe("@demo");
    expect(profileQrLabel({ id: "1", username: null, display_name: "Демо Аккаунт" })).toBe("Демо Аккаунт");
    expect(profileQrLabel({ id: "1" })).toBe("gomo6");
  });
});

describe("qrPatternTiles", () => {
  it("is deterministic for the same profile", () => {
    expect(qrPatternTiles("user-1")).toEqual(qrPatternTiles("user-1"));
  });

  it("differs between profiles and covers the viewport", () => {
    const a = qrPatternTiles("user-1");
    const b = qrPatternTiles("user-2");
    expect(a).not.toEqual(b);
    expect(a.length).toBeGreaterThan(24);
    for (const tile of a) {
      expect(tile.left).toBeGreaterThan(0);
      expect(tile.left).toBeLessThan(100);
      expect(tile.top).toBeGreaterThan(0);
      expect(tile.top).toBeLessThan(100);
      expect(tile.size).toBeGreaterThan(0);
      expect(Math.abs(tile.rotate)).toBeLessThanOrEqual(22);
    }
  });
});

describe("qrDesignFromCustomization", () => {
  it("falls back to the default skin when the owner never customised it", () => {
    expect(qrDesignFromCustomization(null)).toEqual({ color: DEFAULT_QR_COLOR, emojiId: null });
    expect(qrDesignFromCustomization({})).toEqual({ color: DEFAULT_QR_COLOR, emojiId: null });
  });

  it("projects the owner's stored design", () => {
    expect(qrDesignFromCustomization({
      qr_color: "#dbeafe",
      qr_emoji_id: "8e83cafc-1863-4c9a-bbd3-756c5c768bc9",
    })).toEqual({ color: "#dbeafe", emojiId: "8e83cafc-1863-4c9a-bbd3-756c5c768bc9" });
  });

  it("ignores malformed values instead of rendering a broken card", () => {
    expect(qrDesignFromCustomization({ qr_color: "rebeccapurple", qr_emoji_id: "not-a-uuid" }))
      .toEqual({ color: DEFAULT_QR_COLOR, emojiId: null });
  });
});
