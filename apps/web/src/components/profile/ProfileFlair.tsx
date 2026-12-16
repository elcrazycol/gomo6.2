import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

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
  centered?: boolean;
  onClick?: () => void;
  className?: string;
}

/**
 * Compact tagline pill shown directly underneath `@username · онлайн` and above
 * the profile action buttons. Renders nothing when empty or hidden by privacy.
 */
export function ProfileFlair({
  flair,
  centered = true,
  onClick,
  className,
}: ProfileFlairProps) {
  const text = normalizeFlairText(flair);
  if (!text) return null;

  const pillClasses = cn(
    "inline-block max-w-[min(100%,30rem)] rounded-2xl border border-border/65 bg-muted/50 px-3 py-1 text-[13px] font-medium leading-snug text-foreground/90 [overflow-wrap:anywhere]",
    centered ? "text-center" : "text-left",
    onClick && "cursor-pointer transition-colors hover:border-primary/40 hover:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
    className,
  );

  if (onClick) {
    return (
      <button
        type="button"
        dir="auto"
        data-testid="profile-flair"
        onClick={onClick}
        className={pillClasses}
      >
        {text}
      </button>
    );
  }

  return (
    <div
      dir="auto"
      data-testid="profile-flair"
      className={pillClasses}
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
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <Label htmlFor={inputId}>{t("profile.flair")}</Label>
        <span
          data-testid="profile-flair-counter"
          className={cn(
            "text-xs tabular-nums transition-colors",
            atLimit ? "font-medium text-primary" : "text-muted-foreground",
          )}
        >
          {count}/{FLAIR_MAX_LENGTH}
        </span>
      </div>
      <div className="relative">
        <Input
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
          className={cn(value.length > 0 && "pr-9")}
        />
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => onChange("")}
            title={t("profile.flairClear")}
            aria-label={t("profile.flairClear")}
            className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
