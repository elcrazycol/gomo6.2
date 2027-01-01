import { Link } from "react-router-dom";
import { UserAvatar } from "@/components/UserAvatar";
import { ProfileHoverCard } from "@/components/ProfileHoverCard";
import { profileUrl } from "@/utils/entityUrl";
import { useMentionProfile } from "@/utils/mentionProfiles";

interface MentionLinkProps {
  username: string;
  /** Messenger surfaces skip the mini-profile preview on mention hover/tap. */
  disableHoverCard?: boolean;
}

const inlineMention =
  "inline max-w-full align-baseline font-medium no-underline transition-colors break-words";

/**
 * Rendered @-mention: just the small avatar (when the user has one and privacy
 * allows it) followed by @username, inline with the post text — no chip/pill.
 *
 * The route comes from the resolved profile's public_id when allowed, else its
 * UUID, so a private-profile viewer who cannot see the public number still gets
 * a valid profile link. The avatar URL is whatever the server's AvatarFor rule
 * returned for this viewer (real avatar, owner's public-avatar stand-in, or
 * nothing); the mention loader re-resolves on every `profile-cache:invalidate`
 * so an avatar or privacy change is reflected while the page stays open.
 */
export const MentionLink = ({ username, disableHoverCard = false }: MentionLinkProps) => {
  const handle = username.trim().replace(/^@+/, "");
  const { profile, loaded } = useMentionProfile(handle);

  if (!handle) return null;

  if (loaded && profile && !profile.hidden) {
    const hasAvatar = Boolean(profile.avatar_url);
    const to = profileUrl({ id: profile.id, public_id: profile.public_id ?? null });
    const linkClass = `${inlineMention} text-primary hover:text-primary/80 hover:underline`;

    const content = (
      <>
        {hasAvatar && (
          <span
            className="inline-block shrink-0 overflow-hidden rounded-full"
            style={{ width: 20, height: 20, marginLeft: "0.32em", marginRight: 1, verticalAlign: "-0.45em" }}
          >
            <UserAvatar
              src={profile.avatar_url}
              userId={profile.id}
              alt={`${profile.username} avatar`}
              className="h-full w-full text-[10px]"
            />
          </span>
        )}
        <span>@{profile.username}</span>
      </>
    );

    if (!to) {
      return <span className={linkClass}>{content}</span>;
    }
    const link = (
      <Link
        to={to}
        className={linkClass}
        title={`Профиль пользователя @${profile.username}`}
        data-mention-link={profile.username}
      >
        {content}
      </Link>
    );
    if (disableHoverCard) return link;
    return (
      <ProfileHoverCard userId={profile.id} inline>
        {link}
      </ProfileHoverCard>
    );
  }

  // Loading: same inline footprint without a link yet. Missing or privacy-
  // hidden (block / anonymous / profile_visibility=nobody): muted
  // non-clickable text, no avatar and no hint about why.
  const muted = loaded;
  return (
    <span
      className={`${inlineMention} ${
        muted
          ? "text-muted-foreground"
          : "text-primary/80"
      }`}
      data-mention-pending={muted ? undefined : "true"}
    >
      @{handle}
    </span>
  );
};
