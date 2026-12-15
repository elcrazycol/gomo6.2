// ─── Profile QR code — pure helpers ─────────────────────────────────────────
// DOM-free: the colour math, the payload builder, the owner's saved design and
// the background pattern are all unit-testable without a browser.
//
// The card is scannable by construction: the palette is deliberately light, and
// the module colour is derived from the chosen background (deep tint of the same
// hue) with a WCAG contrast floor, so a confident colour pick can never produce
// a code a camera cannot read.

import { profileUrl } from "@/utils/entityUrl";

/** The slice of a profile row a QR page needs. */
export interface QrProfileLike {
  id: string;
  public_id?: number | null;
  username?: string | null;
  display_name?: string | null;
}

/** Card colours offered by the «краска» panel — all light enough to stay
 *  scannable with a dark module colour. */
export const QR_CARD_COLORS: readonly string[] = [
  "#ffffff",
  "#f4f4f5",
  "#ffe4e6",
  "#ffedd5",
  "#fef9c3",
  "#dcfce7",
  "#ccfbf1",
  "#dbeafe",
  "#ede9fe",
  "#fce7f3",
];

export const DEFAULT_QR_COLOR = "#ffffff";

// ─── Colour ────────────────────────────────────────────────────────────────

interface Rgb { r: number; g: number; b: number }
interface Hsl { h: number; s: number; l: number }

const HEX_RE = /^#?([0-9a-f]{6})$/i;

export function parseHex(value: string): Rgb | null {
  const match = HEX_RE.exec(value?.trim() ?? "");
  if (!match) return null;
  const int = parseInt(match[1], 16);
  return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 };
}

const toHex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");

export const rgbToHex = ({ r, g, b }: Rgb): string => `#${toHex(r)}${toHex(g)}${toHex(b)}`;

function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;
  if (delta === 0) return { h: 0, s: 0, l: l * 100 };
  const s = delta / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) h = ((gn - bn) / delta) % 6;
  else if (max === gn) h = (bn - rn) / delta + 2;
  else h = (rn - gn) / delta + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s: s * 100, l: l * 100 };
}

function hslToRgb({ h, s, l }: Hsl): Rgb {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

/** WCAG relative luminance of an sRGB colour. */
export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

/** WCAG contrast ratio between two `#rrggbb` colours (1…21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [light, dark] = la >= lb ? [la, lb] : [lb, la];
  return (light + 0.05) / (dark + 0.05);
}

/** Module colour for a card background: the background's own hue, taken deep
 *  enough to clear a 7:1 contrast floor (AAA for normal text, comfortably above
 *  what any QR decoder needs). */
export function qrInkColor(background: string): string {
  const rgb = parseHex(background);
  if (!rgb) return "#18181b";
  const hsl = rgbToHsl(rgb);
  for (const l of [14, 10, 7, 4, 0]) {
    const candidate = rgbToHex(hslToRgb({ ...hsl, l }));
    if (contrastRatio(candidate, background) >= 7) return candidate;
  }
  return "#000000";
}

// ─── Payload ───────────────────────────────────────────────────────────────

/** Absolute URL the code opens — the same /profile/<number-or-uuid> a link
 *  would use (see utils/entityUrl). */
export function profileQrPayload(profile: QrProfileLike, origin?: string): string {
  const base = origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  const path = profileUrl(profile);
  return path ? `${base}${path}` : base;
}

/** The name printed under the code: @username, or the display name when the
 *  row carries no username. */
export function profileQrLabel(profile: QrProfileLike): string {
  const username = profile.username?.trim();
  if (username) return `@${username}`;
  return profile.display_name?.trim() || "gomo6";
}

// ─── Background pattern ────────────────────────────────────────────────────

export interface QrPatternTile {
  /** Position in percent of the viewport. */
  left: number;
  top: number;
  /** Tile size in px. */
  size: number;
  /** Rotation in degrees. */
  rotate: number;
  /** Stable 0…1 value for per-tile opacity jitter. */
  jitter: number;
}

const PATTERN_COLUMNS = 6;
const PATTERN_ROWS = 8;

/** Deterministic 32-bit PRNG so the wallpaper does not reshuffle on re-render. */
function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** A jittered grid of tiles covering the whole screen. Seeded by the profile so
 *  two profiles never share the same wallpaper. */
export function qrPatternTiles(seed: string): QrPatternTile[] {
  const random = mulberry32(hashSeed(seed || "gomo6"));
  const tiles: QrPatternTile[] = [];
  for (let row = 0; row < PATTERN_ROWS; row += 1) {
    for (let col = 0; col < PATTERN_COLUMNS; col += 1) {
      const jitterX = (random() - 0.5) * 0.7;
      const jitterY = (random() - 0.5) * 0.7;
      tiles.push({
        left: ((col + 0.5 + jitterX) / PATTERN_COLUMNS) * 100,
        top: ((row + 0.5 + jitterY) / PATTERN_ROWS) * 100,
        size: 18 + random() * 22,
        rotate: -22 + random() * 44,
        jitter: random(),
      });
    }
  }
  return tiles;
}

// ─── The owner's design ─────────────────────────────────────────────────────

/** The skin of the QR card: the colour and the custom emoji wallpaper. Stored
 *  on the OWNER's profile (profile_customization.qr_color / qr_emoji_id) so
 *  every visitor sees the design they picked. */
export interface QrDesign {
  color: string;
  emojiId: string | null;
}

export const DEFAULT_QR_DESIGN: QrDesign = { color: DEFAULT_QR_COLOR, emojiId: null };

/** The subset of the owner's customization the QR page reads. */
export interface QrCustomizationLike {
  qr_color?: string | null;
  qr_emoji_id?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Project the owner's stored customization onto a design, tolerating legacy
 *  rows (missing columns) and any value the server would have rejected. */
export function qrDesignFromCustomization(customization?: QrCustomizationLike | null): QrDesign {
  const color = typeof customization?.qr_color === "string" && parseHex(customization.qr_color)
    ? customization.qr_color
    : DEFAULT_QR_COLOR;
  const emojiId = typeof customization?.qr_emoji_id === "string" && UUID_RE.test(customization.qr_emoji_id)
    ? customization.qr_emoji_id
    : null;
  return { color, emojiId };
}
