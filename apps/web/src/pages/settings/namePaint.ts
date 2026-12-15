/**
 * Nickname paint model.
 *
 * `username_css` stores a CSS declaration list; the studio edits a small typed
 * model (theme / solid / gradient) and serializes it back. Gradients are always
 * written through longhands (`background-image` + explicit text clip) so the
 * paint survives React updates without leaking over the name's box.
 */

export type NamePaint =
  | { mode: "theme" }
  | { mode: "solid"; color: string }
  | { mode: "gradient"; angle: number; stops: string[] };

export const NAME_MODE_OPTIONS = [
  { id: "theme", label: "Как в теме" },
  { id: "solid", label: "Цвет" },
  { id: "gradient", label: "Градиент" },
] as const;

export const MAX_GRADIENT_STOPS = 5;

const GRADIENT_TEXT =
  "-webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent";

/** `#rgb`, `#rrggbb`, `#rrggbbaa` or `rgb()/rgba()` → a 6-digit hex. */
export function toHexColor(value: string): string | null {
  const v = value.trim();
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i);
  if (hex) {
    const h = hex[1];
    return `#${(h.length === 3 ? h.split("").map((c) => c + c).join("") : h).toLowerCase()}`;
  }
  const rgb = v.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i);
  if (rgb) {
    const byte = (n: string) => Math.min(255, Math.max(0, Number(n))).toString(16).padStart(2, "0");
    return `#${byte(rgb[1])}${byte(rgb[2])}${byte(rgb[3])}`;
  }
  return null;
}

const normalizeAngle = (angle: number): number => ((Math.round(angle) % 360) + 360) % 360;

const DIRECTION_ANGLES: Record<string, number> = {
  "to top": 0,
  "to top right": 45,
  "to right top": 45,
  "to right": 90,
  "to bottom right": 135,
  "to right bottom": 135,
  "to bottom": 180,
  "to bottom left": 225,
  "to left bottom": 225,
  "to left": 270,
  "to top left": 315,
  "to left top": 315,
};

/** Split a CSS function body on top-level commas (rgb(...) stays intact). */
function splitTopLevel(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      out.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(value.slice(start).trim());
  return out.filter(Boolean);
}

/** The body of the first gradient function, with balanced parentheses. */
function extractGradientBody(css: string): string | null {
  const match = css.search(/(?:repeating-)?(?:linear|radial|conic)-gradient\(/i);
  if (match === -1) return null;
  const open = css.indexOf("(", match);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "(") depth += 1;
    else if (css[i] === ")") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return null;
}

const COLOR_TOKEN = /(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))/i;
const SOLID_RE = /(?:^|;)\s*color:\s*([^;]+)/i;

/** Convert any stored `username_css` into the editable model. */
export function parseNameCss(css: string): NamePaint {
  const raw = css.trim();
  if (!raw) return { mode: "theme" };

  const body = extractGradientBody(raw);
  if (body) {
    const parts = splitTopLevel(body);
    let angle = 90;
    let stopParts = parts;
    const first = parts[0]?.trim() ?? "";
    const deg = first.match(/^(-?\d+(?:\.\d+)?)deg$/i);
    if (deg) {
      angle = normalizeAngle(Number(deg[1]));
      stopParts = parts.slice(1);
    } else if (/^to\s+/i.test(first)) {
      const direction = DIRECTION_ANGLES[first.toLowerCase()];
      if (direction !== undefined) {
        angle = direction;
        stopParts = parts.slice(1);
      }
    }

    const stops = stopParts
      .map((part) => part.match(COLOR_TOKEN)?.[0] ?? "")
      .map(toHexColor)
      .filter((color): color is string => color !== null)
      .slice(0, MAX_GRADIENT_STOPS);

    if (stops.length >= 2) return { mode: "gradient", angle, stops };
  }

  const solid = raw.match(SOLID_RE)?.[1];
  const solidHex = solid ? toHexColor(solid) : null;
  if (solidHex) return { mode: "solid", color: solidHex };

  return { mode: "theme" };
}

/** Serialize the model into the CSS stored in `profile_customization`. */
export function buildNameCss(paint: NamePaint): string {
  if (paint.mode === "theme") return "";
  if (paint.mode === "solid") return `color: ${paint.color}`;
  const stops = paint.stops.length >= 2 ? paint.stops : ["#a78bfa", "#f472b6"];
  return `background-image: linear-gradient(${normalizeAngle(paint.angle)}deg, ${stops.join(", ")}); ${GRADIENT_TEXT}`;
}

/** Swatch paint for preset dots. */
export function paintPreview(paint: NamePaint): string {
  if (paint.mode === "theme") return "linear-gradient(135deg, var(--foreground), var(--muted-foreground))";
  if (paint.mode === "solid") return paint.color;
  return `linear-gradient(135deg, ${paint.stops.join(", ")})`;
}

export function samePaint(a: NamePaint, b: NamePaint): boolean {
  const key = (color: string) => toHexColor(color) ?? color.toLowerCase();
  if (a.mode === "theme" && b.mode === "theme") return true;
  if (a.mode === "solid" && b.mode === "solid") return key(a.color) === key(b.color);
  if (a.mode === "gradient" && b.mode === "gradient") {
    return (
      a.angle === b.angle &&
      a.stops.length === b.stops.length &&
      a.stops.every((stop, i) => key(stop) === key(b.stops[i]))
    );
  }
  return false;
}

/** Quick starting points, not a cage: every value stays fully editable. */
export const NAME_PRESETS: { id: string; label: string; paint: NamePaint }[] = [
  { id: "violet", label: "Фиалка", paint: { mode: "gradient", angle: 90, stops: ["#a78bfa", "#f472b6"] } },
  { id: "sunset", label: "Закат", paint: { mode: "gradient", angle: 90, stops: ["#fb7185", "#f59e0b"] } },
  { id: "indigo", label: "Индиго", paint: { mode: "gradient", angle: 90, stops: ["#667eea", "#764ba2"] } },
  { id: "mint", label: "Мята", paint: { mode: "gradient", angle: 90, stops: ["#34d399", "#22d3ee"] } },
  { id: "aurora", label: "Аврора", paint: { mode: "gradient", angle: 115, stops: ["#22d3ee", "#a78bfa", "#f472b6"] } },
  { id: "gold", label: "Золото", paint: { mode: "gradient", angle: 90, stops: ["#fde68a", "#f59e0b"] } },
  { id: "ruby", label: "Рубин", paint: { mode: "gradient", angle: 90, stops: ["#f87171", "#db2777"] } },
];
