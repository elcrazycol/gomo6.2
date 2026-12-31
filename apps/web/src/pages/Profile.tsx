import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams, useNavigate, useLocation, useNavigationType, useSearchParams } from "react-router-dom";
import { ArrowDown, Edit2, ImagePlus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/integrations/api/compat";
import { apiClient } from "@/integrations/api/client";
import { storageUrl } from "@/utils/storage";
import { Button } from "@/components/ui/button";
import { PentagramLoader } from "@/components/PentagramLoader";
import { useLoadingBarStore } from "@/stores/loadingBarStore";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { ProcessedContent } from "@/components/ProcessedContent";
import { SpotifyNowPlaying } from "@/components/SpotifyNowPlaying";
import { useUserRealtimeStatus } from "@/hooks/useRealtimeStatus";
import { dispatchProfileCacheInvalidate, getProfileCustomization, type ProfileCustomization } from "@/utils/profileCustomization";
import { getCachedProfileSummary, type FeaturedBadgeSummary } from "@/utils/profileSummaryLoader";
import { PROFILE_CACHE_INVALIDATE_EVENT } from "@/utils/profileCacheEvents";
import type { ProfileBackgroundVariant } from "@/utils/profileBackground";
import { isValidThemeTokens, applyProfileThemeTokens } from "@/utils/profileTheme";
import { getCurrentUserMeta } from "@/utils/currentUserMeta";
import { useFriendsStore } from "@/stores/friendsStore";
import { useProfileData } from "./profile/useProfileData";
import { warmProfilePageRow, peekWarmedProfilePageRow } from "@/routes/data/profileData";
import { useProfileEditing } from "./profile/useProfileEditing";
import { ProfileHeader } from "./profile/ProfileHeader";
import { ProfileFieldReportMenu } from "@/components/profile/ProfileFieldReportMenu";
import { ProfileStats } from "./profile/ProfileStats";
import { ProfileEditPanel } from "./profile/ProfileEditPanel";
import { ProfileTabs, type ProfileTab } from "./profile/ProfileTabs";
import { ProfileBadgeShowcase } from "@/components/profile/ProfileBadgeShowcase";
import { featuredBadgeToTrophy, pickFeaturedBadge } from "@/utils/trophies";
import { ProfilePinnedThreads } from "./profile/ProfilePinnedThreads";
import { MediaAttachmentsProvider } from "@/components/editor/media/mediaViewContext";
import { ensureAttachmentIds, type MediaAttachment } from "@/components/editor/media/mediaSchema";
import type { AttachmentMeta } from "@/utils/mediaUpload";
import { HiddenProfileView } from "./profile/HiddenProfileView";
import { messengerApi } from "@/services/messengerApi";
import { wsService } from "@/services/websocket";
import { toast } from "sonner";
import { useOwnerStories } from "@/components/stories/useOwnerStories";
import { useStoriesStore } from "@/stores/storiesStore";
import { hasUnreadCloseFriends } from "@/types/stories";
import { UsernameDialog, AvatarGalleryDialog } from "./profile/ProfileDialogs";
import type { Profile, ProfilePrivacyData } from "./profile/types";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ProfileSkeleton } from "@/components/skeletons/ContentSkeletons";
import {
  EASE_OUT_EXPO,
  morphOrigin,
  morphTransition,
  springFor,
} from "@/lib/motion";
import { AvatarMorph } from "@/components/profile/AvatarMorph";
import { CreateFab } from "@/components/CreateFab";
import { isAnimatedAvatarUrl } from "@/components/UserAvatar";
import { SeededPattern } from "@/components/SeededPattern";
import { toViewportRect, type ViewportRect } from "@/utils/domRect";
import { readProfileAvatarOrigin } from "@/utils/profileAvatarTransition";
import { ForumProfilePanel } from "./profile/ForumProfilePanel";
import { DEFAULT_FORUM_SIDE, PROFILE_VIEW_MODE_EVENT, getProfileViewMode, type ForumSide } from "@/lib/profileViewMode";

/** Whether the viewport is wide enough for the desktop-only forum layout. */
const isDesktopViewport = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(min-width: 1024px)").matches;

/** The stats row (posts/comments · likes · views · aura) is parked while the
 *  profile page is being redesigned — it will come back in a different place.
 *  Flip this to true to render it again; nothing else needs to change. */
const SHOW_PROFILE_STATS_ROW = false;

// Profile tab names in the address bar: ?tab=wall|posts|comments|gifts.
// `posts` is the user-facing name of the internal `threads` tab.
const PROFILE_TAB_PARAM: Record<ProfileTab, string> = {
  wall: "wall",
  threads: "posts",
  comments: "comments",
  gifts: "gifts",
};

const parseProfileTabParam = (value: string | null): ProfileTab | null => {
  switch ((value ?? "").trim().toLowerCase()) {
    case "wall":
      return "wall";
    case "posts":
    case "threads":
      return "threads";
    case "comments":
      return "comments";
    case "gifts":
      return "gifts";
    default:
      return null;
  }
};

/**
 * Profile page — orchestration shell. The loaded row + privacy flags and the
 * viewer guards live here; rendering is delegated to presentational components
 * (ProfileHeader/ProfileStats/ProfileEditPanel/ProfileTabs/ProfileDialogs) and
 * domain state to useProfileData (achievements/threads/avatars/gifts) and
 * useProfileEditing (edit mode, avatar/background/theme/username flows).
 */
const Profile = () => {
  const { t } = useTranslation();
  const { userId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [searchParams, setSearchParams] = useSearchParams();
  const prefersReducedMotion = useReducedMotion();
  const profileAvatarOrigin = useMemo(
    () => navigationType === "PUSH" ? readProfileAvatarOrigin(location.state) : null,
    [location.state, navigationType],
  );

  // The route preloader warmed this profile's row under the same viewer-scoped
  // key the page reads (App keeps the previous screen until it resolves — see
  // AppRoutes), so it is usually already cached at mount. Peek it
  // SYNCHRONOUSLY so the header belongs to the very first painted frame.
  // Without this the page first committed an empty shell — page background
  // only — and on iOS/PWA (several frames of jank follow the swap) everything
  // then popped in un-animated, with the wall cascade trailing behind it. The
  // prewarmed values are safe to show: private content is stripped
  // server-side, and the privacy/friendship guards below self-correct when
  // their reads arrive. A missed peek degrades to loadProfile's own flow.
  const peekWarmRow = () => peekWarmedProfilePageRow(userId ?? "");
  const [profile, setProfile] = useState<Profile | null>(() => peekWarmRow());
  const [avatarUrl, setAvatarUrl] = useState<string | null>(() => peekWarmRow()?.avatar_url ?? null);
  // True only when the avatar is deliberately hidden by privacy (server strips
  // avatar_url for non-friends). A fresh account with no upload keeps the
  // generated avatar circle visible.
  const [avatarHidden, setAvatarHidden] = useState(false);
  const [lastSeen, setLastSeen] = useState<string | null>(() => {
    const row = peekWarmRow();
    return row?.last_seen ?? row?.last_seen_at ?? null;
  });
  const [isOnline, setIsOnline] = useState<boolean>(() => peekWarmRow()?.is_online || false);
  // Canonical id whose presence was last set from a live source (Redis status
  // endpoint or WebSocket). A slower loadProfile response must not overwrite
  // it with the profile row's stale cached is_online/last_seen.
  const livePresenceForRef = useRef<string | null>(null);
  // A route parameter can resolve to nothing (deleted account, or an old public
  // number that was reissued). Without this flag the page rendered an empty
  // <main> forever — a link to a dead profile used to look like a broken site.
  const [notFound, setNotFound] = useState(false);
  const [currentUser, setCurrentUser] = useState<{ id: string } | null>(null);
  const [isModerator, setIsModerator] = useState(false);
  const [currentUserUsername, setCurrentUserUsername] = useState("");
  const [currentUserColor, setCurrentUserColor] = useState("");
  // Record a profile visit once per profile/viewer — strong author-interest
  // signal for the feed recommendations.
  const recordedProfileViewRef = useRef<string | null>(null);
  useEffect(() => {
    const profileID = profile?.id;
    const viewerID = currentUser?.id;
    if (!profileID || !viewerID || profileID === viewerID) return;
    const key = `${viewerID}:${profileID}`;
    if (recordedProfileViewRef.current === key) return;
    recordedProfileViewRef.current = key;
    void apiClient
      .rawRequest(`/api/v1/profiles/${encodeURIComponent(profileID)}/view`, { method: "POST" })
      .catch(() => {});
  }, [profile?.id, currentUser?.id]);
  // Peek the warmed profile summary synchronously: the route preloader fetches
  // it alongside the profile row, so nickname styling and the pinned badge are
  // already known on the very first painted frame.
  const peekSummary = () => (userId ? getCachedProfileSummary(userId) : null);
  const [customization, setCustomization] = useState<ProfileCustomization | null>(() => {
    const summary = peekSummary();
    return (summary?.customization as ProfileCustomization | null) ?? null;
  });
  const [featuredBadgeSummary, setFeaturedBadgeSummary] = useState<FeaturedBadgeSummary | null>(
    () => peekSummary()?.featured_badge ?? null,
  );
  const [nicknameEmojiId, setNicknameEmojiId] = useState<string | null>(() => peekSummary()?.nickname_emoji_id ?? null);
  const [showLastSeen, setShowLastSeen] = useState(true);
  const [showOnlineStatus, setShowOnlineStatus] = useState(true);
  const [showProfileWall, setShowProfileWall] = useState(true);
  const [wallRefreshKey, setWallRefreshKey] = useState(0);
  // The create-post form is opened from a floating button that stays on screen
  // on every profile tab; this state drives the form inside ProfileWall.
  const [wallCreateOpen, setWallCreateOpen] = useState(false);
  const [wallPostsPolicy, setWallPostsPolicy] = useState<"everyone" | "friends" | "nobody">("everyone");
  const [activeTab, setActiveTab] = useState<ProfileTab>(
    () => parseProfileTabParam(searchParams.get("tab")) ?? 'wall',
  );
  const [showThreadsTab, setShowThreadsTab] = useState(true);
  const [showProfileStats, setShowProfileStats] = useState(false);
  const [showDetailedStats, setShowDetailedStats] = useState(false);
  const [statsVisibility, setStatsVisibility] = useState<Record<string, boolean>>({
    aura: false,
    posts: false,
    comments: false,
    likes: false,
    time: false,
  });
  const [privateProfile, setPrivateProfile] = useState(false);
  // H3 (security audit): hide toggles default to FALSE, matching the new DB
  // defaults (migrations 082/083) — a missing value means "visible", not
  // "hidden", for public profiles.
  const [privateHideWall, setPrivateHideWall] = useState(false);
  const [privateHideThreads, setPrivateHideThreads] = useState(true);
  const [privateHideStats, setPrivateHideStats] = useState(false);
  const [privateHideFriends, setPrivateHideFriends] = useState(true);
  const [privateHideGifts, setPrivateHideGifts] = useState(true);
  const [privateHideAchievements, setPrivateHideAchievements] = useState(true);
  const [isMutualFriend, setIsMutualFriend] = useState<boolean | null>(null);
  const [privacyChecked, setPrivacyChecked] = useState(false);
  // The viewer's own block of this profile — drives «Заблокировать» /
  // «Разблокировать» in the actions menu.
  const [blockedByMe, setBlockedByMe] = useState(false);
  const [blockPending, setBlockPending] = useState(false);
  // Profile-background display variant. The owner-facing choice («на весь
  // экран», «карточка», …) is parked while the profile is being redesigned:
  // every profile renders the single standard banner strip, whatever
  // profile_customization.background_variant says. Re-enabling the variants is
  // a one-line change back to the stored value.
  // State (never updated) instead of a const literal so the parked variant
  // branches below still type-check and stay easy to re-enable.
  const [bgVariant] = useState<ProfileBackgroundVariant>("banner");
  // Forum layout ("unfolded" profile). Session-only — resets on navigation and
  // is never persisted. `forumSide` is the side that hosts the panel and is kept
  // while it animates out so the exit keeps its direction/order; `panelVisible`
  // drives the AnimatePresence presence; `forumLayout` keeps the wide
  // two-column layout until the exit animation finishes, so the container and
  // content never snap shut mid-animation.
  const [forumSide, setForumSide] = useState<ForumSide | null>(null);
  const [panelVisible, setPanelVisible] = useState(false);
  const [forumLayout, setForumLayout] = useState(false);

  // First paint vs. later transitions. `AnimatePresence initial={false}` would
  // reach EVERY nested motion element through PresenceContext — not just its
  // direct child — and silently suppress the entrance of the header, stats and
  // cards until the subtree remounts (that is why the wall only started
  // cascading after one visit to edit mode). So the presence wrapper stays
  // neutral and the direct children opt out on their own first mount instead.
  const didPaintRef = useRef(false);
  useEffect(() => {
    didPaintRef.current = true;
  }, []);

  useEffect(() => {
    const checkAuth = async () => {
      const { data: { user } } = await api.auth.getUser();
      setCurrentUser(user);

      if (user) {
        // Roles + nickname color + username via a TTL-cached single batched
        // call — every page used to fire these 3 fetches independently.
        const meta = await getCurrentUserMeta(user.id);
        setIsModerator(meta.roles.some((r) => r === 'moderator' || r === 'admin'));
        setCurrentUserUsername(meta.username);
        setCurrentUserColor(meta.color);
      }
    };
    checkAuth();

    const { data: { subscription } } = api.auth.onAuthStateChange(
      (_event: unknown, session: { user: { id: string } | null } | null) => {
        setCurrentUser(session?.user ?? null);
      }
    );

    return () => subscription.unsubscribe();
  }, []);

  // Owner's auto-theme (Settings → custom profile): while viewing a profile
  // whose owner enabled it, apply their theme tokens to the page root so the
  // header, buttons and cards match their background/avatar. Cleanup restores
  // the viewer's own theme when leaving the profile.
  useEffect(() => {
    const tokens = profile?.theme_tokens;
    if (!profile?.theme_enabled || !tokens || !isValidThemeTokens(tokens)) return;
    const cleanup = applyProfileThemeTokens(tokens);
    return cleanup;
  }, [profile?.theme_enabled, profile?.theme_tokens]);

  const profileLoadGenerationRef = useRef(0);

  const loadProfile = useCallback(async () => {
    // Only the newest reload may commit: overlapping invalidations during an
    // edit used to let an older response land last and flip the username /
    // avatar / drops back for a frame.
    const generation = ++profileLoadGenerationRef.current;
    const isCurrent = () => generation === profileLoadGenerationRef.current;

    const sessionAuth = await api.auth.getSession();
    if (!isCurrent()) return;
    const localSessionUser = sessionAuth.data.session?.user;

    // The route parameter is a public number on new links and a UUID on old
    // ones, so the profile row is resolved FIRST: the privacy, friendship,
    // customization and realtime reads below all need the canonical UUID, and
    // the owner check can only be made once the row is known. Shared with the
    // route preloader (viewer-scoped key + SWR window), so back-navigation
    // within the stale window paints the header instantly and revalidates in
    // the background.
    const profileData = await warmProfilePageRow(localSessionUser?.id, userId ?? "");
    if (!isCurrent()) return;

    const data = profileData;

    setNotFound(!data);

    // Paint the row the moment it is known — the route preloader usually has it
    // cached already, so this lands immediately after the swap. Privacy,
    // friendship and customization then fill in as they arrive; nothing
    // sensitive flashes (private content is stripped server-side and the derived
    // guards self-correct).
    if (data) {
      setProfile({
        ...data,
        bio_json: (data as { bio_json?: unknown }).bio_json ?? undefined,
        aura: data.aura ?? 0,
        drops: data.drops ?? 0,
        wall_post_count: data.wall_post_count ?? 0,
        comment_count: data.comment_count ?? 0,
        likes_received_count: data.likes_received_count ?? 0,
        views_received_count: data.views_received_count ?? 0,
      });
      setAvatarUrl(data.avatar_url);
      if (livePresenceForRef.current !== data.id) {
        setLastSeen(data.last_seen ?? data.last_seen_at ?? null);
        setIsOnline(data.is_online || false);
      }
      setBlockedByMe(Boolean(data.blocked_by_me));
    }

    const profileId = data?.id ?? "";
    const isOwnProfileBySession = !!localSessionUser?.id && localSessionUser.id === profileId;

    // The two dependent reads stay parallel with each other. Friendship status
    // is NOT fetched here: it lives in the shared friends store (the same
    // source the FriendButton reads), so the page and the button share one
    // request and the guards below follow later button actions without reload.
    let privacyRes: Response | null = null;
    let customization: Awaited<ReturnType<typeof getProfileCustomization>> | null = null;
    if (profileId) {
      [privacyRes, customization] = await Promise.all([
        // /users/:id/privacy derives every section gate from the owner's v2
        // privacy config (audiences), for both the owner and foreign viewers.
        fetch(`/api/v1/users/${profileId}/privacy`),
        getProfileCustomization(profileId),
      ]);
    }
    if (!isCurrent()) return;

    if (data) {
      // Privacy flags for online status, wall and stats. Parsed from the two
      // response shapes: the owner's row comes back as an array, the foreign
      // endpoint returns an object.
      let privacyData: ProfilePrivacyData | null = null;
      if (privacyRes) {
        try {
          const privacyJson = await privacyRes.json();
          if (!isCurrent()) return;
          privacyData = (privacyJson.data ?? null) as ProfilePrivacyData | null;
        } catch {
          privacyData = null;
        }
      }

      if (privacyData) {
        setShowLastSeen(privacyData.show_last_seen ?? true);
        setShowOnlineStatus(privacyData.show_online_status ?? true);
        setShowProfileWall(privacyData.show_profile_wall ?? true);
        setWallPostsPolicy(privacyData.wall_posts_policy ?? (privacyData.allow_wall_posts_from_others === false ? "nobody" : "everyone"));
        setShowThreadsTab(privacyData.show_threads_tab ?? true);
        setShowProfileStats(privacyData.show_profile_stats ?? true);
        setShowDetailedStats(privacyData.show_detailed_stats ?? false);
        {
          const raw = privacyData.stats_visibility || {};
          setStatsVisibility({
            aura: Boolean(raw.aura),
            posts: Boolean(raw.posts),
            comments: Boolean(raw.comments ?? raw.replies),
            likes: Boolean(raw.likes ?? raw.postLikes ?? raw.threadLikes),
            time: Boolean(raw.time),
          });
        }
        setPrivateProfile(privacyData.private_profile ?? false);
        setAvatarHidden(!isOwnProfileBySession && Boolean(privacyData.private_hide_avatar));
        setPrivateHideWall(privacyData.private_hide_wall ?? false);
        setPrivateHideThreads(privacyData.private_hide_threads ?? true);
        setPrivateHideStats(privacyData.private_hide_stats ?? false);
        setPrivateHideFriends(privacyData.private_hide_friends ?? true);
        setPrivateHideGifts(privacyData.private_hide_gifts ?? true);
        setPrivateHideAchievements(privacyData.private_hide_achievements ?? true);
      }

      // Friendship status for the private-profile guards. Use the session user
      // (localSessionUser) instead of React state currentUser to avoid a race
      // where currentUser is not yet set. The value is resolved through the
      // shared friends store (deduped with the FriendButton); the reactive
      // subscription below then keeps the guards in sync with later actions.
      // Guests cannot read a foreign user's friend status (protected endpoint)
      // and the owner is always a friend — no request in both cases.
      if (isOwnProfileBySession) {
        setIsMutualFriend(true);
      } else if (localSessionUser?.id) {
        setIsMutualFriend(null);
        void useFriendsStore.getState().checkStatus(profileId).then((rel) => {
          setIsMutualFriend(rel.friendship === "friends");
        });
      } else {
        setIsMutualFriend(false);
      }
      setPrivacyChecked(true);

      // Customization is already fetched in parallel above (the nickname emoji
      // lives on the user profile, not in profile_customization — the latter
      // is read-scoped to the viewer). Only overwrite when a real summary row
      // arrived: a transient failure resolves null and must not strip the
      // nickname styling / featured badge for a frame.
      const summary = getCachedProfileSummary(profileId);
      if (summary) {
        setCustomization((summary.customization as ProfileCustomization | null) ?? null);
        setFeaturedBadgeSummary(summary.featured_badge ?? null);
      } else if (customization) {
        setCustomization(customization);
      }
      setNicknameEmojiId((data as { nickname_emoji_id?: string | null }).nickname_emoji_id || null);
    }
  }, [userId]);

  // Live online status via WebSocket presence — the previous 10s HTTP polling
  // fired 6 requests/min per open profile page for the same data.
  // Everything downstream of the route parameter needs the canonical UUID: the
  // realtime presence room, the tab-scoped queries (user_id=eq.<uuid>), the
  // owner checks and the messenger deep link. The parameter itself may be a
  // public number, so the resolved row id is what gets passed around.
  const resolvedUserId = profile?.id ?? "";

  // Live friendship status for the private-profile guards below. The store is
  // the single source (loadProfile resolves through it too), so accepting a
  // friend request via the FriendButton updates the guards without a reload.
  const liveFriendStatus = useFriendsStore((s) =>
    resolvedUserId ? s.relationshipMap[resolvedUserId]?.friendship : undefined,
  );

  const realtimeStatus = useUserRealtimeStatus(
    resolvedUserId || undefined,
    !profile?.content_hidden,
  );
  useEffect(() => {
    if (!realtimeStatus) return;
    if (resolvedUserId) livePresenceForRef.current = resolvedUserId;
    setIsOnline(realtimeStatus.is_online);
    if (realtimeStatus.last_seen) setLastSeen(realtimeStatus.last_seen);
  }, [realtimeStatus, resolvedUserId]);

  // Presence is served by the Redis-backed status endpoint (never cached),
  // independent of the WebSocket: the profile row can come from the SWR cache
  // and the socket may still be connecting (or blocked by the browser), so
  // relying on it alone left the dot remembering an old «был(а) час назад»
  // while the owner was online. Realtime deltas still override this as they
  // arrive.
  useEffect(() => {
    const id = resolvedUserId;
    if (!id) return;
    let cancelled = false;
    const controller = new AbortController();
    fetch(`/api/v1/users/${encodeURIComponent(id)}/status`, {
      credentials: "include",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        const status = (json.data ?? json) as { is_online?: unknown; last_seen?: unknown };
        if (typeof status.is_online === "boolean") {
          livePresenceForRef.current = id;
          setIsOnline(status.is_online);
        }
        if (typeof status.last_seen === "string" && status.last_seen) {
          livePresenceForRef.current = id;
          setLastSeen(status.last_seen);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [resolvedUserId]);

  // Block / unblock straight from the profile actions menu. The server hides
  // the block from the other side entirely; here we only flip our own
  // affordance and refetch the row (presence/avatar are unaffected for the
  // blocker, as in Telegram).
  const handleToggleBlock = useCallback(async () => {
    if (!profile || blockPending) return;
    const next = !blockedByMe;
    setBlockPending(true);
    try {
      if (next) await messengerApi.blockUser(profile.id);
      else await messengerApi.unblockUser(profile.id);
      setBlockedByMe(next);
      toast.success(next ? "Пользователь заблокирован" : "Пользователь разблокирован");
      dispatchProfileCacheInvalidate(profile.id);
      void loadProfile();
    } catch {
      toast.error(next ? "Не удалось заблокировать" : "Не удалось разблокировать");
    } finally {
      setBlockPending(false);
    }
  }, [profile, blockedByMe, blockPending, loadProfile]);

  // A block can happen from the other side while this page is open. Two
  // signals bring the change without a reload:
  //   - profile_updated (feed room) — the profile really changed;
  //   - messenger_refresh (personal room) — a block/unblock, which may arrive
  //     before this client finished joining the feed room (fresh tab), so the
  //     personal event is the reliable one.
  useEffect(() => {
    if (!profile?.id) return;
    const profileId = profile.id;
    const reload = () => {
      // Dispatches the profile-cache invalidation event, whose listener below
      // performs the single reload (calling loadProfile here as well doubled
      // the fetch and could race two responses).
      dispatchProfileCacheInvalidate(profileId);
    };
    const offProfile = wsService.on("profile_updated", (message) => {
      const changed = (message.data as { user_id?: string } | undefined)?.user_id;
      if (changed && changed !== profileId) return;
      reload();
    });
    const offRefresh = wsService.on("messenger_refresh", reload);
    return () => {
      offProfile();
      offRefresh();
    };
  }, [profile?.id, loadProfile]);

  // Tab-scoped data (achievements, threads, avatar gallery, gifts) + edit-mode
  // state. Both hooks own their domains; they touch page state only through
  // the callbacks below.
  const data = useProfileData({
    userId: resolvedUserId,
    activeTab,
    currentUser,
    onAvatarUrlChange: setAvatarUrl,
  });

  const editing = useProfileEditing({
    userId: resolvedUserId,
    profile,
    currentUser,
    onProfileUpdate: setProfile,
    onAvatarUrlChange: setAvatarUrl,
    onNicknameEmojiChange: (emojiId) => {
      setNicknameEmojiId(emojiId || null);
      // The wall embeds the author's emoji in each post, so refetch it.
      setWallRefreshKey((k) => k + 1);
    },
    onReload: loadProfile,
    loadAvatarHistory: data.loadAvatarHistory,
  });

  // ── Profile privacy helpers ────────────────────────────────────────────────
  // Mirror the server-side rules (profileWallFinishSelectQuery and the per-
  // section CanViewUser* checks) so the client hides exactly what the backend
  // refuses to serve.
  const isOwnProfile = !!resolvedUserId && currentUser?.id === resolvedUserId;

  useEffect(() => {
    if (liveFriendStatus === undefined || !resolvedUserId || isOwnProfile) return;
    setIsMutualFriend(liveFriendStatus === "friends");
  }, [liveFriendStatus, resolvedUserId, isOwnProfile]);
  // ── Stories ───────────────────────────────────────────────────────────────
  // One read per profile visit feeds both the avatar ring and the viewer; the
  // store keeps the slide list, so marking a slide viewed shrinks the ring
  // immediately.
  const { stories: profileStories } = useOwnerStories("user", resolvedUserId || null);
  const openStoryViewer = useStoriesStore((state) => state.openViewer);
  const storyCount = profileStories.length;
  const storyReadCount = profileStories.filter((story) => story.is_viewed).length;
  const storyCloseFriends = hasUnreadCloseFriends(profileStories);
  const openProfileStories = () => {
    const firstUnread = profileStories.find((story) => !story.is_viewed) ?? profileStories[0];
    if (!firstUnread) return;
    openStoryViewer({
      ownerType: "user",
      ownerId: resolvedUserId,
      storyId: firstUnread.id,
      origin: "profile",
    });
  };

  // ── Avatar → gallery: one image, one spring ──────────────────────────────
  // The avatar grows into the full-screen photo and back as a single flying
  // element (components/profile/AvatarMorph) instead of a View Transition: the
  // browser can only cross-fade two snapshots, which dissolves a circle into a
  // square rather than opening a window.
  //
  // `avatarOriginRef` is whichever avatar is on screen — the header circle or the
  // forum panel's square cover.
  const avatarOriginRef = useRef<HTMLElement | null>(null);
  const setAvatarOrigin = useCallback((el: HTMLElement | null) => {
    avatarOriginRef.current = el;
  }, []);

  // The photo URL the header already displays — the morph flies the same object
  // the gallery opens on, so there is no swap of source mid-flight.
  const avatarSrc = avatarUrl ? storageUrl("post-images", avatarUrl) ?? avatarUrl : null;

  // `landed` is the handover step: the flight is over and the gallery's own photo
  // and chrome may appear, while the clone is still exactly on top of them. It
  // fades itself out a moment later, so nothing ever pops over the image.
  const [avatarMorph, setAvatarMorph] = useState<{
    direction: "open" | "close";
    src: string;
    from: ViewportRect;
    to?: ViewportRect;
    landed?: boolean;
  } | null>(null);
  const [profileEntryMorph, setProfileEntryMorph] = useState<{
    src: string;
    from: ViewportRect;
    to: ViewportRect;
  } | null>(null);
  const entryMorphStartedForRef = useRef<string | null>(null);

  const openAvatarGallery = () => {
    if (avatarMorph) return;
    const from = toViewportRect(avatarOriginRef.current?.getBoundingClientRect());
    if (!from || !avatarSrc || prefersReducedMotion) {
      void data.openAvatarGallery();
      return;
    }
    // The kit photo has to be decoded before the gallery mounts: without an
    // intrinsic size the <img> has no box, and the morph would have nothing to
    // land on (it would fall back to the plain open).
    const preload = new Image();
    preload.src = avatarSrc;
    const decoded = typeof preload.decode === "function" ? preload.decode().catch(() => undefined) : Promise.resolve();
    void decoded.then(() => {
      void data.openAvatarGallery();
      setAvatarMorph({ direction: "open", src: avatarSrc, from });
    });
  };

  const closeAvatarGallery = () => {
    if (avatarMorph) return;
    const from = toViewportRect(
      document.querySelector<HTMLElement>(".msg-lightbox-slide[data-active] .msg-lightbox-media")?.getBoundingClientRect(),
    );
    const to = toViewportRect(avatarOriginRef.current?.getBoundingClientRect());
    if (!from || !to || !avatarSrc || prefersReducedMotion) {
      data.closeAvatarGallery();
      return;
    }
    setAvatarMorph({ direction: "close", src: avatarSrc, from, to });
  };

  // What the viewer should be doing right now. Opening: step aside until the
  // flight lands, then let the photo and chrome come in under the clone. Closing:
  // keep fading out the whole time — dropping the class on landing would let the
  // dark backdrop flash back for the ~140 ms the clone spends dissolving.
  const galleryMorph: "open" | "close" | null = !avatarMorph
    ? null
    : avatarMorph.direction === "close"
      ? "close"
      : avatarMorph.landed
        ? null
        : "open";

  // The flight landed: opening reveals the photo + chrome under the clone;
  // closing has nothing to reveal (the viewer is already on its way out).
  const landAvatarMorph = () => {
    setAvatarMorph((current) => (current ? { ...current, landed: true } : current));
  };

  // The avatar's own furniture (the add-story badge) leaves for the flight and
  // comes back the moment it lands — waiting for the last frame of the handover
  // is what made it feel like it arrived late.
  const avatarFurnitureHidden = !!avatarMorph && !avatarMorph.landed;

  // The clone is gone. Closing: the photo is back on the avatar, so the viewer
  // can go away for real.
  const finishAvatarMorph = () => {
    setAvatarMorph((current) => {
      if (current?.direction === "close") data.closeAvatarGallery();
      return null;
    });
  };

  const isPrivate = privateProfile && privacyChecked;  const isNonFriendOnPrivate = isPrivate && !isOwnProfile && isMutualFriend === false;
  // Every field follows its own v2 audience: a private profile page no longer
  // hides a wall opened to everyone. Only the wall audience itself hides it.
  const wallHiddenFromViewer = !isOwnProfile && isMutualFriend === false && privateHideWall;
  const allowWallPostsFromOthers =
    isOwnProfile ||
    wallPostsPolicy === "everyone" ||
    (wallPostsPolicy === "friends" && isMutualFriend === true);

  // Per-section visibility for a non-owner, non-friend viewer: the owner's
  // private_hide_* toggles apply on private AND public profiles alike
  // (mirroring the server, which strips the fields in both cases). The owner
  // and mutual friends always see everything; while the friendship check is
  // still pending (null) sections stay visible and self-correct when it
  // lands — stripped content renders as a placeholder, never as a leak.
  const canViewSection = (hidden: boolean) => {
    if (isOwnProfile || isMutualFriend !== false) return true;
    return !hidden;
  };

  // A profile opened from the chat keeps the same avatar pixels in flight from
  // the chat header to the profile header. Wait until privacy is resolved, the
  // real avatar is mounted and the source image is decoded, so the flight has
  // two measured endpoints and never starts blank or reveals a hidden avatar.
  useLayoutEffect(() => {
    if (
      !profileAvatarOrigin ||
      prefersReducedMotion ||
      !profile?.id ||
      !avatarSrc ||
      isAnimatedAvatarUrl(profileAvatarOrigin.src) ||
      isAnimatedAvatarUrl(avatarSrc) ||
      !privacyChecked ||
      entryMorphStartedForRef.current === location.key
    ) return;

    const to = toViewportRect(avatarOriginRef.current?.getBoundingClientRect());
    if (!to) return;

    let cancelled = false;
    const image = new Image();
    image.src = profileAvatarOrigin.src;
    const decoded = typeof image.decode === "function"
      ? image.decode().catch(() => undefined)
      : Promise.resolve();
    void decoded.then(() => {
      if (cancelled) return;
      entryMorphStartedForRef.current = location.key;
      setProfileEntryMorph({
        src: profileAvatarOrigin.src,
        from: profileAvatarOrigin.from,
        to,
      });
    });

    return () => { cancelled = true; };
  }, [
    profileAvatarOrigin,
    prefersReducedMotion,
    profile?.id,
    avatarSrc,
    privacyChecked,
    isNonFriendOnPrivate,
    location.key,
  ]);

  const finishProfileEntryMorph = useCallback(() => {
    setProfileEntryMorph(null);
  }, []);

  const canViewThreads = canViewSection(privateHideThreads);
  const threadsVisible = showThreadsTab && canViewThreads;
  const giftsVisible = canViewSection(privateHideGifts);

  // The wall tab is available to every viewer while the wall is enabled: for
  // non-friends on a private profile it renders the "wall is hidden" notice
  // instead of content.
  const wallTabVisible = showProfileWall && (isNonFriendOnPrivate || canViewSection(privateHideWall));

  const wallContentVisible = wallTabVisible && !wallHiddenFromViewer;

  // The floating "Написать на стене" button is shown when this viewer may
  // actually leave a post: logged in, allowed on this wall, and the wall is
  // visible (not hidden server-side, not disabled, not in edit mode).
  const canPostOnWall = !!currentUser && (currentUser.id === resolvedUserId || allowWallPostsFromOthers) && showProfileWall && !wallHiddenFromViewer && !editing.isEditing;

  // ── Forum layout ─────────────────────────────────────────────────────────
  // An alternate profile layout: the avatar, write/subscribe actions and the
  // social graph move into a side column, while the rest of the profile reflows
  // around it. There are no in-page controls — the viewer's «Вид профилей по
  // умолчанию» (Settings → Appearance: social or forum) is the only switch, and
  // the profile follows it live. The panel always opens on the left; the layout
  // closes while editing.
  const forumMode = forumLayout;
  const panelVisibleRef = useRef(false);

  useEffect(() => {
    panelVisibleRef.current = panelVisible;
  }, [panelVisible]);

  const resetForum = useCallback(() => {
    setPanelVisible(false);
    setForumLayout(false);
    setForumSide(null);
  }, []);

  const openForum = useCallback(() => {
    setForumSide(DEFAULT_FORUM_SIDE);
    setPanelVisible(true);
    setForumLayout(true);
  }, []);

  // Apply the default profile view — on profile open and live if the choice
  // changes from Settings. Guests and narrow viewports fall back to the social
  // layout: the forum layout is desktop-only and needs a signed-in viewer for
  // its actions to mean anything.
  const applyForumPreference = useCallback(() => {
    if (!currentUser || editing.isEditing) {
      resetForum();
      return;
    }
    if (getProfileViewMode() === "forum" && isDesktopViewport()) {
      openForum();
    } else {
      resetForum();
    }
  }, [currentUser, editing.isEditing, resetForum, openForum]);

  // Re-apply once per profile (the route param changes), as soon as the viewer
  // is known; a ref stops unrelated re-renders from reopening a manual close.
  const appliedViewForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentUser || editing.isEditing) {
      resetForum();
      return;
    }
    if (appliedViewForRef.current === userId) return;
    appliedViewForRef.current = userId ?? null;
    applyForumPreference();
  }, [userId, currentUser, editing.isEditing, applyForumPreference, resetForum]);

  useEffect(() => {
    const sync = () => applyForumPreference();
    window.addEventListener(PROFILE_VIEW_MODE_EVENT, sync);
    return () => window.removeEventListener(PROFILE_VIEW_MODE_EVENT, sync);
  }, [applyForumPreference]);

  const handleForumExitComplete = useCallback(() => {
    // Reopening during the exit cancels it; only collapse the layout when the
    // panel really stayed hidden.
    if (panelVisibleRef.current) return;
    setForumLayout(false);
    setForumSide(null);
  }, []);

  // The floating «Написать на стене» button is anchored to the content column.
  // In forum mode the column shifts to one side, so its distance from the
  // viewport edge is recomputed for the wider, two-column container.
  const fabRight = !forumMode
    ? "max(1rem, calc(50vw - 388px))"
    : forumSide === "left"
      ? "max(1rem, calc(50vw - 512px))"
      : "max(1rem, calc(50vw - 304px))";

  // Keep the active tab backed by ?tab= in the address bar so a reload, a
  // shared link or history navigation opens exactly the same section.
  useEffect(() => {
    const fromUrl = parseProfileTabParam(searchParams.get("tab")) ?? 'wall';
    setActiveTab((current) => (current === fromUrl ? current : fromUrl));
  }, [resolvedUserId, searchParams]);

  useEffect(() => {
    const wanted = PROFILE_TAB_PARAM[activeTab];
    if (searchParams.get("tab") === wanted) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("tab", wanted);
        return next;
      },
      { replace: true },
    );
  }, [activeTab, searchParams, setSearchParams]);

  // Set the landing tab: the wall when visible, then posts, then comments.
  // Keep the current section when it is still visible across privacy updates.
  useEffect(() => {
    setActiveTab((current) => {
      if (current === 'wall' && wallTabVisible) return current;
      if (current === 'threads' && threadsVisible) return current;
      if (current === 'comments') return current;
      if (current === 'gifts' && giftsVisible) return current;
      if (wallTabVisible) return 'wall';
      if (threadsVisible) return 'threads';
      return 'comments';
    });
  }, [wallTabVisible, threadsVisible, giftsVisible]);

  useEffect(() => {
    if (userId) {
      const loadAll = async () => {
        const { begin, end } = useLoadingBarStore.getState();
        begin();
        try {
          // Only the profile row + privacy/friendship/customization are needed
          // for the first paint. The trophy list, avatar history, gift counts
          // and friends lists load lazily when their tab/action is first used.
          // No skeleton/spinner — the header loading bar is the only indicator
          // and the profile paints once it has loaded.
          await loadProfile();
        } catch (error) {
          console.error('Error loading profile data:', error);
        } finally {
          end();
        }
      };
      loadAll();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // On the «Посты» tab of your own profile the plus creates a feed post
  // (тема) directly; on every other profile tab it creates a записи на стене.
  const createOwnPostFromFab = isOwnProfile && activeTab === 'threads' && !editing.isEditing;

  const handleWallCreateClick = () => {
    if (createOwnPostFromFab) {
      navigate("/create", { state: { backgroundLocation: location } });
      return;
    }
    if (activeTab !== 'wall') {
      // Coming from another tab: jump to the wall and open the composer.
      setActiveTab('wall');
      setWallCreateOpen(true);
    } else {
      setWallCreateOpen((prev) => !prev);
    }
  };

  // Scroll action next to «Написать на стене»: switch to the wall tab if
  // needed and bring the wall (its sticky bar + post stream) into view —
  // skipping the now-huge achievements showcase above the tabs. The scroll
  // button itself is only shown while the tab bar is not pinned yet.
  const [wallScrollRequest, setWallScrollRequest] = useState(0);
  const [wallBarPinned, setWallBarPinned] = useState(false);
  const handleScrollToWall = () => {
    if (activeTab !== 'wall') {
      setWallCreateOpen(false);
      setActiveTab('wall');
    }
    setWallScrollRequest((n) => n + 1);
  };
  useLayoutEffect(() => {
    if (!wallScrollRequest) return;
    const body = document.querySelector<HTMLElement>('[data-profile-tab]');
    if (!body) return;
    const bar = document.querySelector<HTMLElement>('.profile-tabbar');
    const barHeight = bar ? bar.getBoundingClientRect().height : 0;
    const headerPad =
      parseFloat(document.documentElement.style.getPropertyValue('--app-header-pad')) || 0;
    const bodyDocTop = body.getBoundingClientRect().top + window.scrollY;
    // Land with the bar's flow top exactly at the sticky offset so it pins
    // under the app header and the wall content begins right beneath it.
    const target = Math.max(0, bodyDocTop - barHeight - headerPad);
    window.scrollTo({
      top: target,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, [wallScrollRequest, prefersReducedMotion]);

  // ── Derived profile-background values ────────────────────────────────────
  // The owner uploads one image (background_url storage key); every viewer
  // picks how it is displayed (Settings → Внешний вид → «Отображение фонов»).
  const profileBackgroundUrl = profile?.background_url ?? null;
  const bgUrl = profileBackgroundUrl ? storageUrl("post-images", profileBackgroundUrl) || profileBackgroundUrl : null;
  // Generative banner seed: the profile identity. When the owner has no
  // uploaded background, avatar + banner render the same pattern field.
  const bannerSeedKey = profile?.id ?? resolvedUserId ?? "anon";
  const showBannerStrip =
    editing.isEditing || bgVariant === "banner" || bgVariant === "card";
  // The "card" variant folds the header + stats into one card over the image.
  const cardVariantActive = bgVariant === 'card' && !!bgUrl && !editing.isEditing;
  // The banner variant renders the bio inside the header card, so the body
  // below the tabs must not repeat it.
  const hasBioContent = Boolean(profile?.bio || profile?.bio_json);
  const heroBio = showBannerStrip && !cardVariantActive && !editing.isEditing && hasBioContent;

  // Bio media blocks resolve their attachmentId against this pool (same pool
  // as post attachments, stripped server-side together with the bio).
  const bioAttachments = useMemo<MediaAttachment[]>(
    () =>
      ensureAttachmentIds(
        Array.isArray(profile?.bio_attachments)
          ? (profile!.bio_attachments as AttachmentMeta[])
          : [],
      ),
    [profile?.bio_attachments],
  );

  // Foreign-profile bio report entry point (field target = profile owner id).
  const bioReportMenu = profile && !isOwnProfile && currentUser ? (
    <ProfileFieldReportMenu field="bio" userId={profile.id} fieldLabel="описание профиля" />
  ) : null;

  // Forum layout styling — the main column becomes a stack of the same panels
  // as the side column; the owner's background is rendered as a blurred
  // full-page backdrop behind the whole profile (see below).
  const forumPanel = "surface-panel rounded-xl border border-border/60 shadow-sm";

  const statsSummaryAllowed = (() => {
    return isOwnProfile || (showProfileStats && canViewSection(privateHideStats));
  })();

  // A profile edit elsewhere (or the owner changing privacy from their own
  // device) reaches this open page through the server's "profile_updated"
  // broadcast → profile-cache:invalidate. Re-read the row so the header avatar
  // (real or the owner's public stand-in), nickname and appearance change now
  // instead of after a cache TTL. The event carries the changed user id.
  useEffect(() => {
    const onInvalidate = (event: Event) => {
      const changed = (event as CustomEvent<{ userId?: string }>).detail?.userId;
      if (changed && resolvedUserId && changed !== resolvedUserId) return;
      void loadProfile();
    };
    window.addEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    return () => window.removeEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
  }, [loadProfile, resolvedUserId]);

  // The profile paints as soon as its row is loaded (the header loading bar
  // covers the wait); the parallel reads (privacy, friendship, achievements,
  // avatar history) fill the already-painted page in place.
  // Cold (no warmed row, e.g. a deep link with no intent prefetch): a shaped
  // header skeleton holds the layout — same geometry the real header takes —
  // so the row fades in without reflow instead of popping over bare
  // background.

  // Picking a featured badge paints the new choice straight into page state;
  // the cache refresh that follows confirms the same value from the server.
  const handleFeaturedBadgeSaved = useCallback((ref: string) => {
    setCustomization((prev) => ({
      username_css: prev?.username_css ?? null,
      background_url: prev?.background_url ?? null,
      ...(prev ?? {}),
      featured_badge: ref,
    }));
  }, []);

  // Owner-picked featured badge shown next to the nickname (null until chosen).
  // Prefer the summary-resolved descriptor so it paints immediately with the
  // header; upgrade to the full trophy once the achievements/awards wall loads.
  const summaryFeaturedTrophy = useMemo(() => {
    const ref = customization?.featured_badge ?? null;
    if (!featuredBadgeSummary || !ref || featuredBadgeSummary.ref !== ref) return null;
    return featuredBadgeToTrophy(featuredBadgeSummary);
  }, [featuredBadgeSummary, customization?.featured_badge]);
  const featuredTrophy = useMemo(
    () =>
      pickFeaturedBadge(data.badges, customization?.featured_badge ?? null) ??
      summaryFeaturedTrophy,
    [data.badges, customization?.featured_badge, summaryFeaturedTrophy],
  );

  const headerElement = profile ? (
    <ProfileHeader
      profile={profile}
      isOwnProfile={isOwnProfile}
      isEditing={editing.isEditing}
      avatarVisible={Boolean(avatarUrl) || !avatarHidden}
      avatarUrl={avatarUrl}
      avatarUploading={editing.avatarUploading}
      avatarUploadPercent={editing.avatarUploadPercent}
      isAvatarDragging={editing.isAvatarDragging}
      avatarDragHandlers={editing.avatarDragHandlers}
      newDisplayName={editing.newDisplayName}
      onNewDisplayNameChange={editing.setNewDisplayName}
      flairDraft={editing.flair}
      pronounsDraft={editing.pronouns}
      customization={customization}
      nicknameEmojiId={nicknameEmojiId}
      featuredBadge={featuredTrophy}
      onFeaturedSaved={handleFeaturedBadgeSaved}
      showOnlineStatus={showOnlineStatus}
      isOnline={isOnline}
      lastSeen={lastSeen}
      currentUser={currentUser}
      onAvatarClick={openAvatarGallery}
      avatarRef={setAvatarOrigin}
      avatarMorphing={avatarFurnitureHidden}
      onAvatarUpload={editing.handleAvatarUpload}
      onNicknameEmojiSelect={editing.handleNicknameEmojiSelect}
      onNicknameEmojiRemove={editing.handleNicknameEmojiRemove}
      onUsernameClick={() => editing.setShowUsernameDialog(true)}
      onOpenMessages={() => navigate(`/messages?user=${resolvedUserId}`)}
      blockedByMe={blockedByMe}
      onToggleBlock={() => void handleToggleBlock()}
      showAura={statsSummaryAllowed}
      forumMode={forumMode}
      storyCount={storyCount}
      storyReadCount={storyReadCount}
      storyCloseFriends={storyCloseFriends}
      onOpenStories={openProfileStories}
    />
  ) : null;

  // Compact badge showcase under the profile header — visible without opening
  // the «Награды» tab. Hidden when achievements are private for this viewer or
  // when the profile has no earned badges yet.
  const showBadgeShowcase =
    privacyChecked &&
    canViewSection(privateHideAchievements) &&
    (featuredTrophy != null || (data.badgesLoaded && data.badges.length > 0));
  const badgeShowcaseElement = showBadgeShowcase ? (
    <ProfileBadgeShowcase
      userId={resolvedUserId}
      isOwnProfile={isOwnProfile}
      badges={data.badges}
      featuredBadge={customization?.featured_badge ?? null}
      featuredTrophy={featuredTrophy}
      panel={forumMode}
      onFeaturedSaved={handleFeaturedBadgeSaved}
    />
  ) : null;

  // Shared tab bar + active tab body. Defined once so the forum and social
  // layouts can place it differently. In the forum layout the bar is always its
  // own panel, while the body is only panel-wrapped for tabs whose content is a
  // plain list (subscribers) — the wall/threads/achievements/gifts tabs already
  // render their own cards, so wrapping them would double up.
  const profileTabsElement = (
    <ProfileTabs
      activeTab={activeTab}
      onTabChange={(tab) => { setActiveTab(tab); setWallCreateOpen(false); }}
      userId={resolvedUserId}
      profile={profile}
      panel={forumMode}
      currentUser={currentUser}
      currentUsername={currentUserUsername}
      currentUserColor={currentUserColor}
      wallTabVisible={wallTabVisible}
      showThreadsTab={showThreadsTab}
      canViewThreads={canViewThreads}
      giftsVisible={giftsVisible}
      giftCatalog={data.giftCatalog}
      recipientUsername={profile?.username ?? ""}
      onGiftSent={data.incrementGiftCount}
      showProfileWall={showProfileWall}
      allowWallPostsFromOthers={allowWallPostsFromOthers}
      wallHiddenFromViewer={wallHiddenFromViewer}
      privateProfile={privateProfile}
      wallRefreshKey={wallRefreshKey}
      wallCreateOpen={wallCreateOpen}
      onWallCreateOpenChange={setWallCreateOpen}
      onBarPinnedChange={setWallBarPinned}
    />
  );

  return (
    <motion.main
      initial={false}
      animate={{ maxWidth: panelVisible ? 1024 : 672 }}
      transition={springFor("soft", prefersReducedMotion)}
      className="relative mx-auto p-4 isolate overflow-x-clip"
    >
        {/* Owner edit/save control — pinned to the top-right corner over the
            profile cover/background instead of sitting next to the nickname. */}
        {profile && !profile.content_hidden && isOwnProfile && !forumMode && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={editing.isEditing ? editing.handleSaveAndExit : editing.startEditing}
            title={editing.isEditing ? t("common.save") : t("common.edit")}
            aria-label={editing.isEditing ? t("common.save") : t("common.edit")}
            className="absolute right-4 top-4 z-30 h-9 w-9 shrink-0 border-0 bg-transparent text-white/75 shadow-none backdrop-blur-none transition-[color,transform] hover:scale-110 hover:bg-transparent hover:text-white [&>svg]:drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]"
          >
            {editing.isEditing ? (
              <span className="text-lg leading-none text-green-500">✓</span>
            ) : (
              <Edit2 className="h-4 w-4" />
            )}
          </Button>
        )}
        {/* Full-page profile background. In forum mode the owner's background
            is a soft, blurred backdrop behind the whole layout; otherwise the
            viewer picks the sharp page/page_dim treatment. */}
        {bgUrl && (forumMode ? (
          <>
            <div
              className="profile-forum-bg-blur fixed inset-0 -z-10 scale-105 bg-cover bg-center"
              style={{ backgroundImage: `url("${bgUrl}")` }}
              aria-hidden="true"
            />
            <div className="fixed inset-0 -z-10 bg-background/75" aria-hidden="true" />
          </>
        ) : (bgVariant === 'page' || bgVariant === 'page_dim') ? (
          <>
            <div
              className="fixed inset-0 -z-10 bg-cover bg-center"
              style={{ backgroundImage: `url("${bgUrl}")` }}
              aria-hidden="true"
            />
            {bgVariant === 'page_dim' && (
              <div className="fixed inset-0 -z-10 bg-black/40" aria-hidden="true" />
            )}
          </>
        ) : null)}
        {!profile && !notFound && (
          <ContentEnter data-testid="profile-skeleton">
            <ProfileSkeleton />
          </ContentEnter>
        )}
        {!profile && notFound && (
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={springFor("standard", prefersReducedMotion)}
            className="mt-16 flex flex-col items-center gap-3 text-center"
          >
            <h1 className="text-xl font-bold">{t("profile.notFoundTitle")}</h1>
            <p className="max-w-sm text-sm text-muted-foreground">{t("profile.notFoundHint")}</p>
            <Button variant="secondary" className="mt-2" onClick={() => navigate("/")}>
              {t("common.goHome")}
            </Button>
          </motion.div>
        )}
        {profile && (
          <ContentEnter>
          {profile.content_hidden ? (
            <HiddenProfileView profile={profile} />
          ) : (
          <>
          {/* Two-column forum layout: when a side is active, the relocated
              profile panel is rendered as a first-class column and the rest of
              the profile reflows beside it. The AnimatePresence stays mounted
              so the panel can animate both in and out. */}
          <div className="flex items-start">
            <AnimatePresence initial={false} onExitComplete={handleForumExitComplete}>
              {panelVisible && (
                <motion.aside
                  key="forum-panel"
                  initial={{ opacity: 0, width: 0 }}
                  animate={{ opacity: 1, width: 260 }}
                  exit={{ opacity: 0, width: 0 }}
                  transition={{
                    // Expand and collapse run on the same physics — a spring
                    // that carries its velocity, so reopening mid-collapse
                    // continues from the current width instead of restarting.
                    // Collapse is the stiffer of the two: the panel is leaving,
                    // there is nothing to wait for.
                    ...springFor(panelVisible ? "soft" : "snappy", prefersReducedMotion),
                    opacity: { duration: prefersReducedMotion ? 0 : 0.18 },
                  }}
                  className={`hidden shrink-0 self-stretch overflow-clip lg:block ${
                    forumSide === "left" ? "order-1" : "order-2"
                  }`}
                >
                  {/* The gutter is part of the animated footprint (panel 240px +
                      20px gap) so it collapses in the same motion instead of
                      popping away when the panel unmounts. The inner box keeps
                      its full width while the column animates, so the panel
                      never squishes — the aside just clips it. */}
                  <div className={`h-full w-[260px] ${forumSide === "left" ? "pr-5" : "pl-5"}`}>
                    <div className="sticky top-[calc(var(--app-header-pad,0px)+1rem)]">
                      <ForumProfilePanel
                        profile={profile}
                        isOwnProfile={isOwnProfile}
                        avatarVisible={Boolean(avatarUrl) || !avatarHidden}
                        avatarUrl={avatarUrl}
                        currentUser={currentUser}
                        canViewSubscriptions={canViewSection(privateHideFriends)}
                        isOnline={isOnline}
                        lastSeen={lastSeen}
                        presenceVisible={showOnlineStatus !== false && !profile.presence_hidden}
                        customization={customization}
                        onAvatarClick={openAvatarGallery}
                        avatarRef={setAvatarOrigin}
                        onOpenMessages={() => navigate(`/messages?user=${resolvedUserId}`)}
                        onEditClick={editing.isEditing ? editing.handleSaveAndExit : editing.startEditing}
                        blockedByMe={blockedByMe}
                        onToggleBlock={() => void handleToggleBlock()}
                      />
                    </div>
                  </div>
                </motion.aside>
              )}
            </AnimatePresence>
            <div className={`relative min-w-0 flex-1 ${forumSide === "left" ? "order-2" : "order-1"}`}>
          {/* Profile content — painted as soon as the profile row is loaded.
              The privacy/friendship flags arrive in parallel and the derived
              guards (wallHiddenFromViewer, canViewSection) self-correct when
              they land, so a public profile never waits on them. Private
              content is already stripped server-side, so nothing sensitive
              flashes for a non-friend on a private profile. */}
          {/* Crossfade between the forum and social variants of the content, so
              the panel styling does not blink out the instant the mode flips.
              `wait` keeps one variant mounted at a time (no double wall). */}
          <AnimatePresence mode="wait">
          <motion.div
            key={forumMode ? "forum" : "social"}
            initial={didPaintRef.current ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: prefersReducedMotion ? 0 : 0.14, ease: EASE_OUT_EXPO } }}
            transition={{
              // Entering the social layout (forum → profile) is the tail of the
              // collapse — keep it quick; expanding back into the forum stays
              // soft. Opacity only, so a short expo curve, never a spatial ease.
              duration: prefersReducedMotion ? 0 : forumMode ? 0.2 : 0.12,
              ease: EASE_OUT_EXPO,
            }}
            className={forumMode ? "space-y-3" : "space-y-4"}
          >
          {forumMode ? (
            <>
              {/* Identity panel — identity, stats and bio together. */}
              <section className={`${forumPanel} p-4`}>
                <div className="space-y-3">
                  {headerElement}
                  {SHOW_PROFILE_STATS_ROW && (
                    <ProfileStats profile={profile} show={statsSummaryAllowed} onOpenWall={() => setActiveTab('wall')} />
                  )}
                  {hasBioContent && (
                    <div className="flex items-start gap-1 border-t border-border/50 pt-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <MediaAttachmentsProvider
                          value={{ attachments: bioAttachments, inlineMedia: true, galleryKey: `bio-${profile.id}` }}
                        >
                          <ProcessedContent content={profile.bio || ""} contentJson={(profile as { bio_json?: unknown }).bio_json} defaultTextAlign="center" currentUserId={currentUser?.id || null} isAdmin={isModerator} currentUsername={currentUserUsername} currentUserColor={currentUserColor} postAuthorId={profile.id} postAuthorPublicId={profile.public_id} authorUsername={profile.username} />
                        </MediaAttachmentsProvider>
                      </div>
                      {bioReportMenu}
                    </div>
                  )}
                </div>
              </section>

              {badgeShowcaseElement}

              {/* Spotify Now Playing — renders its own card only while playing. */}
              {!isNonFriendOnPrivate && (
                <SpotifyNowPlaying userId={resolvedUserId} />
              )}

              {/* «Закреплённые темы» — up to 3 curated threads, between the
                  identity panel and the tabs (issue #518). */}
              <ProfilePinnedThreads
                userId={resolvedUserId}
                isOwner={isOwnProfile}
                currentUserId={currentUser?.id ?? null}
              />

              {/* Tabs — the bar is always its own panel; the body gets a panel
                  for every tab except the wall, where each post is a panel. */}
              {profileTabsElement}
            </>
          ) : (
          <>
          {cardVariantActive ? (
            <div className="relative -mx-4 -mt-4 -mb-2 overflow-hidden sm:mx-0">
              <div className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url("${bgUrl}")` }} />
              <div className="absolute inset-0 bg-black/25" />
              <div className="relative z-10 space-y-4 p-4 sm:p-5">
                {headerElement}
                {SHOW_PROFILE_STATS_ROW && (
                  <ProfileStats profile={profile} show={statsSummaryAllowed} onOpenWall={() => setActiveTab('wall')} />
                )}
              </div>
            </div>
          ) : showBannerStrip ? (
            // One card: cover, identity and bio read as a single profile header
            // (X-style) instead of a floating banner with the name on the page.
            <div className="relative -mx-4 -mt-4 overflow-hidden sm:mx-0">
              <div className={`relative h-24 sm:h-32 w-full ${bgUrl ? "bg-cover bg-center" : ""}`} style={bgUrl ? { backgroundImage: `url("${bgUrl}")` } : undefined}>
                {!bgUrl && (
                  <SeededPattern
                    seedKey={bannerSeedKey}
                    className="absolute inset-0 h-full w-full"
                  />
                )}
                {/* The same scrims as the profile view: the banner must read
                    identically while editing (and keep the identity legible). */}
                {bgUrl && <div className="absolute inset-x-0 top-0 h-24 sm:h-32 bg-gradient-to-b from-black/45 via-black/20 to-transparent" aria-hidden="true" />}
                <div
                  className="pointer-events-none absolute inset-x-0 top-0 h-24 sm:h-32"
                  style={{ backgroundImage: 'linear-gradient(to top, rgba(0,0,0,0.65) 0%, rgba(0,0,0,0.35) 24%, transparent 58%)' }}
                  aria-hidden="true"
                />
                {isOwnProfile && editing.isEditing && (
                  <>
                    {/* The band itself is the control: tap anywhere on the
                        background to replace it (the generated default is shown
                        when there is no upload yet). */}
                    <label
                      className="group absolute inset-0 z-10 cursor-pointer"
                      title={bgUrl ? t("profile.replaceBg") : t("profile.addBg")}
                    >
                      <span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/0 transition-colors duration-150 group-hover:bg-black/25">
                        <ImagePlus className="h-6 w-6 text-white opacity-0 drop-shadow transition-opacity duration-150 group-hover:opacity-90" />
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={editing.handleBackgroundUpload}
                        className="hidden"
                      />
                    </label>

                    {/* Bare trash: icon only, no plate — hover tints the glyph. */}
                    {bgUrl && (
                      <button
                        type="button"
                        onClick={editing.handleBackgroundRemove}
                        className="absolute top-3 left-3 z-20 grid h-8 w-8 place-items-center text-white/70 drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)] transition-colors hover:text-destructive"
                        title={t("profile.removeBg")}
                        aria-label={t("profile.removeBg")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </>
                )}
                {editing.backgroundUploading && (
                  <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/40">
                    <PentagramLoader size="sm" />
                  </div>
                )}
              </div>
              {/* Above the band's background picker (z-10) so the avatar,
                  name and the actions stay clickable in the overlap zone. The
                  avatar alone overlaps the cover (its own negative margin); the
                  identity and the bio sit on the card surface, so text keeps the
                  theme's contrast in both light and dark. */}
              <div className="relative z-20 px-4 pb-3 pt-0 sm:px-0">
                {headerElement}
                {heroBio && (
                  <div className="mt-3 flex items-start gap-1 text-[15px] leading-relaxed">
                    <div className="min-w-0 flex-1">
                      <MediaAttachmentsProvider
                        value={{ attachments: bioAttachments, inlineMedia: true, galleryKey: `bio-${profile.id}` }}
                      >
                        <ProcessedContent content={profile.bio as string} contentJson={(profile as { bio_json?: unknown }).bio_json} defaultTextAlign="center" currentUserId={currentUser?.id || null} isAdmin={isModerator} currentUsername={currentUserUsername} currentUserColor={currentUserColor} postAuthorId={profile.id} postAuthorPublicId={profile.public_id} authorUsername={profile.username} />
                      </MediaAttachmentsProvider>
                    </div>
                    {bioReportMenu}
                  </div>
                )}
              </div>
            </div>
          ) : (
            headerElement
          )}

          <AnimatePresence mode="wait">
          {editing.isEditing ? (
            <motion.div
              key="edit"
              initial={didPaintRef.current && !prefersReducedMotion ? { opacity: 0, scale: 0.94 } : false}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={morphTransition(prefersReducedMotion)}
              style={morphOrigin({ y: 0 })}
            >
              <ProfileEditPanel
                isOwnProfile={isOwnProfile}
                onOpenStudio={() => navigate("/settings/prof-studio")}
                profile={profile}
                pronouns={editing.pronouns}
                onPronounsChange={editing.setPronouns}
                flair={editing.flair}
                onFlairChange={editing.setFlair}
                bioAttachments={editing.bioAttachments}
                onBioAttachmentsChange={editing.setBioAttachments}
                bio={editing.bio}
                bioJson={editing.bioJson}
                bioEditorResetKey={editing.bioEditorResetKey}
                cropImage={editing.cropImage}
                onBioChange={editing.onBioChange}
                onCropCancel={() => editing.setCropImage(null)}
                onCropComplete={editing.handleCropConfirm}
                onSaveAndExit={editing.handleSaveAndExit}
              />
            </motion.div>
          ) : (
            <motion.div
              key="view"
              initial={didPaintRef.current && !prefersReducedMotion ? { opacity: 0, scale: 0.94 } : false}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={morphTransition(prefersReducedMotion)}
              style={morphOrigin({ y: 0 })}
              className="space-y-4"
            >
              {/** stats visibility logic — moved to the ProfileStats component; the
                  "card" background variant renders it inside the card. */}
              {SHOW_PROFILE_STATS_ROW && statsSummaryAllowed && (
                <ProfileStats profile={profile} show onOpenWall={() => setActiveTab('wall')} />
              )}

              {hasBioContent && !heroBio && (
                <div className="flex items-start gap-1 text-sm">
                  <div className="min-w-0 flex-1">
                    <MediaAttachmentsProvider
                      value={{ attachments: bioAttachments, inlineMedia: true, galleryKey: `bio-${profile.id}` }}
                    >
                      <ProcessedContent content={profile.bio} contentJson={(profile as { bio_json?: unknown }).bio_json} defaultTextAlign="center" currentUserId={currentUser?.id || null} isAdmin={isModerator} currentUsername={currentUserUsername} currentUserColor={currentUserColor} postAuthorId={profile.id} postAuthorPublicId={profile.public_id} authorUsername={profile.username} />
                    </MediaAttachmentsProvider>
                  </div>
                  {bioReportMenu}
                </div>
              )}

              {badgeShowcaseElement}

              {/* Spotify Now Playing */}
              {!isNonFriendOnPrivate && (
                <SpotifyNowPlaying userId={resolvedUserId} />
              )}

              {/* «Закреплённые темы» — up to 3 curated threads, between the
                  identity panel and the tabs (issue #518). Hidden while
                  editing, together with the tabs it precedes. A profile with
                  no pins renders no wrapper at all. */}
              <ProfilePinnedThreads
                userId={resolvedUserId}
                isOwner={isOwnProfile}
                currentUserId={currentUser?.id ?? null}
              />

              {/* Profile Tabs — visibility follows the owner's privacy settings.
                  For non-friends on a private profile the wall tab always stays
                  (it explains that the wall is hidden) while the rest follow the
                  per-section hide toggles. */}
              {profileTabsElement}
            </motion.div>
          )}
          </AnimatePresence>
          </>
          )}
          </motion.div>
          </AnimatePresence>
            </div>
          </div>
          </>
          )}
          </ContentEnter>
        )}

        {/* Avatar Gallery */}
        {data.showAvatarGallery && (
          <AvatarGalleryDialog
            avatars={data.avatarHistory}
            initialIndex={data.avatarGalleryIndex}
            canDelete={isOwnProfile}
            reportUserId={!isOwnProfile && currentUser && profile ? profile.id : undefined}
            morph={galleryMorph}
            onClose={closeAvatarGallery}
            onDelete={data.deleteAvatar}
          />
        )}

        {/* The flying avatar — mounted only while a morph runs, above everything. */}
        {avatarMorph && (
          <AvatarMorph
            src={avatarMorph.src}
            direction={avatarMorph.direction}
            from={avatarMorph.from}
            to={avatarMorph.to}
            onLanded={landAvatarMorph}
            onDone={finishAvatarMorph}
          />
        )}

        {/* The avatar that led here flies into the profile header. Ordinary
            profile links and direct visits never mount this element. */}
        {profileEntryMorph && (
          <AvatarMorph
            src={profileEntryMorph.src}
            direction="open"
            from={profileEntryMorph.from}
            to={profileEntryMorph.to}
            onLanded={() => {}}
            onDone={finishProfileEntryMorph}
          />
        )}

        {/* Username Change Dialog */}
        <UsernameDialog
          open={editing.showUsernameDialog}
          newUsername={editing.newUsername}
          profileUsername={profile?.username}
          onOpenChange={editing.setShowUsernameDialog}
          onNewUsernameChange={editing.setNewUsername}
          onCancel={editing.closeUsernameDialog}
          onSave={editing.handleUsernameChange}
        />

        {/* Floating profile actions: a small scroll-to-wall button sits to the
            left of the «Написать на стене» FAB only while the tab bar has not
            pinned under the header yet. Anchored to the right edge of the
            content column (which shifts when the forum panel is open); on
            narrow screens the row falls back to a normal corner FAB. */}
        {(createOwnPostFromFab || canPostOnWall || (wallContentVisible && !editing.isEditing && !wallBarPinned)) && (
          <div
            className="create-fab profile-wall-fab fixed z-40 flex items-center gap-2"
            style={{ right: fabRight }}
          >
            {wallContentVisible && !editing.isEditing && !wallBarPinned && (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                onClick={handleScrollToWall}
                title={t("profile.scrollToWall")}
                aria-label={t("profile.scrollToWall")}
                className="h-10 w-10 shrink-0 rounded-2xl border border-border/70 bg-card/90 text-foreground shadow-lg backdrop-blur-sm transition-transform hover:scale-105 active:scale-95"
              >
                <ArrowDown className="h-4 w-4" />
              </Button>
            )}
            {(createOwnPostFromFab || canPostOnWall) && (
              <CreateFab
                floating={false}
                onClick={handleWallCreateClick}
                label={
                  createOwnPostFromFab
                    ? "Создать пост"
                    : wallCreateOpen
                      ? "Скрыть форму"
                      : "Написать на стене"
                }
                active={createOwnPostFromFab ? false : wallCreateOpen}
              />
            )}
          </div>
        )}
      </motion.main>
  );
};

export default Profile;
