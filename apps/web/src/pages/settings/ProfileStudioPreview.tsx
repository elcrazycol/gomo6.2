import { parseCssToStyle } from "@/utils/profileCustomization";
import { renderFlairContent } from "@/components/profile/ProfileFlair";
import { storageUrl } from "@/utils/storage";
import { UserInlineBadges, UserLevelBadge } from "@/components/UserInlineBadges";
import { SeededPattern } from "@/components/SeededPattern";

interface ProfileStudioPreviewProps {
  username: string;
  displayName: string;
  /** Stable identity for the generative fallback (user id). */
  seedKey?: string;
  avatarUrl: string | null;
  /** Storage key of the background (or absolute URL). */
  backgroundUrl: string | null;
  usernameCss: string;
  nicknameEmojiId: string | null;
  flair?: string | null;
  flairCss?: string | null;
}

/**
 * The profile header exactly as a visitor sees it.
 *
 * Deliberately flat: no card, no rounded panel, no tinted backing — just the
 * banner, the overlapping avatar and the styled name, separated from the
 * editors below by a single hairline. It mirrors the real profile (same
 * seed-pattern fallback, same scrim) without upload controls.
 */
export function ProfileStudioPreview({
  username,
  displayName,
  seedKey,
  avatarUrl,
  backgroundUrl,
  usernameCss,
  nicknameEmojiId,
  flair,
  flairCss,
}: ProfileStudioPreviewProps) {
  const avatarSrc = avatarUrl ? storageUrl("post-images", avatarUrl) || avatarUrl : null;
  const bgSrc = backgroundUrl ? storageUrl("post-images", backgroundUrl) || backgroundUrl : null;
  const patternKey = seedKey || username || "anon";
  const usernameStyle = parseCssToStyle(usernameCss);
  const flairStyle = parseCssToStyle(flairCss);

  return (
    <section className="overflow-hidden border-b border-border/50 pb-4">
      {/* Banner */}
      <div className="relative h-24 w-full overflow-hidden sm:h-28">
        {bgSrc ? (
          <img src={bgSrc} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <SeededPattern seedKey={patternKey} className="absolute inset-0 h-full w-full" />
        )}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-16"
          style={{ backgroundImage: "linear-gradient(to top, oklch(var(--background)/0.95) 0%, transparent 100%)" }}
          aria-hidden="true"
        />
      </div>

      {/* Identity */}
      <div className="relative px-4 pb-4">
        <div className="-mt-8 flex items-end gap-3">
          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full border-2 border-background bg-muted">
            {avatarSrc ? (
              <img src={avatarSrc} alt="" className="h-full w-full object-cover" />
            ) : (
              <SeededPattern seedKey={patternKey} className="block h-full w-full" />
            )}
          </div>
          <div className="min-w-0 flex-1 pb-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <UserLevelBadge
                userId={seedKey ?? ""}
                nicknameStyle={usernameStyle}
                sizeClassName="h-[22px] w-[22px] text-[11px]"
              />
              <span
                className="truncate text-xl font-bold leading-tight"
                style={usernameStyle}
              >
                {displayName.trim() || username || "Ваше имя"}
              </span>
              <UserInlineBadges
                userId={seedKey ?? ""}
                emojiId={nicknameEmojiId}
                className="contents"
              />
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">@{username}</span>
              <span className="text-muted-foreground/40">·</span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                онлайн
              </span>
            </div>
            {flair && (
              <div
                dir="auto"
                className="mt-1.5 max-w-full text-[15px] font-bold leading-snug tracking-tight text-foreground [overflow-wrap:anywhere]"
                style={flairStyle}
              >
                {renderFlairContent(flair)}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
