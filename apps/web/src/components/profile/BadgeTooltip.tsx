import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { getIntlLanguage } from "@/i18n/dateLocale";
import { formatOwnerShare, trophyDescription, trophyName, type Trophy } from "@/utils/trophies";
import { perkLines } from "./BadgeFace";

export interface BadgeTooltipState {
  trophy: Trophy;
  x: number;
  y: number;
  placement: "top" | "bottom";
}

/**
 * Floating tooltip state shared by the badge wall and the profile showcase.
 * Coordinates are viewport-space and clamped to the screen edges — the tooltip
 * itself is portalled to `document.body` by `<BadgeTooltipPortal>` so ancestor
 * containers cannot clip it.
 */
export function useBadgeTooltip() {
  const [tooltip, setTooltip] = useState<BadgeTooltipState | null>(null);

  // Hide a floating tooltip if the page scrolls/resizes under it.
  useEffect(() => {
    if (!tooltip) return;
    const hide = () => setTooltip(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [tooltip]);

  const showTooltip = (trophy: Trophy, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const width = 224;
    const x = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
    // Flip below the tile when there is not enough room above it.
    const placement: "top" | "bottom" = rect.top < 150 ? "bottom" : "top";
    const y = placement === "bottom" ? rect.bottom + 8 : rect.top - 8;
    setTooltip({ trophy, x, y, placement });
  };

  const hideTooltip = () => setTooltip(null);

  return { tooltip, showTooltip, hideTooltip };
}

export function BadgeTooltipPortal({ tooltip }: { tooltip: BadgeTooltipState | null }) {
  const { t } = useTranslation();
  if (!tooltip || typeof document === "undefined") return null;
  const perks = perkLines(tooltip.trophy.perks, t);
  const share = formatOwnerShare(tooltip.trophy.ownerShare, getIntlLanguage());
  return createPortal(
    <div
      role="tooltip"
      className="pointer-events-none fixed z-[100] w-56 rounded-lg border border-border bg-popover p-2.5 text-left text-xs shadow-xl"
      style={{
        left: tooltip.x,
        top: tooltip.y,
        transform: tooltip.placement === "top" ? "translateY(-100%)" : undefined,
      }}
    >
      <span className="block font-semibold text-popover-foreground">
        {trophyName(t, tooltip.trophy)}
      </span>
      {trophyDescription(t, tooltip.trophy) && (
        <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
          {trophyDescription(t, tooltip.trophy)}
        </span>
      )}
      {perks.length > 0 && (
        <span className="mt-1 block text-[11px] text-primary">{perks.join(" · ")}</span>
      )}
      {share && (
        <span className="mt-1 block text-[11px] text-muted-foreground/80">
          {t("profile.badgeRarity", { percent: share })}
        </span>
      )}
    </div>,
    document.body,
  );
}
