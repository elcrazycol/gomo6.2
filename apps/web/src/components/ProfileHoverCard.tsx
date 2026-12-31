import { useState, cloneElement, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/integrations/api/compat";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { UserAvatar } from "@/components/UserAvatar";
import { getProfileCustomization, parseCssToStyle } from "@/utils/profileCustomization";
import { profileCacheInvalidateUserId } from "@/utils/profileCacheEvents";
import { UserInlineBadges, UserLevelBadge } from "./UserInlineBadges";
import { processProfileBio } from "@/utils/profileBio";
import { storageUrl } from "@/utils/storage";
import { useUserRealtimeStatus } from "@/hooks/useRealtimeStatus";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { profileUrl } from "@/utils/entityUrl";
import { PresenceIndicator } from "@/components/profile/PresenceDot";
import {
  NICKNAME_CLICK_BEHAVIOR_EVENT,
  getNicknameClickBehavior,
  type NicknameClickBehavior,
} from "@/lib/nicknameClickBehavior";

interface ProfileHoverCardProps {
  userId: string;
  children: React.ReactNode;
  disabled?: boolean;
  showDrops?: boolean;
  /** Inline trigger (e.g. @mention inside post text) — keeps the wrapper inline. */
  inline?: boolean;
  /** Desktop hover only: never intercept clicks/taps to open the mini profile. */
  hoverOnly?: boolean;
}

// Fetch profile data with caching
const fetchProfileData = async (userId: string) => {
  const [profileResult, customization, placeholdersResult] = await Promise.all([
    api.from("profiles").select("*").eq("id", userId).single(),
    getProfileCustomization(userId),
    api.from("user_placeholders").select("*").eq("user_id", userId).maybeSingle(),	  ]);

  const profile = profileResult.data as Record<string, unknown> | null;
  const placeholders = placeholdersResult.data as Record<string, unknown> | null;

  if (!profile) return null;

  return {
    profile,
    avatarUrl: storageUrl("post-images", profile.avatar_url as string | null),
    customization,
    placeholders,
  };
};

export const ProfileHoverCard = ({ userId, children, disabled = false, showDrops = false, inline = false, hoverOnly = false }: ProfileHoverCardProps) => {
  const [showCard, setShowCard] = useState(false);
  // Mouse devices open the card on hover. Touch devices open it on the first
  // tap of the linked username instead of navigating straight to the profile.
  const [canHover, setCanHover] = useState(true);
  const cardRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLElement>(null);
  const [clickBehavior, setClickBehavior] = useState<NicknameClickBehavior>(getNicknameClickBehavior);
  const openTimeoutRef = useRef<ReturnType<typeof setTimeout>>();
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout>>();
  // Portal position (fixed to viewport) — the card renders into document.body so
  // it floats above all content instead of being clipped by an ancestor
  // with overflow:hidden.
  const [cardPos, setCardPos] = useState<{ top: number; left: number; visible: boolean } | null>(null);
  const cardSizeRef = useRef<{ width: number; height: number } | null>(null);

  // Use React Query for caching - only fetch when card is shown
  // Profiles change rarely (avatar/name/bio); is_online comes via realtime
  // (useRealtimeStatus) so a 5-minute staleTime is safe and kills the repeated
  // hover refetches that used to fire 4 requests per card every 30s.
  // Profile edits still invalidate instantly via 'profile-cache:invalidate'.
  const { data } = useQuery({
    queryKey: ['profile-hover', userId],
    queryFn: () => fetchProfileData(userId),
    enabled: showCard && !!userId,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  // When the viewed user edits their profile (avatar/name/bio...), the rest of
  // the app broadcasts 'profile-cache:invalidate'. Drop our react-query cache
  // so the next hover shows fresh data instantly instead of up to 30s stale.
  const queryClient = useQueryClient();
  useEffect(() => {
    const handler = (event: Event) => {
      const changedUserId = profileCacheInvalidateUserId(event);
      // Scoped event: only this user's card data is stale. Unscoped: drop all.
      queryClient.invalidateQueries(
        changedUserId
          ? { queryKey: ["profile-hover", changedUserId] }
          : { queryKey: ["profile-hover"] },
      );
      // Drops balance is shown on the card and changes through the same
      // profile invalidations (transfer, gift, pass/daily rewards).
      queryClient.invalidateQueries(
        changedUserId
          ? { queryKey: ["user-drops", changedUserId] }
          : { queryKey: ["user-drops"] },
      );
    };
    window.addEventListener("profile-cache:invalidate", handler);
    return () => window.removeEventListener("profile-cache:invalidate", handler);
  }, [queryClient]);

  // Fetch drops only when card is shown and showDrops is enabled
  const { data: dropsData } = useQuery({
    queryKey: ['user-drops', userId],
    queryFn: async () => {
      const session = await api.auth.getSession();
      const token = session.data.session?.access_token;
      if (!token) return null;
      const res = await fetch(`/api/v1/user/drops?user_id=${userId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (json.success) return json.data as { drops: number };
      return null;
    },
    enabled: showCard && showDrops && !!userId,
    staleTime: 30 * 1000,
  });

  // Use shared hook for real-time status updates
  const realtimeStatus = useUserRealtimeStatus(userId);

  // Position the card below the trigger, flipping above/left when it would
  // overflow the viewport. The first pass renders the card hidden to measure it.
  const positionCard = useCallback(() => {
    if (!wrapperRef.current) return;
    const rect = wrapperRef.current.getBoundingClientRect();
    const belowTop = rect.bottom + 4;
    const aboveTop = rect.top - 8;
    let top = belowTop;
    let left = rect.left;
    const size = cardSizeRef.current;
    if (size) {
      if (belowTop + size.height > window.innerHeight - 8 && aboveTop - size.height > 8) {
        top = aboveTop - size.height;
      }
      if (left + size.width > window.innerWidth - 8) {
        left = Math.max(8, window.innerWidth - size.width - 8);
      }
    }
    setCardPos((prev) =>
      prev && prev.top === top && prev.left === left && !prev.visible
        ? prev
        : { top, left, visible: prev ? prev.visible : false },
    );
  }, []);

  useEffect(() => {
    if (!showCard || !data) return;
    cardSizeRef.current = null;
    positionCard();
    const reposition = () => positionCard();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [showCard, data, positionCard]);

  // Measure the hidden card, then make it visible at the corrected position.
  useLayoutEffect(() => {
    if (!cardPos || cardPos.visible || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    cardSizeRef.current = { width: rect.width, height: rect.height };
    positionCard();
    setCardPos((prev) => (prev ? { ...prev, visible: true } : prev));
  }, [cardPos, positionCard]);

  // Reset position when the card closes so the next open re-measures.
  useEffect(() => {
    if (!showCard) setCardPos(null);
  }, [showCard]);

  // Cleanup timeouts on unmount
  useEffect(() => {
    return () => {
      clearTimeout(openTimeoutRef.current);
      clearTimeout(closeTimeoutRef.current);
    };
  }, []);

  // Settings → Внешний вид → «Клик по никнейму» is broadcast live.
  useEffect(() => {
    const sync = () => setClickBehavior(getNicknameClickBehavior());
    window.addEventListener(NICKNAME_CLICK_BEHAVIOR_EVENT, sync);
    return () => window.removeEventListener(NICKNAME_CLICK_BEHAVIOR_EVENT, sync);
  }, []);

  // Only show the hover card on devices with a fine pointer (mouse).
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    const update = (e?: MediaQueryListEvent) => setCanHover(e ? e.matches : mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const handleTriggerMouseEnter = useCallback((event?: React.PointerEvent) => {
    // Open on real mouse hovers only. A tap on a touch screen synthesizes a
    // mouseenter right before the click (that was the flicker of the hover
    // panel on phones) — synthetic/touch pointers are filtered out by
    // pointerType, and devices that report no hover capability at all are
    // filtered out by the media query.
    if (event && event.pointerType && event.pointerType !== "mouse") return;
    if (!canHover) return;
    clearTimeout(closeTimeoutRef.current);
    openTimeoutRef.current = setTimeout(() => setShowCard(true), 200);
  }, [canHover]);

  const handleTriggerMouseLeave = useCallback((event?: React.PointerEvent) => {
    if (event && event.pointerType && event.pointerType !== "mouse") return;
    if (!canHover) return;
    clearTimeout(openTimeoutRef.current);
    closeTimeoutRef.current = setTimeout(() => setShowCard(false), 100);
  }, [canHover]);

  const handleCardMouseEnter = useCallback(() => {
    clearTimeout(closeTimeoutRef.current);
  }, []);

  const handleCardMouseLeave = useCallback(() => {
    if (!canHover) return;
    clearTimeout(openTimeoutRef.current);
    closeTimeoutRef.current = setTimeout(() => setShowCard(false), 100);
  }, [canHover]);

  // "profile" preference: the nickname link follows normally. "mini": the
  // first tap opens the mini profile; tapping the same nickname again while
  // it is already open (double-tap on touch) follows the link to the profile.
  const handleTriggerClick = useCallback((event: React.MouseEvent) => {
    if (hoverOnly || disabled || clickBehavior === "profile") return false;
    clearTimeout(openTimeoutRef.current);
    clearTimeout(closeTimeoutRef.current);
    if (showCard) {
      setShowCard(false);
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    setShowCard(true);
    return true;
  }, [disabled, clickBehavior, showCard, hoverOnly]);

  // Tap/click anywhere outside the trigger or the portaled card closes it
  // (especially important on touch where there is no mouseleave).
  useEffect(() => {
    if (!showCard) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target)) return;
      if (cardRef.current?.contains(target)) return;
      setShowCard(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [showCard]);

  const child = children as React.ReactElement<{
    onPointerEnter?: React.PointerEventHandler;
    onPointerLeave?: React.PointerEventHandler;
    onClick?: React.MouseEventHandler;
  }>;
  const childProps = child.props;
  const childrenWithHover = cloneElement(child, disabled ? {} : {
    onPointerEnter: (event: React.PointerEvent) => {
      childProps.onPointerEnter?.(event);
      handleTriggerMouseEnter(event);
    },
    onPointerLeave: (event: React.PointerEvent) => {
      childProps.onPointerLeave?.(event);
      handleTriggerMouseLeave(event);
    },
    onClick: (event: React.MouseEvent) => {
      if (handleTriggerClick(event)) return;
      childProps.onClick?.(event);
    },
  });
  const openProfile = useCallback(() => {
    const profileRecord = data?.profile as Record<string, unknown> | undefined;
    const publicId =
      typeof profileRecord?.public_id === "number" ? profileRecord.public_id : null;
    const href = profileUrl({ id: userId, public_id: publicId });
    if (!href) return;
    setShowCard(false);
    // The app-level listener (AppLayout) turns this into SPA navigation; the
    // card lives in a portal and may be used outside a Router in tests.
    window.dispatchEvent(new CustomEvent("navigate-to", { detail: href }));
  }, [data, userId]);

  const handleCardClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    // Keep nested interactive controls (e.g. the drops/wallet button) working.
    if (target?.closest("a,button,input,select,textarea")) return;
    event.stopPropagation();
    openProfile();
  };

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("a,button,input,select,textarea")) return;
    event.preventDefault();
    openProfile();
  };

  const wrapperClass = inline ? "relative inline" : "relative block";

  if (disabled || !showCard || !data) {
    return (
      <span ref={wrapperRef} className={wrapperClass}>
        {childrenWithHover}
      </span>
    );
  }	const { profile, avatarUrl, customization, placeholders } = data;
  const p = profile as Record<string, unknown>;

  // Profile background (avatar + background) — shown as a small banner strip.
  const profileBackgroundUrl = (p.background_url as string | null) || null;
  const bgUrl = profileBackgroundUrl ? storageUrl("post-images", profileBackgroundUrl) || profileBackgroundUrl : null;

  const usernameStyle = customization?.username_css
    ? parseCssToStyle(customization.username_css)
    : {};

	const usernameClassName = "font-semibold truncate text-foreground";

  return (
    <span ref={wrapperRef} className={wrapperClass}>
      {childrenWithHover}

      {/* Hover Card — portaled to document.body, fixed to viewport, above all content */}
      {cardPos &&
        createPortal(
          <div
            ref={cardRef}
            data-testid="profile-hover-card"
            role="link"
            tabIndex={0}
            aria-label="Открыть профиль"
            className={`fixed z-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${cardPos.visible ? "" : "invisible"}`}
            style={{ top: cardPos.top, left: cardPos.left }}
            onMouseEnter={handleCardMouseEnter}
            onMouseLeave={handleCardMouseLeave}
            onClick={handleCardClick}
            onKeyDown={handleCardKeyDown}
          >
            <div className="bg-background/95 backdrop-blur-md border border-border rounded-lg shadow-lg min-w-[280px] max-w-[320px] overflow-hidden">
          {bgUrl && (
            <div className="h-20 w-full relative">
              <img src={bgUrl} alt="" className="w-full h-full object-cover" />
              <div className="absolute inset-0 bg-black/25" />
            </div>
          )}
          <div className="p-4">
          <div className="flex items-start gap-3">
            {/* Avatar with the same presence dot as the full profile (colour only, no tooltip) */}
            <span className="relative inline-flex shrink-0">
              <UserAvatar src={avatarUrl} userId={userId} alt="Avatar" className="w-12 h-12" />
              <PresenceIndicator
                isOnline={realtimeStatus?.is_online ?? Boolean(p.is_online)}
                lastSeen={
                  realtimeStatus?.last_seen ??
                  (p.last_seen as string | null | undefined) ??
                  (p.last_seen_at as string | null | undefined) ??
                  null
                }
                visible={!p.presence_hidden}
                className="absolute -bottom-0.5 -right-0.5"
              />
            </span>

            {/* User Info */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1 flex-wrap">
                <UserLevelBadge userId={userId} nicknameStyle={usernameStyle} />
                <span className={usernameClassName} style={usernameStyle}>
                  {(p.display_name as string)?.trim() || (p.username as string)}
                </span>
                <UserInlineBadges
                  userId={userId}
                  emojiId={p.nickname_emoji_id as string | undefined}
                  className="contents"
                />
              </div>
              <div className="text-sm text-muted-foreground">
                @{p.username as string}
              </div>
              {showDrops && dropsData && (
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('navigate-to', { detail: '/wallet' }));
                  }}
                  className="flex items-center gap-1 mt-1 text-sm text-blue-400 hover:text-blue-300 transition-colors cursor-pointer"
                >
                  <CurrencyIcon kind="drops" className="w-4 h-4" />
                  <span>{dropsData.drops} {formatDropsLabel(dropsData.drops)}</span>
                </button>
              )}
              {placeholders?.use_custom && placeholders?.custom_placeholder ? (
                <div className="text-xs text-muted-foreground/70 mt-1">
                  {processProfileBio(placeholders.custom_placeholder as string)}
                </div>
              ) : p.bio ? (
                <div className="text-xs text-muted-foreground/70 mt-1">
                  {processProfileBio(p.bio as string)}
                </div>
              ) : null}
            </div>
          </div>
          </div>
        </div>
          </div>,
          document.body,
        )}
    </span>
  );
};
