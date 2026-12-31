import { useEffect, useState, memo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { parseCssToStyle } from "@/utils/profileCustomization";
import { PROFILE_CACHE_INVALIDATE_EVENT, profileCacheInvalidateUserId } from "@/utils/profileCacheEvents";
import { UserInlineBadges, UserLevelBadge } from "./UserInlineBadges";
import { ProfileHoverCard } from "./ProfileHoverCard";
import { useProfileCache } from "@/contexts/ProfileCacheContext";
import { profileUrl } from "@/utils/entityUrl";
import { warmRouteIntent } from "@/lib/routeChunks";

interface CachedProfile {
  username: string;
  display_name?: string | null;
  nickname_emoji_id?: string | null;
  public_id?: number | null;
  color?: string;
  customization?: {
    username_css?: string;
  };
}

interface HeaderUsernameProps {
  userId: string;
  className?: string;
}

export const HeaderUsername = memo(({ userId, className = "" }: HeaderUsernameProps) => {
  const navigate = useNavigate();
  const { getProfile, loadProfile } = useProfileCache();
  const getProfileRef = useRef(getProfile);
  getProfileRef.current = getProfile;
  const loadProfileRef = useRef(loadProfile);
  loadProfileRef.current = loadProfile;

  const [state, setState] = useState<{ userId: string; data?: CachedProfile }>(() => ({
    userId,
    data: getProfile(userId) as CachedProfile | undefined,
  }));
  // Synchronously swap to the new user's cached row on a prop change — never
  // paint the previous user's name for a frame.
  let active = state;
  if (state.userId !== userId) {
    active = { userId, data: getProfile(userId) as CachedProfile | undefined };
    setState(active);
  }

  useEffect(() => {
    let alive = true;
    const apply = (value: unknown) => {
      if (!alive || !value) return;
      const data = value as CachedProfile;
      // EMPTY_PROFILE (failed lookup) carries neither username nor id: keep
      // the last painted name instead of blanking the header.
      if (!data.username && !(data as { id?: string }).id) return;
      setState((prev) => (prev.userId === userId && prev.data !== data ? { userId, data } : prev));
    };
    const load = () => {
      const cached = getProfileRef.current(userId) as CachedProfile | undefined;
      if (cached) {
        apply(cached);
        return;
      }
      void Promise.resolve(loadProfileRef.current(userId))
        .then(apply)
        .catch(() => {});
    };
    load();
    const onInvalidate = (event: Event) => {
      const changed = profileCacheInvalidateUserId(event);
      if (changed && changed !== userId) return;
      load();
    };
    window.addEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    return () => {
      alive = false;
      window.removeEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    };
  }, [userId]);

  const profileData = active.data;
  if (!profileData) {
    return null;
  }	const usernameStyle = profileData.customization?.username_css
    ? parseCssToStyle(profileData.customization.username_css)
    : {};

  // Neutral, like every other nickname: inherits the header's foreground colour
  // (dark on light glass, light on dark glass) instead of the theme's quote
  // accent + white halo.
  const usernameClassName = `text-sm sm:text-base`;

  return (
    <ProfileHoverCard userId={userId} inline hoverOnly>
      <span
        className={`inline-flex items-center gap-1 cursor-pointer ${className}`}
        onClick={() => {
          const to = profileUrl({ id: userId, public_id: profileData.public_id });
          // A span, not a link — no hover intent to warm from.
          warmRouteIntent(to);
          navigate(to);
        }}
        style={{ userSelect: 'none' }}
      >
        <UserLevelBadge userId={userId} nicknameStyle={usernameStyle} />
        <span className={`${usernameClassName} inline-block hover:text-foreground`} style={usernameStyle}>
          {profileData.display_name?.trim() || profileData.username || 'Профиль'}
        </span>
        <UserInlineBadges
          userId={userId}
          emojiId={profileData.nickname_emoji_id}
          className="contents"
        />
      </span>
    </ProfileHoverCard>
  );
});

HeaderUsername.displayName = 'HeaderUsername';
