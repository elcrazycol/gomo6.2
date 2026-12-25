/**
 * Theme compiler.
 *
 * Turns the hand-curated catalogue below into:
 *   - src/theme/registry.data.ts  (OKLCH token map + metadata)
 *   - src/theme/theme.css         (tokens + character as [data-theme] rules)
 *
 * Every built-in theme is a real palette (hex values taken from the upstream
 * project it is named after), converted to OKLCH and passed through the same
 * WCAG AA tuner the in-app theme constructor uses (src/theme/derive.ts).
 *
 * Run: cd apps/web && npx vite-node scripts/gen-theme-registry.mts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseOklch, rgbToOklch, wcagContrast, type Oklch } from "../src/theme/color";
import { AA_PAIRS, finalizeTokens, withSemantic } from "../src/theme/derive";

/* ── Theme catalogue ─────────────────────────────────────────────────────── */

type Group = "calm" | "pastel" | "neutral" | "vivid" | "mineral" | "neon" | "retro" | "a11y" | "dark";
type Mode = "light" | "dark";

interface Palette {
  bg: string;
  card: string;
  fg: string;
  mutedFg: string;
  primary: string;
  primaryFg: string;
  secondary: string;
  muted: string;
  accent: string;
  border: string;
  boardHeader: string;
  boardHeaderFg: string;
  quote?: string;
  link?: string;
  /** Optional per-theme overrides — defaults mirror the other themes. */
  ring?: string;
  secondaryFg?: string;
  accentFg?: string;
  threadHover?: string;
  postHeader?: string;
  destructive?: string;
  destructiveFg?: string;
  success?: string;
  successFg?: string;
  warning?: string;
  warningFg?: string;
  info?: string;
  infoFg?: string;
}

interface SurfaceExtras {
  bgImage?: string;
  bgSize?: string;
  bgRepeat?: string;
  shadow?: string;
  sheen?: string;
}

interface CatalogueTheme {
  id: string;
  group: Group;
  nameKey: string;
  radius: string;
  /** Contrast themes keep their status colours monochrome. */
  monoSemantic?: boolean;
  palettes: Partial<Record<Mode, Palette>>;
}

const CATALOGUE: CatalogueTheme[] = [
  {
    // Official gomo6 palette. Three brand anchors — lavender #B8A4F8, orchid
    // pink #F5A3E6 and warm cream #FFF6EC — expanded into a full tonal system:
    // aubergine ink, dusty mauve borders and deep violet action colour for
    // daylight; velvet night surfaces with the lavender and pink as light.
    id: "g6",
    group: "vivid",
    nameKey: "themeG6",
    radius: "1rem",
    palettes: {
      light: {
        bg: "#FFF6EC", card: "#FFFBF6", fg: "#2A1B3D", mutedFg: "#6B5A7F",
        primary: "#6B52D9", primaryFg: "#FFF6EC",
        secondary: "#EDE4FF", secondaryFg: "#2A1B3D",
        muted: "#F7EDF1", accent: "#F5A3E6", accentFg: "#2A1B3D",
        border: "#DEC9DE",
        boardHeader: "#B8A4F8", boardHeaderFg: "#2A1B3D",
        quote: "#9A3A8C", link: "#6B52D9", ring: "#6B52D9",
        threadHover: "#F9E9F7", postHeader: "#FFF1F9",
        destructive: "#BE2F5C", destructiveFg: "#FFF6EC",
        success: "#1E7F5C", successFg: "#FFF6EC",
        warning: "#9A6700", warningFg: "#FFF6EC",
        info: "#3D63C9", infoFg: "#FFF6EC",
      },
      dark: {
        bg: "#17111F", card: "#211A2D", fg: "#FFF6EC", mutedFg: "#B9AAC9",
        primary: "#B8A4F8", primaryFg: "#1B1328",
        secondary: "#2D2340", secondaryFg: "#F3ECFF",
        muted: "#261E34", accent: "#F5A3E6", accentFg: "#2A1425",
        border: "#433552",
        boardHeader: "#2A2040", boardHeaderFg: "#FFF6EC",
        quote: "#F5A3E6", link: "#F5A3E6", ring: "#B8A4F8",
        threadHover: "#2A2238", postHeader: "#1D1628",
        destructive: "#FF8AA8", destructiveFg: "#2B0D18",
        success: "#6EE0B0", successFg: "#0C2A1E",
        warning: "#F7C96B", warningFg: "#2A1D04",
        info: "#9DB9FF", infoFg: "#101C3A",
      },
    },
  },
  {
    id: "noctis",
    group: "mineral",
    nameKey: "themeNoctis",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#f2f1f8", card: "#edecf8", fg: "#0c006b", mutedFg: "#75718e",
        primary: "#7060eb", primaryFg: "#f2f1f8",
        secondary: "#e2dff6", muted: "#edecf8", accent: "#dedbf5", border: "#d4d0f1",
        boardHeader: "#e2dff6", boardHeaderFg: "#0c006b", quote: "#7060eb", link: "#0094f0",
      },
      dark: {
        bg: "#322a2d", card: "#2c2528", fg: "#cbbec2", mutedFg: "#bbaab0",
        primary: "#007f99", primaryFg: "#edebff",
        secondary: "#413036", muted: "#2c2528", accent: "#413036", border: "#412a32",
        boardHeader: "#2c2528", boardHeaderFg: "#cbbec2", quote: "#f18eb0", link: "#49ace9",
      },
    },
  },
  {
    id: "nord",
    group: "neutral",
    nameKey: "themeNord",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#eceff4", card: "#e5e9f0", fg: "#2e3440", mutedFg: "#4c566a",
        primary: "#5e81ac", primaryFg: "#eceff4",
        secondary: "#d8dee9", muted: "#e5e9f0", accent: "#d8dee9", border: "#b8c2d3",
        boardHeader: "#3b4252", boardHeaderFg: "#eceff4", link: "#5e81ac",
      },
      dark: {
        bg: "#2e3440", card: "#3b4252", fg: "#eceff4", mutedFg: "#c2cddd",
        primary: "#88c0d0", primaryFg: "#2e3440",
        secondary: "#434c5e", muted: "#3b4252", accent: "#434c5e", border: "#4c566a",
        boardHeader: "#3b4252", boardHeaderFg: "#eceff4", link: "#8fbcbb",
      },
    },
  },
  {
    id: "catppuccin",
    group: "calm",
    nameKey: "themeCatppuccin",
    radius: "0.5rem",
    palettes: {
      light: {
        bg: "#eff1f5", card: "#e6e9ef", fg: "#4c4f69", mutedFg: "#6c6f85",
        primary: "#8839ef", primaryFg: "#ffffff",
        secondary: "#ccd0da", muted: "#e6e9ef", accent: "#dce0e8", border: "#bcc0cc",
        boardHeader: "#7287fd", boardHeaderFg: "#ffffff", link: "#1e66f5",
      },
      dark: {
        bg: "#1e1e2e", card: "#181825", fg: "#cdd6f4", mutedFg: "#a6adc8",
        primary: "#cba6f7", primaryFg: "#11111b",
        secondary: "#313244", muted: "#181825", accent: "#45475a", border: "#45475a",
        boardHeader: "#313244", boardHeaderFg: "#cdd6f4", link: "#89b4fa",
      },
    },
  },
  {
    id: "everforest",
    group: "calm",
    nameKey: "themeEverforest",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#fffbef", card: "#f7f2e2", fg: "#5c6a72", mutedFg: "#76857b",
        primary: "#8da101", primaryFg: "#fffbef",
        secondary: "#efebd4", muted: "#f4f0d9", accent: "#e6e2cc", border: "#d8d3bd",
        boardHeader: "#5c6a72", boardHeaderFg: "#fffbef", link: "#3a94c5",
      },
      dark: {
        bg: "#2d353b", card: "#343f44", fg: "#d3c6aa", mutedFg: "#9da9a0",
        primary: "#a7c080", primaryFg: "#232a2e",
        secondary: "#3d484d", muted: "#343f44", accent: "#3d484d", border: "#475258",
        boardHeader: "#232a2e", boardHeaderFg: "#d3c6aa", link: "#7fbbb3",
      },
    },
  },
  {
    id: "gruvbox",
    group: "retro",
    nameKey: "themeGruvbox",
    radius: "0.125rem",
    palettes: {
      light: {
        bg: "#fbf1c7", card: "#f2e5bc", fg: "#3c3836", mutedFg: "#7c6f64",
        primary: "#af3a03", primaryFg: "#fbf1c7",
        secondary: "#ebdbb2", muted: "#f2e5bc", accent: "#ebdbb2", border: "#d5c4a1",
        boardHeader: "#7c6f64", boardHeaderFg: "#fbf1c7", link: "#076678",
      },
      dark: {
        bg: "#282828", card: "#32302f", fg: "#ebdbb2", mutedFg: "#bdae93",
        primary: "#fabd2f", primaryFg: "#282828",
        secondary: "#3c3836", muted: "#32302f", accent: "#504945", border: "#504945",
        boardHeader: "#3c3836", boardHeaderFg: "#ebdbb2", link: "#83a598",
      },
    },
  },
  {
    id: "dracula",
    group: "neon",
    nameKey: "themeDracula",
    radius: "0.5rem",
    palettes: {
      dark: {
        bg: "#282a36", card: "#21222c", fg: "#f8f8f2", mutedFg: "#9aa3c0",
        primary: "#bd93f9", primaryFg: "#1e1f29",
        secondary: "#44475a", muted: "#343746", accent: "#44475a", border: "#44475a",
        boardHeader: "#44475a", boardHeaderFg: "#f8f8f2", link: "#8be9fd",
      },
    },
  },
  {
    id: "tokyoNight",
    group: "mineral",
    nameKey: "themeTokyoNight",
    radius: "0.5rem",
    palettes: {
      light: {
          bg: "#e1e2e7", card: "#d0d5e3", fg: "#3760bf", mutedFg: "#6172b0",
          primary: "#2e7de9", primaryFg: "#ffffff",
          secondary: "#d0d5e3", muted: "#d0d5e3", accent: "#c4c8da", border: "#b8bfd6",
          boardHeader: "#2e7de9", boardHeaderFg: "#ffffff", quote: "#9854f1", link: "#2e7de9",
        },
      dark: {
        bg: "#1a1b26", card: "#1f2335", fg: "#c0caf5", mutedFg: "#9aa5ce",
        primary: "#7aa2f7", primaryFg: "#16161e",
        secondary: "#292e42", muted: "#1f2335", accent: "#292e42", border: "#292e42",
        boardHeader: "#292e42", boardHeaderFg: "#c0caf5", link: "#7dcfff",
      },
    },
  },
  {
    id: "oneDark",
    group: "neutral",
    nameKey: "themeOneDark",
    radius: "0.25rem",
    palettes: {
      dark: {
        bg: "#282c34", card: "#2c313a", fg: "#c8cfdb", mutedFg: "#939aa8",
        primary: "#61afef", primaryFg: "#1e2127",
        secondary: "#353b45", muted: "#2c313a", accent: "#353b45", border: "#3e4451",
        boardHeader: "#21252b", boardHeaderFg: "#c8cfdb", link: "#61afef",
      },
    },
  },
  {
    id: "solarized",
    group: "calm",
    nameKey: "themeSolarized",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#fdf6e3", card: "#eee8d5", fg: "#657b83", mutedFg: "#586e75",
        primary: "#268bd2", primaryFg: "#002b36",
        secondary: "#eee8d5", muted: "#eee8d5", accent: "#e6dfc8", border: "#d3cbb7",
        boardHeader: "#268bd2", boardHeaderFg: "#fdf6e3", quote: "#2aa198", link: "#268bd2",
      },
      dark: {
        bg: "#002b36", card: "#073642", fg: "#b4c2c2", mutedFg: "#93a1a1",
        primary: "#268bd2", primaryFg: "#002b36",
        secondary: "#073642", muted: "#073642", accent: "#0d4350", border: "#0f4a58",
        boardHeader: "#073642", boardHeaderFg: "#93a1a1", quote: "#2aa198", link: "#268bd2",
      },
    },
  },
  {
    id: "flexoki",
    group: "neutral",
    nameKey: "themeFlexoki",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#fffcf0", card: "#f2f0e5", fg: "#100f0f", mutedFg: "#6f6e69",
        primary: "#205ea6", primaryFg: "#fffcf0",
        secondary: "#e6e4d9", muted: "#f2f0e5", accent: "#dad8ce", border: "#cecdc3",
        boardHeader: "#100f0f", boardHeaderFg: "#fffcf0", quote: "#bc5215", link: "#205ea6",
      },
      dark: {
        bg: "#100f0f", card: "#1c1b1a", fg: "#cecdc3", mutedFg: "#878580",
        primary: "#4385be", primaryFg: "#100f0f",
        secondary: "#282726", muted: "#1c1b1a", accent: "#343331", border: "#343331",
        boardHeader: "#1c1b1a", boardHeaderFg: "#cecdc3", quote: "#da702c", link: "#4385be",
      },
    },
  },
  {
    id: "kanagawa",
    group: "mineral",
    nameKey: "themeKanagawa",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#f2ecbc", card: "#e5ddb0", fg: "#545464", mutedFg: "#716e61",
        primary: "#4d699b", primaryFg: "#f2ecbc",
        secondary: "#e7dba0", muted: "#e7dba0", accent: "#dcd5ac", border: "#c9bf9f",
        boardHeader: "#545464", boardHeaderFg: "#f2ecbc", quote: "#624c83", link: "#4d699b",
      },
      dark: {
        bg: "#1f1f28", card: "#16161d", fg: "#dcd7ba", mutedFg: "#c8c093",
        primary: "#7e9cd8", primaryFg: "#1f1f28",
        secondary: "#2a2a37", muted: "#16161d", accent: "#2a2a37", border: "#363646",
        boardHeader: "#16161d", boardHeaderFg: "#dcd7ba", quote: "#957fb8", link: "#7fb4ca",
      },
    },
  },
  {
    id: "ayu",
    group: "calm",
    nameKey: "themeAyu",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#fafafa", card: "#f3f4f5", fg: "#5c6166", mutedFg: "#828b99",
        primary: "#ff9940", primaryFg: "#1f1f1f",
        secondary: "#eff0f1", muted: "#f3f4f5", accent: "#e7e8e9", border: "#d9dadb",
        boardHeader: "#5c6166", boardHeaderFg: "#fafafa", quote: "#fa8d3e", link: "#399ee6",
      },
      dark: {
        bg: "#0a0e14", card: "#0d1017", fg: "#b3b1ad", mutedFg: "#828a93",
        primary: "#e6b450", primaryFg: "#0a0e14",
        secondary: "#131721", muted: "#0d1017", accent: "#1b222c", border: "#1f2732",
        boardHeader: "#0d1017", boardHeaderFg: "#b3b1ad", quote: "#e6b450", link: "#39bae6",
      },
    },
  },
  {
    id: "oneLight",
    group: "neutral",
    nameKey: "themeOneLight",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#fafafa", card: "#f0f0f1", fg: "#383a42", mutedFg: "#696c77",
        primary: "#4078f2", primaryFg: "#ffffff",
        secondary: "#e5e5e6", muted: "#f0f0f1", accent: "#e5e5e6", border: "#d3d3d3",
        boardHeader: "#383a42", boardHeaderFg: "#fafafa", quote: "#4078f2", link: "#4078f2",
      },
    },
  },
  {
    id: "github",
    group: "neutral",
    nameKey: "themeGithub",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#ffffff", card: "#f6f8fa", fg: "#1f2328", mutedFg: "#656d76",
        primary: "#0969da", primaryFg: "#ffffff",
        secondary: "#eff1f3", muted: "#f6f8fa", accent: "#eaeef2", border: "#d0d7de",
        boardHeader: "#0969da", boardHeaderFg: "#ffffff", quote: "#0969da", link: "#0969da",
      },
      dark: {
        bg: "#22272e", card: "#2d333b", fg: "#adbac7", mutedFg: "#8b949e",
        primary: "#539bf5", primaryFg: "#0d1117",
        secondary: "#373e47", muted: "#2d333b", accent: "#373e47", border: "#444c56",
        boardHeader: "#2d333b", boardHeaderFg: "#adbac7", quote: "#539bf5", link: "#539bf5",
      },
    },
  },
  {
    id: "monokaiPro",
    group: "vivid",
    nameKey: "themeMonokaiPro",
    radius: "0.25rem",
    palettes: {
      light: {
        bg: "#faf4f2", card: "#ede7e5", fg: "#29242a", mutedFg: "#706b6e",
        primary: "#e14775", primaryFg: "#faf4f2",
        secondary: "#ede7e5", muted: "#ede7e5", accent: "#e0dad9", border: "#d3cdcc",
        boardHeader: "#29242a", boardHeaderFg: "#faf4f2", quote: "#cc7a0a", link: "#1c8ca8",
      },
      dark: {
        bg: "#2d2a2e", card: "#221f22", fg: "#fcfcfa", mutedFg: "#939293",
        primary: "#ff6188", primaryFg: "#221f22",
        secondary: "#403e41", muted: "#221f22", accent: "#403e41", border: "#403e41",
        boardHeader: "#221f22", boardHeaderFg: "#fcfcfa", quote: "#ffd866", link: "#78dce8",
      },
    },
  },
  {
    id: "contrast",
    group: "a11y",
    nameKey: "themeContrast",
    radius: "0",
    monoSemantic: true,
    palettes: {
      light: {
        bg: "#ffffff", card: "#ffffff", fg: "#000000", mutedFg: "#1a1a1a",
        primary: "#000000", primaryFg: "#ffffff",
        secondary: "#e6e6e6", muted: "#f2f2f2", accent: "#e6e6e6", border: "#000000",
        boardHeader: "#000000", boardHeaderFg: "#ffffff",
      },
      dark: {
        bg: "#000000", card: "#000000", fg: "#ffffff", mutedFg: "#e6e6e6",
        primary: "#ffffff", primaryFg: "#000000",
        secondary: "#1a1a1a", muted: "#0f0f0f", accent: "#1a1a1a", border: "#ffffff",
        boardHeader: "#000000", boardHeaderFg: "#ffffff",
      },
    },
  },
  {
    id: "modusVivendi",
    group: "a11y",
    nameKey: "themeModusVivendi",
    radius: "0",
    palettes: {
      dark: {
        bg: "#000000", card: "#1e1e1e", fg: "#ffffff", mutedFg: "#989898",
        primary: "#2fafff", primaryFg: "#000000",
        secondary: "#303030", muted: "#1e1e1e", accent: "#303030", border: "#646464",
        boardHeader: "#1e1e1e", boardHeaderFg: "#ffffff", quote: "#00d3d0", link: "#2fafff",
      },
    },
  },
];

const DEFAULT_THEME_ID = "nord";
const CONTRAST_IDS = new Set(["contrast"]);

/**
 * Per-theme material extras. The official g6 palette gets a soft lavender/pink
 * aurora over cream (daylight) or aubergine (night), plus a diffused shadow so
 * cards sit on the page like paper rather than hard slabs. Everything reads
 * theme tokens, so both modes share the same rule.
 */
const SURFACE_EXTRAS: Record<string, SurfaceExtras> = {
  g6: {
    bgImage:
      "radial-gradient(70% 55% at 6% -4%, oklch(var(--primary) / 0.16), transparent 62%), radial-gradient(58% 48% at 96% 2%, oklch(var(--accent) / 0.2), transparent 60%), radial-gradient(62% 46% at 72% 108%, oklch(var(--primary) / 0.08), transparent 62%)",
    shadow:
      "0 1px 2px oklch(0 0 0 / 0.04), 0 18px 44px -30px oklch(0.42 0.14 305 / 0.38)",
  },
};

/* ── Build ───────────────────────────────────────────────────────────────── */

const hex = (value: string): Oklch => {
  const raw = value.replace("#", "");
  return rgbToOklch({
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  });
};

const tokensFromPalette = (p: Palette): Record<string, Oklch> => {
  const tokens: Record<string, Oklch> = {
    "--background": hex(p.bg),
    "--foreground": hex(p.fg),
    "--card": hex(p.card),
    "--card-foreground": hex(p.fg),
    "--popover": hex(p.card),
    "--popover-foreground": hex(p.fg),
    "--primary": hex(p.primary),
    "--primary-foreground": hex(p.primaryFg),
    "--secondary": hex(p.secondary),
    "--secondary-foreground": hex(p.secondaryFg ?? p.fg),
    "--muted": hex(p.muted),
    "--muted-foreground": hex(p.mutedFg),
    "--accent": hex(p.accent),
    "--accent-foreground": hex(p.accentFg ?? p.fg),
    "--border": hex(p.border),
    "--input": hex(p.border),
    "--ring": hex(p.ring ?? p.primary),
    "--board-header": hex(p.boardHeader),
    "--board-header-foreground": hex(p.boardHeaderFg),
    "--thread-hover": hex(p.threadHover ?? p.accent),
    "--post-header": hex(p.postHeader ?? p.card),
    "--quote-text": hex(p.quote ?? p.primary),
    "--link-text": hex(p.link ?? p.primary),
    "--link": hex(p.link ?? p.primary),
  };
  const semantic: Array<[string, string | undefined]> = [
    ["--destructive", p.destructive],
    ["--destructive-foreground", p.destructiveFg],
    ["--success", p.success],
    ["--success-foreground", p.successFg],
    ["--warning", p.warning],
    ["--warning-foreground", p.warningFg],
    ["--info", p.info],
    ["--info-foreground", p.infoFg],
  ];
  for (const [key, value] of semantic) if (value) tokens[key] = hex(value);
  return tokens;
};

const adjustments: string[] = [];
const failures: string[] = [];

interface EmittedTheme {
  id: string;
  group: Group;
  nameKey: string;
  radius: string;
  modes: Partial<Record<Mode, Record<string, string>>>;
}

const compile = (
  id: string,
  raw: Record<string, Oklch>,
  mode: Mode,
  monoSemantic = false,
): Record<string, string> => {
  const withSem = withSemantic(raw, mode);
  if (monoSemantic) {
    const primary = withSem["--primary"];
    const primaryFg = withSem["--primary-foreground"];
    for (const key of ["--destructive", "--success", "--warning", "--info"]) {
      withSem[key] = primary;
      withSem[`${key}-foreground`] = primaryFg;
    }
  }
  const strings = finalizeTokens(withSem, (note) => adjustments.push(`${id}/${mode} ${note}`));
  for (const [textKey, surfaceKey] of AA_PAIRS) {
    const a = parseOklch(strings[textKey]);
    const b = parseOklch(strings[surfaceKey]);
    if (a && b && wcagContrast(a, b) < 4.5) {
      failures.push(`${id}/${mode} ${textKey} on ${surfaceKey} = ${wcagContrast(a, b).toFixed(2)}`);
    }
  }
  return strings;
};

const emitted: EmittedTheme[] = CATALOGUE.map((theme) => {
  const modes: Partial<Record<Mode, Record<string, string>>> = {};
  for (const mode of ["light", "dark"] as const) {
    const palette = theme.palettes[mode];
    if (!palette) continue;
    modes[mode] = compile(theme.id, tokensFromPalette(palette), mode, theme.monoSemantic);
  }
  return { id: theme.id, group: theme.group, nameKey: theme.nameKey, radius: theme.radius, modes };
}).sort((a, b) => {
  // The official theme leads the picker; everything else is alphabetical.
  if (a.id === "g6") return -1;
  if (b.id === "g6") return 1;
  return a.id.localeCompare(b.id);
});

/* ── Emit ────────────────────────────────────────────────────────────────── */

const out: string[] = [];
const css: string[] = [];
out.push("// AUTO-GENERATED by scripts/gen-theme-registry.mts — do not edit by hand.");
out.push("// Regenerate after editing the catalogue in the generator.");
out.push("");
out.push('import type { ThemeTokens } from "./tokens";');
out.push("");
out.push("export interface ThemeModeTokens {");
out.push("  light?: ThemeTokens;");
out.push("  dark?: ThemeTokens;");
out.push("}");
out.push("");
out.push("export const THEME_TOKENS: Record<string, ThemeModeTokens> = {");

css.push("/* AUTO-GENERATED by scripts/gen-theme-registry.mts — do not edit by hand. */");
css.push("/* Theme token values as bare OKLCH triplets. Consume with oklch(var(--x)). */");
css.push("");

const tokenBlock = (selector: string, tokens: Record<string, string>) => {
  const parts: string[] = [`${selector} {`];
  for (const [key, value] of Object.entries(tokens)) parts.push(`  ${key}: ${value};`);
  parts.push("}");
  return parts.join("\n");
};

for (const theme of emitted) {
  out.push(`  ${JSON.stringify(theme.id)}: {`);
  for (const mode of ["light", "dark"] as const) {
    if (!theme.modes[mode]) continue;
    out.push(`    ${mode}: {`);
    for (const [key, value] of Object.entries(theme.modes[mode]!)) out.push(`      ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
    out.push(`    },`);
    css.push(tokenBlock(`[data-theme="${theme.id}"][data-mode="${mode}"]`, theme.modes[mode]!));
    css.push("");
  }
  out.push(`  },`);
}
out.push("};");
out.push("");
out.push("export interface ThemeMeta {");
out.push('  group: "calm" | "pastel" | "neutral" | "vivid" | "mineral" | "neon" | "retro" | "a11y" | "dark";');
out.push("  nameKey: string;");
out.push("  radius: string;");
out.push('  font?: "sans" | "serif" | "mono" | "rounded";');
out.push('  texture?: "none" | "scanlines" | "grid" | "dots";');
out.push("}");
out.push("");
out.push("export const THEME_META: Record<string, ThemeMeta> = {");
for (const theme of emitted) {
  const parts = [`group: ${JSON.stringify(theme.group)}`, `nameKey: ${JSON.stringify(theme.nameKey)}`, `radius: ${JSON.stringify(theme.radius)}`];
  out.push(`  ${JSON.stringify(theme.id)}: { ${parts.join(", ")} },`);
}
out.push("};");

// ── Character: flat surfaces for every theme; contrast gets heavier borders ─
for (const theme of emitted) {
  const contrast = CONTRAST_IDS.has(theme.id);
  const extras = SURFACE_EXTRAS[theme.id] ?? {};
  css.push(`[data-theme="${theme.id}"] {`);
  css.push(`  --radius: ${theme.radius};`);
  css.push(`  --surface-blur: 0px;`);
  css.push(`  --surface-saturate: 100%;`);
  css.push(`  --surface-alpha: 1;`);
  css.push(`  --surface-tint: 100%;`);
  css.push(`  --surface-border-width: ${contrast ? "2px" : "1px"};`);
  css.push(`  --surface-border-alpha: 1;`);
  css.push(`  --surface-shadow: ${extras.shadow ?? "none"};`);
  css.push(`  --surface-grain: 0;`);
  css.push(`  --surface-sheen: ${extras.sheen ?? "none"};`);
  css.push(`  --bg-image: ${extras.bgImage ?? "none"};`);
  css.push(`  --bg-size: ${extras.bgSize ?? "cover"};`);
  css.push(`  --bg-repeat: ${extras.bgRepeat ?? "no-repeat"};`);
  css.push("}");
  css.push("");
}

// Default (:root) = the default theme's light mode, so a page without
// attributes still renders.
const defaultTheme = emitted.find((t) => t.id === DEFAULT_THEME_ID);
css.unshift(tokenBlock(":root", defaultTheme?.modes.light ?? {}), "");
css.unshift("/* Fallback before the pre-boot script sets data-theme/data-mode. */");

const here = dirname(fileURLToPath(import.meta.url));
const registryPath = resolve(here, "../src/theme/registry.data.ts");
const cssPath = resolve(here, "../src/theme/theme.css");
mkdirSync(dirname(registryPath), { recursive: true });
writeFileSync(registryPath, out.join("\n") + "\n");
writeFileSync(cssPath, css.join("\n") + "\n");

process.stderr.write(`\nThemes: ${emitted.length}\n`);
process.stderr.write(`AA adjustments: ${adjustments.length}\n`);
process.stderr.write(`Failures below AA: ${failures.length}\n`);
for (const line of failures) process.stderr.write(`  ${line}\n`);
process.stderr.write(`\nWrote:\n  ${registryPath}\n  ${cssPath}\n`);
