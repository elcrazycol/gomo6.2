import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { parseCssToStyle } from "@/utils/profileCustomization";

/**
 * Hard cap on profile flair length in Unicode code points.
 * Kept in sync with `profiles.MaxFlairLength` in apps/backend-go/internal/profiles/flair.go
 * and `users_flair_length` in 167_user_flair.sql.
 */
export const FLAIR_MAX_LENGTH = 100;

/** Removes C0/C1 control characters without a control-character regex literal. */
function stripControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += ch;
  }
  return out;
}

/** Counts Unicode code points (matching Go `utf8.RuneCountInString` and Postgres `char_length`). */
export function countFlairCodePoints(value: string): number {
  return Array.from(value).length;
}

/**
 * Cleans live input/paste text without trimming trailing spaces while typing:
 * newlines/tabs become spaces, control bytes are removed, and length is capped
 * at FLAIR_MAX_LENGTH code points.
 */
export function sanitizeFlairDraft(raw: string): string {
  const singleLine = stripControlChars(raw.replace(/[\r\n\t]+/g, " "));
  const chars = Array.from(singleLine);
  if (chars.length <= FLAIR_MAX_LENGTH) return singleLine;
  return chars.slice(0, FLAIR_MAX_LENGTH).join("");
}

/**
 * Canonical normalized flair (mirrors backend `profiles.NormalizeFlair`):
 * collapses whitespace runs to a single space and trims ends.
 */
export function normalizeFlairText(raw: string | null | undefined): string {
  if (!raw) return "";
  return stripControlChars(raw.replace(/[\r\n\t]+/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export interface ProfileFlairProps {
  flair?: string | null;
  /** Owner's flair paint from the Profile Studio (solid colour or gradient CSS). */
  css?: string | null;
  centered?: boolean;
  onClick?: () => void;
  className?: string;
}

/**
 * Plain tagline text shown directly underneath `@username · онлайн` and above
 * the profile action buttons — no bubble/pill chrome, just the text. Default
 * paint is plain foreground (white, like the bio); the owner can restyle it in
 * the Profile Studio. Renders nothing when empty or hidden by privacy.
 */
export function ProfileFlair({
  flair,
  css,
  centered = true,
  onClick,
  className,
}: ProfileFlairProps) {
  const text = normalizeFlairText(flair);
  if (!text) return null;

  const textClasses = cn(
    "inline-block max-w-[min(100%,34rem)] p-0 text-[17px] font-bold leading-snug tracking-tight text-foreground sm:text-[20px] [overflow-wrap:anywhere]",
    centered ? "text-center" : "text-left",
    onClick &&
      "cursor-pointer transition-[filter] hover:brightness-110 focus-visible:outline-none focus-visible:underline",
    className,
  );
  const style = css ? parseCssToStyle(css) : undefined;

  if (onClick) {
    return (
      <button
        type="button"
        dir="auto"
        data-testid="profile-flair"
        onClick={onClick}
        style={style}
        className={textClasses}
      >
        {text}
      </button>
    );
  }

  return (
    <div
      dir="auto"
      data-testid="profile-flair"
      style={style}
      className={textClasses}
    >
      {text}
    </div>
  );
}

export interface ProfileFlairFieldProps {
  value: string;
  onChange: (value: string) => void;
  inputId?: string;
}

/**
 * Single-line flair editor placed in ProfileEditPanel right above «О себе».
 */
export function ProfileFlairField({
  value,
  onChange,
  inputId = "profile-flair-input",
}: ProfileFlairFieldProps) {
  const { t } = useTranslation();
  const count = countFlairCodePoints(value);
  const atLimit = count >= FLAIR_MAX_LENGTH;

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <Label
          htmlFor={inputId}
          className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground"
        >
          {t("profile.flair")}
        </Label>
        <span
          data-testid="profile-flair-counter"
          className={cn(
            "text-[11px] tabular-nums transition-colors",
            atLimit ? "font-medium text-primary" : "text-muted-foreground/70",
          )}
        >
          {count}/{FLAIR_MAX_LENGTH}
        </span>
      </div>
      <div className="relative">
        <input
          id={inputId}
          type="text"
          dir="auto"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(sanitizeFlairDraft(event.target.value))}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          placeholder={t("profile.flairPlaceholder")}
          aria-label={t("profile.flair")}
          className={cn(
            "h-9 w-full border-0 border-b border-transparent bg-transparent px-0 py-1 text-[15px] leading-relaxed text-foreground outline-none ring-0 shadow-none transition-colors placeholder:text-muted-foreground/45 hover:border-border/40 focus:border-border/70",
            value.length > 0 && "pr-7",
          )}
        />
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => onChange("")}
            title={t("profile.flairClear")}
            aria-label={t("profile.flairClear")}
            className="absolute right-0 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center text-muted-foreground/60 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
