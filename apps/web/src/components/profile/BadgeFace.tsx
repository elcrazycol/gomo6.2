import { useId, useState, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { getAchievementIcon } from "@/components/AchievementIcons";
import {
  TROPHY_TIER_GLOW,
  trophyDescription,
  trophyName,
  type Trophy,
  type TrophyTier,
} from "@/utils/trophies";

/**
 * WPD-style rounded hexagon: generous corner curves, tapered top/bottom caps
 * and short vertical left/right sides of equal height. The path's raw bbox is
 * 92 × 90.095; the group transform stretches it vertically by 92/90.095 so the
 * rendered silhouette is an exact square (width === height).
 */
const SOFT_HEX_PATH =
  "M39.6 7.9 Q50 2 60.4 7.9 L85.6 22.1 Q96 28 96 40 L96 60 Q96 72 85.6 77.9 L60.4 92.1 Q50 98 39.6 92.1 L14.4 77.9 Q4 72 4 60 L4 40 Q4 28 14.4 22.1 Z";
const SOFT_HEX_YSCALE = 1.02114;

/** Per-tier gradient stops for the soft medallion. */
const TIER_STOPS: Record<TrophyTier, [string, string, string]> = {
  mythic: ["#fda4af", "#e11d48", "#4c0519"],
  legendary: ["#fde68a", "#f59e0b", "#78350f"],
  epic: ["#e9d5ff", "#9333ea", "#3b0764"],
  rare: ["#bfdbfe", "#2563eb", "#172554"],
  common: ["#e2e8f0", "#64748b", "#1e293b"],
};

export function perkLines(
  perks: Record<string, unknown> | undefined,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string[] {
  if (!perks) return [];
  const lines: string[] = [];
  if (typeof perks.award_discount_pct === "number" && perks.award_discount_pct > 0) {
    lines.push(t("profile.perkAwardDiscount", { value: perks.award_discount_pct }));
  }
  if (typeof perks.lootbox_discount_pct === "number" && perks.lootbox_discount_pct > 0) {
    lines.push(t("profile.perkLootboxDiscount", { value: perks.lootbox_discount_pct }));
  }
  return lines;
}

/** Accessible description shared by tiles, buttons and tooltips. */
export function badgeSearchText(t: (key: string, opts?: Record<string, unknown>) => string, trophy: Trophy): string {
  const name = trophyName(t, trophy);
  const description = trophyDescription(t, trophy);
  const perks = perkLines(trophy.perks, t);
  return [name, description, ...perks].filter(Boolean).join(" — ");
}

/**
 * The badge face: a WPD-style soft hexagonal medallion with the catalog icon
 * tinted by rarity tier. Legacy flat artwork is intentionally ignored here so
 * the whole wall reads as one coherent set of soft hex badges.
 */
export function BadgeFace({
  trophy,
  size = "tile",
  className,
  /** Inline badges (next to nicknames) render flat: the large glow/drop
   *  shadow designed for showcase tiles turns into a blurry halo at 16px. */
  flat = false,
}: {
  trophy: Trophy;
  size?: "tile" | "featured";
  className?: string;
  flat?: boolean;
}) {
  const Icon = getAchievementIcon(trophy.icon);
  const glow = TROPHY_TIER_GLOW[trophy.tier] ?? TROPHY_TIER_GLOW.common;
  const stops = TIER_STOPS[trophy.tier] ?? TIER_STOPS.common;
  const uid = useId().replace(/:/g, "");
  const [failedArtUrl, setFailedArtUrl] = useState<string | null>(null);
  const customArtUrl = trophy.customArtUrl || null;
  const showCustomArt = Boolean(customArtUrl && failedArtUrl !== customArtUrl);

  return (
    <div
      className={cn("relative aspect-square select-none", className)}
      style={{ "--trophy-glow": glow } as CSSProperties}
      aria-hidden="true"
    >
      {showCustomArt && customArtUrl ? (
        // Admin-uploaded badge art is shown as-is: the image brings its own
        // silhouette/frame, so the fallback hexagon is only used when there is
        // no custom artwork.
        <img
          src={customArtUrl}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-contain"
          style={flat ? undefined : { filter: `drop-shadow(0 4px 9px rgba(0,0,0,0.34)) drop-shadow(0 0 12px rgba(${glow} / 0.24))` }}
          onError={() => setFailedArtUrl(customArtUrl)}
        />
      ) : (
        <>
          <svg
            viewBox="0 0 100 100"
            className="absolute inset-0 h-full w-full overflow-visible"
            style={
              flat
                ? undefined
                : {
                    filter: `drop-shadow(0 4px 9px rgba(0,0,0,0.34)) drop-shadow(0 0 12px rgba(${glow} / 0.24))`,
                  }
            }
          >
            <defs>
              <linearGradient id={`badge-bg-${uid}`} x1="20" y1="0" x2="82" y2="100" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor={stops[0]} />
                <stop offset="52%" stopColor={stops[1]} />
                <stop offset="100%" stopColor={stops[2]} />
              </linearGradient>
              <radialGradient id={`badge-hi-${uid}`} cx="0.32" cy="0.18" r="0.75">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
                <stop offset="55%" stopColor="#ffffff" stopOpacity="0" />
              </radialGradient>
              <linearGradient id={`badge-shade-${uid}`} x1="0" y1="40" x2="100" y2="100" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0.3" />
              </linearGradient>
            </defs>
            <g transform={`translate(50 50) scale(1 ${SOFT_HEX_YSCALE}) translate(-50 -50)`}>
              <path d={SOFT_HEX_PATH} fill={`url(#badge-bg-${uid})`} />
              <path
                d={SOFT_HEX_PATH}
                fill={`url(#badge-shade-${uid})`}
                transform="translate(50 50) scale(.94) translate(-50 -50)"
              />
              <path
                d={SOFT_HEX_PATH}
                fill={`url(#badge-hi-${uid})`}
                transform="translate(50 50) scale(.9) translate(-50 -50)"
              />
              <path
                d={SOFT_HEX_PATH}
                fill="none"
                stroke="rgba(255,255,255,0.34)"
                strokeWidth="1.2"
                transform="translate(50 50) scale(.92) translate(-50 -50)"
              />
              <path
                d={SOFT_HEX_PATH}
                fill="none"
                stroke="rgba(0,0,0,0.24)"
                strokeWidth="1.6"
              />
            </g>
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <Icon
              size={size === "featured" ? 74 : 26}
              className={cn(
                "text-white/95 drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)]",
                // Scale with the face so the tiny showcase strip keeps a
                // proportional icon instead of a fixed 26px glyph.
                size === "featured" ? "h-[66%] w-[66%]" : "h-[52%] w-[52%]",
              )}
            />
          </div>
          {trophy.level > 1 && (
            <span
              className={cn(
                "absolute inset-x-0 flex justify-center font-semibold tabular-nums text-white/90",
                size === "featured" ? "bottom-[12%] text-sm" : "bottom-[13%] text-[9px]",
              )}
            >
              {trophy.level}
            </span>
          )}
        </>
      )}
    </div>
  );
}
