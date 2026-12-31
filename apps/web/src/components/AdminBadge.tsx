import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Gomo6Mark } from "./Gomo6Mark";
import { useProfileSummary } from "@/hooks/useProfileSummary";
import { cn } from "@/lib/utils";

interface AdminBadgeProps {
  userId: string;
  className?: string;
  iconClassName?: string;
}

/**
 * Значок команды сайта — тот же Gomo6Mark, что и в хедере.
 *
 * Reads the same retained profile-summary hook as the level circle: an
 * invalidation keeps the previous row painted while the fresh summary is in
 * flight, and a transient/guest response can never blank the badge.
 *
 * The tooltip is hand-rolled (not Radix's hover-only one) so it opens on
 * desktop hover AND on a mobile tap, closes on outside tap / Escape / scroll,
 * and stays a tiny single-line pill.
 */
export const AdminBadge = memo(({ userId, className, iconClassName }: AdminBadgeProps) => {
  const summary = useProfileSummary(userId || undefined);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const [tipPos, setTipPos] = useState<{ left: number; top: number; placed: boolean } | null>(null);

  const showTip = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setTipPos({ left: rect.left + rect.width / 2, top: rect.top - 8, placed: false });
    setOpen(true);
  }, []);

  const hideTip = useCallback(() => setOpen(false), []);

  // After mount, clamp the pill inside the viewport and flip it below the
  // badge when there is no room above (e.g. a header stuck to the top edge).
  useLayoutEffect(() => {
    if (!open || !tipRef.current || !anchorRef.current) return;
    const anchor = anchorRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    const left = Math.min(
      window.innerWidth - tip.width - 8,
      Math.max(8, anchor.left + anchor.width / 2 - tip.width / 2),
    );
    let top = anchor.top - tip.height - 8;
    if (top < 8) top = anchor.bottom + 8;
    setTipPos((prev) =>
      prev && prev.placed && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5
        ? prev
        : { left, top, placed: true },
    );
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (event: PointerEvent) => {
      if (anchorRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hideTip, true);
    window.addEventListener("resize", hideTip);
    return () => {
      document.removeEventListener("pointerdown", onDocDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hideTip, true);
      window.removeEventListener("resize", hideTip);
    };
  }, [open, hideTip]);

  if (!userId || !summary?.is_admin) return null;

  return (
    <>
      <span
        ref={anchorRef}
        tabIndex={0}
        onMouseEnter={showTip}
        onMouseLeave={hideTip}
        onFocus={showTip}
        onBlur={hideTip}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse") return;
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        onClick={(event) => {
          // A tap on the badge only toggles the label — it must not navigate
          // the nickname link / hover card behind it.
          event.preventDefault();
          event.stopPropagation();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className={cn("inline-flex shrink-0 items-center justify-center text-primary cursor-default", className)}
        data-testid="admin-badge"
        data-admin-badge="true"
        role="img"
        aria-label="Команда сайта"
      >
        <Gomo6Mark className={cn("h-[1em] w-[1em] shrink-0", iconClassName)} strokeWidth={220} />
      </span>
      {open && tipPos && typeof document !== "undefined"
        ? createPortal(
            <span
              ref={tipRef}
              role="tooltip"
              style={{
                position: "fixed",
                left: tipPos.left,
                top: tipPos.top,
                transform: tipPos.placed ? undefined : "translate(-50%, -100%)",
                zIndex: 9999,
              }}
              className="pointer-events-none whitespace-nowrap rounded-full border border-primary/30 bg-card/95 px-2.5 py-1 text-[11px] font-medium leading-none text-foreground shadow-lg backdrop-blur"
            >
              Команда сайта
            </span>,
            document.body,
          )
        : null}
    </>
  );
});

AdminBadge.displayName = "AdminBadge";
