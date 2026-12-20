import { useId, type KeyboardEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Check } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { springFor } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * Shared building blocks for the reworked Settings page.
 *
 * The old page assembled every control by hand (raw divs, five different
 * "selectable card" implementations, collapsibles inside collapsibles). These
 * four primitives cover the whole surface so every section reads the same:
 *
 *   SettingGroup  — card with a header and divided rows
 *   SettingRow    — icon + title + description + control (or navigation)
 *   Segmented     — pill switcher for 2–6 short options
 *   OptionCard    — rich selectable card with a live preview slot
 */

/* ── SettingGroup ────────────────────────────────────────────────────────── */

interface SettingGroupProps {
  id?: string;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** Draw separators between children (default). Turn off for custom content. */
  divided?: boolean;
  className?: string;
  children: ReactNode;
}

export const SettingGroup = ({ id, title, description, action, className, children }: SettingGroupProps) => (
  <section id={id} className={cn("scroll-mt-28", className)}>
    {(title || action) && (
      <header className="mb-2 flex items-end justify-between gap-3 px-1">
        <div className="min-w-0">
          {title && (
            <h2 className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">{title}</h2>
          )}
          {description && <p className="mt-1 text-xs leading-snug text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
    )}
    <div className="divide-y divide-border border-y border-border">{children}</div>
  </section>
);

/* ── SettingBlock ────────────────────────────────────────────────────────── */

/** Chrome for a titled block inside a `divided={false}` group: separator + padding. */
export const SETTING_BLOCK_CHROME = "";

/** Flat, borderless dropdown trigger: the value sits right next to the chevron. */
export const SETTING_SELECT_TRIGGER =
  "h-7 w-auto justify-end gap-1.5 rounded-none border-0 bg-transparent px-0 py-0 text-right text-sm font-medium shadow-none ring-offset-0 focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-ring/60 [&>span]:line-clamp-1 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0 [&>svg]:opacity-50";

interface SettingBlockProps {
  id?: string;
  title?: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * A padded sub-block inside a group — used when a section needs its own
 * heading above a grid of `OptionCard`s or a custom control instead of the
 * one-row-one-control `SettingRow` shape.
 */
export const SettingBlock = ({ id, title, description, icon: Icon, action, className, children }: SettingBlockProps) => (
  <div id={id} className={cn("scroll-mt-28 px-1 py-3", className)}>
    {(title || description) && (
      <div className="mb-2.5 flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          {Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
          <div className="min-w-0">
            {title && <h3 className="text-sm font-semibold">{title}</h3>}
            {description && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{description}</p>}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    )}
    {children}
  </div>
);

/* ── SettingRow ──────────────────────────────────────────────────────────── */

interface SettingRowProps {
  id?: string;
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  /** Control rendered on the right (switch, select, segmented, …). */
  children?: ReactNode;
  /** Makes the whole row clickable — navigation to a sub-screen. */
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}

export const SettingRow = ({ id, icon: Icon, title, description, children, onClick, disabled, className }: SettingRowProps) => {
  const body = (
    <>
      {Icon && <Icon className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover/row:text-foreground" />}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug">{title}</span>
        {description && <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{description}</span>}
      </span>
      {children && <span className="flex shrink-0 items-center gap-2">{children}</span>}
    </>
  );

  const base = "group/row flex w-full items-center gap-3 px-1 py-2.5 text-left";
  const interactive = "cursor-pointer transition-colors hover:bg-foreground/[0.03]";

  if (onClick) {
    return (
      <button
        type="button"
        id={id}
        onClick={onClick}
        disabled={disabled}
        className={cn(base, interactive, "scroll-mt-28 disabled:pointer-events-none disabled:opacity-50", className)}
      >
        {body}
      </button>
    );
  }

  return <div id={id} className={cn(base, "scroll-mt-28", disabled && "opacity-50", className)}>{body}</div>;
};

/* ── Segmented ───────────────────────────────────────────────────────────── */

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: ReactNode;
  icon?: LucideIcon;
}

interface SegmentedProps<T extends string | number> {
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  className?: string;
  /** On narrow screens render icons only; the label stays available via sr-only. */
  compactMobile?: boolean;
  "aria-label"?: string;
}

export const Segmented = <T extends string | number>({
  value,
  onChange,
  options,
  className,
  compactMobile,
  "aria-label": ariaLabel,
}: SegmentedProps<T>) => {
  const reduceMotion = useReducedMotion();
  // One sliding thumb per instance — Telegram-style element that glides and
  // settles across the options on the shared spring, not a per-button fade.
  const thumbId = useId();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]"));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
    const next = forward ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={cn("inline-flex items-center gap-0.5 rounded-lg border border-border p-0.5", className)}
    >
      {options.map((option) => {
        const active = option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={typeof option.label === "string" ? option.label : undefined}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cn(
              // The thumb is absolutely positioned within each button.
              "relative inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
              active ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {active && (
              <motion.span
                aria-hidden="true"
                layoutId={thumbId}
                transition={springFor("snappy", reduceMotion)}
                className="absolute inset-0 rounded-md bg-primary"
              />
            )}
            {Icon && <Icon className="relative h-3.5 w-3.5 shrink-0" />}
            <span
              className={cn(
                "relative whitespace-nowrap",
                // Icon-less options collapse to an sr-only label (still read);
                // iconed ones hide the label visually on a phone only.
                compactMobile && !Icon && "sr-only",
                compactMobile && Icon && "max-[439px]:sr-only",
              )}
            >
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
};

/* ── OptionCard ──────────────────────────────────────────────────────────── */

interface OptionCardProps {
  selected: boolean;
  title: string;
  description?: string;
  onClick: () => void;
  /** Preview slot rendered under the title. */
  children?: ReactNode;
  /** Optional control rendered in the corner, next to the selected check. */
  action?: ReactNode;
  className?: string;
}

export const OptionCard = ({ selected, title, description, onClick, children, action, className }: OptionCardProps) => (
  // A div (not a button) so a live preview — which may contain its own
  // interactive elements, e.g. the publish button — can be nested safely.
  <div
    role="radio"
    aria-checked={selected}
    tabIndex={0}
    data-nav-item
    onClick={onClick}
    onKeyDown={(event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onClick();
      }
    }}
    className={cn(
      "group/card relative cursor-pointer overflow-hidden rounded-lg border p-3 text-left outline-none transition-colors",
      "focus-visible:ring-2 focus-visible:ring-ring/60",
      selected
        ? "border-primary bg-primary/[0.05]"
        : "border-border hover:border-primary/40 hover:bg-foreground/[0.03]",
      className,
    )}
  >
    <span className="flex items-start justify-between gap-3">
      <span className="min-w-0">
        <span className="block text-sm font-semibold leading-tight">{title}</span>
        {description && <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{description}</span>}
      </span>
      <span className="flex shrink-0 items-start gap-1.5">
        {action}
        <span
          className={cn(
            "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-all duration-200",
            selected ? "border-primary bg-primary text-primary-foreground" : "border-foreground/20",
          )}
        >
          {selected && <Check className="h-3 w-3" strokeWidth={3} />}
        </span>
      </span>
    </span>
    {children && <span className="mt-3 block">{children}</span>}
  </div>
);
