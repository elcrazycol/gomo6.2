import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatDistanceToNow } from "date-fns";
import { useDateLocale } from "@/i18n/dateLocale";
import { safeDate } from "@/utils/safeDate";
import { cn } from "@/lib/utils";

/**
 * How long the offline dot fades yellow → orange → red before turning gray.
 * One hour after the user goes offline the dot is neutral gray.
 */
export const OFFLINE_FADE_MS = 60 * 60 * 1000;

const ONLINE_COLOR = "hsl(142 71% 45%)";
const OFFLINE_GRAY = "hsl(220 9% 60%)";
const OFFLINE_START_HUE = 48; // yellow at the moment of disconnect

/**
 * Dot colour for a presence state:
 * - online — green;
 * - offline — hue interpolates 48° (yellow) → 24° (orange) → 0° (red) over
 *   OFFLINE_FADE_MS, then neutral gray once the hour has passed;
 * - no known last-seen — gray.
 */
export function presenceDotColor(
  isOnline: boolean,
  lastSeen: string | null | undefined,
  now: number = Date.now(),
): string {
  if (isOnline) return ONLINE_COLOR;
  if (!lastSeen) return OFFLINE_GRAY;
  const timestamp = new Date(lastSeen).getTime();
  if (!Number.isFinite(timestamp)) return OFFLINE_GRAY;
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed >= OFFLINE_FADE_MS) return OFFLINE_GRAY;
  const hue = OFFLINE_START_HUE * (1 - elapsed / OFFLINE_FADE_MS);
  return `hsl(${hue.toFixed(1)} 95% 48%)`;
}

/** Re-renders periodically while the user is offline so the fade stays live. */
function usePresenceClock(isOnline: boolean, lastSeen: string | null | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (isOnline || !lastSeen) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [isOnline, lastSeen]);
  return now;
}

/**
 * Non-interactive presence dot for compact surfaces (e.g. the mini profile
 * card). Same colour timeline as PresenceDot, but a plain colored circle — no
 * tooltip, no click handling.
 */
export function PresenceIndicator({
  isOnline,
  lastSeen,
  visible = true,
  className,
}: {
  isOnline: boolean;
  lastSeen?: string | null;
  visible?: boolean;
  className?: string;
}) {
  const now = usePresenceClock(isOnline, lastSeen);
  if (!visible) return null;
  const color = presenceDotColor(isOnline, lastSeen, now);
  return (
    <span
      data-testid="presence-dot"
      data-presence={isOnline ? "online" : "offline"}
      aria-hidden="true"
      className={cn(
        "inline-block h-4 w-4 rounded-full border-2 border-background transition-[background-color] duration-700",
        className,
      )}
      style={{ backgroundColor: color }}
    />
  );
}

export interface PresenceDotProps {
  isOnline: boolean;
  lastSeen?: string | null;
  /** False hides the dot entirely (presence hidden by privacy/block). */
  visible?: boolean;
  /** Tooltip alignment relative to the dot. */
  tooltipPlacement?: "center" | "start" | "end";
  className?: string;
}

/**
 * Avatar presence dot. Green while online; after going offline it cools down
 * from yellow through orange to red during the first hour and settles gray.
 * Hovering (desktop) or tapping (mobile) shows the last-seen line.
 */
export function PresenceDot({
  isOnline,
  lastSeen,
  visible = true,
  tooltipPlacement = "center",
  className,
}: PresenceDotProps) {
  const { t } = useTranslation();
  const dateLocale = useDateLocale();
  const now = usePresenceClock(isOnline, lastSeen);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLButtonElement>(null);

  // Mobile tap-to-open tooltip: dismiss when tapping anywhere else.
  useEffect(() => {
    if (!pinned) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setPinned(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [pinned]);

  if (!visible) return null;

  const lastSeenDate = lastSeen ? safeDate(lastSeen) : null;
  const lastSeenLabel = lastSeenDate
    ? formatDistanceToNow(lastSeenDate, { addSuffix: true, locale: dateLocale })
    : null;
  const statusText = isOnline
    ? t("presence.online")
    : lastSeenLabel
      ? t("presence.lastSeen", { time: lastSeenLabel })
      : t("presence.offline");

  const color = presenceDotColor(isOnline, lastSeen, now);
  const open = hovered || pinned;
  const tooltipClasses =
    tooltipPlacement === "start"
      ? "left-0 bottom-full mb-2"
      : tooltipPlacement === "end"
        ? "right-0 bottom-full mb-2"
        : "left-1/2 bottom-full mb-2 -translate-x-1/2";

  return (
    <button
      ref={rootRef}
      type="button"
      data-testid="presence-dot"
      data-presence={isOnline ? "online" : "offline"}
      aria-label={statusText}
      aria-expanded={open}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setHovered(false);
      }}
      onFocus={() => setHovered(true)}
      onBlur={() => {
        setHovered(false);
        setPinned(false);
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setPinned((value) => !value);
      }}
      className={cn(
        "grid h-4 w-4 place-items-center rounded-full border-2 border-background p-0 shadow-sm transition-[background-color] duration-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
      style={{ backgroundColor: color }}
    >
      <span
        role="tooltip"
        className={cn(
          "pointer-events-none absolute z-[120] whitespace-nowrap rounded-md border border-border/60 bg-popover px-2 py-1 text-[11px] font-medium leading-none text-popover-foreground shadow-md transition-opacity duration-150",
          tooltipClasses,
          open ? "visible opacity-100" : "invisible opacity-0",
        )}
      >
        {statusText}
      </span>
    </button>
  );
}
