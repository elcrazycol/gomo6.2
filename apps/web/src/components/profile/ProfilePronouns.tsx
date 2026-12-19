import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Hard cap on the pronoun label length in Unicode code points.
 * Kept in sync with `profiles.MaxPronounsLength` in
 * apps/backend-go/internal/profiles/pronouns.go and `users_pronouns_length`
 * in 180_user_pronouns.sql.
 */
export const PRONOUNS_MAX_LENGTH = 15;
export const PRONOUNS_MIN_SLASHES = 1;
export const PRONOUNS_MAX_SLASHES = 2;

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

export function countPronounsCodePoints(value: string): number {
  return Array.from(value).length;
}

/** Cleans live input/paste text and caps it at PRONOUNS_MAX_LENGTH code points. */
export function sanitizePronounsDraft(raw: string): string {
  const singleLine = stripControlChars(raw.replace(/[\r\n\t]+/g, " "));
  const chars = Array.from(singleLine);
  if (chars.length <= PRONOUNS_MAX_LENGTH) return singleLine;
  return chars.slice(0, PRONOUNS_MAX_LENGTH).join("");
}

const ALLOWED_CHAR = /^[\p{L}\p{M}\s\-'’]$/u;

export interface PronounsValidation {
  valid: boolean;
  normalized: string;
  error?: "format" | "too_long";
}

/**
 * Canonical validation matching backend `profiles.NormalizePronouns`:
 * 2–3 non-empty slash-separated parts, letters/marks/spaces/hyphens/
 * apostrophes only, at most 15 code points in total. An empty value is valid
 * and clears the field.
 */
export function validatePronouns(raw: string): PronounsValidation {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, normalized: "" };

  const parts = trimmed.split("/");
  if (parts.length < 2 || parts.length > 3) {
    return { valid: false, error: "format", normalized: trimmed };
  }

  const normalizedParts: string[] = [];
  for (const part of parts) {
    const collapsed = part.replace(/\s+/g, " ").trim();
    if (!collapsed) return { valid: false, error: "format", normalized: trimmed };
    for (const ch of collapsed) {
      if (!ALLOWED_CHAR.test(ch)) {
        return { valid: false, error: "format", normalized: trimmed };
      }
    }
    normalizedParts.push(collapsed);
  }

  const normalized = normalizedParts.join("/");
  if (countPronounsCodePoints(normalized) > PRONOUNS_MAX_LENGTH) {
    return { valid: false, error: "too_long", normalized };
  }
  return { valid: true, normalized };
}

/** Live display form: trims and removes padding around slashes. */
export function formatPronounsDisplay(raw: string): string {
  return raw
    .trim()
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ");
}

export interface ProfilePronounsFieldProps {
  value: string;
  onChange: (value: string) => void;
  inputId?: string;
}

/** Pronoun input placed in ProfileEditPanel next to the flair field. */
export function ProfilePronounsField({
  value,
  onChange,
  inputId = "profile-pronouns-input",
}: ProfilePronounsFieldProps) {
  const { t } = useTranslation();
  const count = countPronounsCodePoints(value);
  const atLimit = count >= PRONOUNS_MAX_LENGTH;
  const check = validatePronouns(value);
  const invalid = value.trim().length > 0 && !check.valid;

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <Label
          htmlFor={inputId}
          className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground"
        >
          {t("profile.pronouns")}
        </Label>
        <span
          data-testid="profile-pronouns-counter"
          className={cn(
            "text-[11px] tabular-nums transition-colors",
            atLimit || invalid ? "font-medium text-primary" : "text-muted-foreground/70",
          )}
        >
          {count}/{PRONOUNS_MAX_LENGTH}
        </span>
      </div>
      <div className="relative">
        <input
          id={inputId}
          type="text"
          dir="auto"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(sanitizePronounsDraft(event.target.value))}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          placeholder={t("profile.pronounsPlaceholder")}
          aria-label={t("profile.pronouns")}
          aria-invalid={invalid || undefined}
          className={cn(
            "h-9 w-full border-0 border-b border-transparent bg-transparent px-0 py-1 text-[15px] leading-relaxed text-foreground outline-none ring-0 shadow-none transition-colors placeholder:text-muted-foreground/45 hover:border-border/40 focus:border-border/70",
            value.length > 0 && "pr-7",
          )}
        />
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => onChange("")}
            title={t("profile.pronounsClear")}
            aria-label={t("profile.pronounsClear")}
            className="absolute right-0 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center text-muted-foreground/60 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
