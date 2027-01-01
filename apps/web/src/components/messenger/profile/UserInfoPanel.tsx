import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Link } from "react-router-dom";
import { Ban, Bell, BellOff, ChevronLeft, FileText, Image as ImageIcon, KeyRound, MoreHorizontal, Play, Search, StickyNote, Unlock, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { storageUrl } from "@/utils/storage";
import { UserInlineBadges, UserLevelBadge } from "@/components/UserInlineBadges";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { useProfileSummary } from "@/hooks/useProfileSummary";
import { UserAvatar } from "@/components/UserAvatar";
import { GESTURE_OWNING_SELECTOR } from "@/utils/overlaySwipeGesture";
import { formatPresence, getGroupInitials, getInitials } from "../utils";
import type { GiftCatalogItem } from "@/components/GiftCard";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { messengerApi, type SharedAttachment } from "@/services/messengerApi";
import { apiClient } from "@/integrations/api/client";
import { SharedMediaTile } from "./SharedMediaTile";
import { GiftsTab } from "@/components/GiftsTab";
import { ProfileFlair, normalizeFlairText } from "@/components/profile/ProfileFlair";
import { parseCssToStyle } from "@/utils/profileCustomization";
import { featuredBadgeToTrophy } from "@/utils/trophies";
import { useMessengerStore } from "@/stores/messengerStore";
import type { Attachment, GroupMember } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
  conversationId: string;
  // 1:1 fields
  userId?: string;
  username?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  isOnline?: boolean | null;
  lastSeenAt?: string | null;
  /** The peer blocked the viewer: presence is hidden, the label is «давно». */
  presenceHidden?: boolean;
  isMuted?: boolean;
  /** The viewer already blocked this user (conversation row flag). */
  blockedByMe?: boolean;
  /** Jump to the message a shared attachment belongs to. */
  onJumpToMessage?: (messageId: string) => void;
  // Group fields
  isGroup?: boolean;
  groupName?: string | null;
  groupAvatarUrl?: string | null;
  memberCount?: number;
  /** Personal encrypted notes self-chat: show the notes card instead of a user profile. */
  isNotes?: boolean;
  /** Notes only: open the notes encryption panel from the three-dot menu. */
  onOpenSecurity?: () => void;
}

/** Shared-media grid page: fills the panel and loads older tiles on scroll. */
const SHARED_MEDIA_PAGE_SIZE = 24;
/** Shared-files list page. */
const SHARED_FILE_PAGE_SIZE = 20;

/** Page order inside the chat profile panel — also the slide direction axis. */
const PANEL_SECTIONS = ["media", "files", "gifts"] as const;
type PanelSection = (typeof PANEL_SECTIONS)[number];

/** Horizontal travel that commits the gesture to the axis (px). */
const SWIPE_START_PX = 8;
/** Share of the page width dragged back that closes it. */
const CLOSE_FRACTION = 0.28;
/** Rightward flick speed that closes it regardless of distance (px/ms). */
const CLOSE_VELOCITY = 0.45;

/** `user-info-panel` becomes a full page below this width (see messenger.css). */
const PAGE_MODE_QUERY = "(max-width: 980px)";

/** Resting width of the hero avatar; mirrors the CSS fallback in `.user-info-avatar`. */
const AVATAR_BASE_PX = 96;
/** Finger travel (px) that grows the circle into the full-width 1:1 square. */
const AVATAR_EXPAND_PULL_PX = 160;
/** Share of the pull that locks the avatar in its new state on release. */
const AVATAR_COMMIT = 0.5;

/** Release animation duration; matches the old CSS spring feel. */
const AVATAR_RELEASE_MS = 340;
const AVATAR_NAME_SCALE = 22 / 19;
const AVATAR_PRESENCE_SCALE = 13 / 12.5;
/** Left inset of the caption over the expanded photo. */
const AVATAR_CAPTION_LEFT = 16;
/** Bottom inset of the caption over the expanded photo. */
const AVATAR_CAPTION_BOTTOM = 14;
const AVATAR_CAPTION_GAP = 2;

interface AvatarNodes {
  hero: HTMLElement | null;
  name: HTMLElement | null;
  presence: HTMLElement | null;
  username: HTMLElement | null;
  flair: HTMLElement | null;
  balance: HTMLElement | null;
}

/**
 * One progress value (0 = resting circle, 1 = full-width 1:1 photo) drives the
 * whole expand/collapse morph: the avatar geometry, the frosted footer and the
 * name/status caption gliding onto the photo. Writing it per frame (instead of
 * CSS transitions) lets the finger, the release spring and the caption move in
 * perfect lockstep.
 */
function paintAvatarGeometry(
  panel: HTMLElement | null,
  nodes: AvatarNodes,
  progress: number,
) {
  if (!panel) return;
  const p = Math.max(0, Math.min(1, progress));
  const width = panel.getBoundingClientRect().width || window.innerWidth;
  const size = AVATAR_BASE_PX + (width - AVATAR_BASE_PX) * p;
  const radius = p <= 0.5 ? 50 : 50 * (1 - (p - 0.5) / 0.5);
  const bleed = p <= 0.55 ? 0 : Math.min(1, (p - 0.55) / 0.4);
  // The caption starts moving once the photo is almost full width and uses a
  // smoothstep so it never starts or ends with a jerk.
  const caption = bleed * bleed * (3 - 2 * bleed);

  panel.style.setProperty("--avatar-size", `${size.toFixed(1)}px`);
  panel.style.setProperty("--avatar-radius", `${radius.toFixed(2)}%`);
  panel.style.setProperty("--avatar-bleed", bleed.toFixed(3));
  panel.style.setProperty("--avatar-caption-m", caption.toFixed(3));

  const { hero, name, presence, username, flair, balance } = nodes;
  if (!hero || !name || !presence) return;

  const nameW = name.offsetWidth;
  const nameH = name.offsetHeight;
  const presW = presence.offsetWidth;
  const presH = presence.offsetHeight;
  const userH = username?.offsetHeight ?? 0;
  const flairH = flair?.offsetHeight ?? 0;
  const balH = balance?.offsetHeight ?? 0;

  // Natural flow positions (mirrors the mobile hero CSS: 18px top pad that
  // collapses with the bleed, then the stacked margins below the avatar:
  // name → presence → username → flair → balance).
  const padTop = 18 * (1 - bleed);
  const nameNatTop = padTop + size + 12;
  const presNatTop = nameNatTop + nameH + 5;
  const userNatTop = presNatTop + presH + 4;
  const flairNatTop = userNatTop + userH + 6;
  const balNatTop = flair ? flairNatTop + flairH + 8 : userNatTop + userH + 8;

  const nameScale = 1 + (AVATAR_NAME_SCALE - 1) * caption;
  const presScale = 1 + (AVATAR_PRESENCE_SCALE - 1) * caption;

  const targetPresTop = size - AVATAR_CAPTION_BOTTOM - presH * presScale;
  const targetNameTop = targetPresTop - AVATAR_CAPTION_GAP - nameH * nameScale;

  const nameNatLeft = (width - nameW) / 2;
  const presNatLeft = (width - presW) / 2;

  const nameLeft = nameNatLeft + (AVATAR_CAPTION_LEFT - nameNatLeft) * caption;
  const nameTop = nameNatTop + (targetNameTop - nameNatTop) * caption;
  name.style.transformOrigin = "left top";
  name.style.transform = `translate(${(nameLeft - nameNatLeft).toFixed(2)}px, ${(nameTop - nameNatTop).toFixed(2)}px) scale(${nameScale.toFixed(4)})`;

  const presLeft = presNatLeft + (AVATAR_CAPTION_LEFT - presNatLeft) * caption;
  const presTop = presNatTop + (targetPresTop - presNatTop) * caption;
  presence.style.transformOrigin = "left top";
  presence.style.transform = `translate(${(presLeft - presNatLeft).toFixed(2)}px, ${(presTop - presNatTop).toFixed(2)}px) scale(${presScale.toFixed(4)})`;

  const targetUserTop = size + 4;
  const userTop = userNatTop + (targetUserTop - userNatTop) * caption;
  if (username) {
    username.style.transformOrigin = "left top";
    username.style.transform = `translateY(${(userTop - userNatTop).toFixed(2)}px)`;
  }

  const targetFlairTop = targetUserTop + userH + 6;
  const flairTop = flairNatTop + (targetFlairTop - flairNatTop) * caption;
  if (flair) {
    flair.style.transformOrigin = "left top";
    flair.style.transform = `translateY(${(flairTop - flairNatTop).toFixed(2)}px)`;
  }

  const targetBalTop = flair ? targetFlairTop + flairH + 8 : targetUserTop + userH + 8;
  const balTop = balNatTop + (targetBalTop - balNatTop) * caption;
  if (balance) {
    balance.style.transformOrigin = "left top";
    balance.style.transform = `translateY(${(balTop - balNatTop).toFixed(2)}px)`;
  }

  // The caption is still in the flow while it overlays the photo, so the hero
  // gives its leftover height back with a negative bottom margin: whatever is
  // below the hero lands exactly where the expanded stack ends.
  const naturalBottom =
    padTop +
    size +
    12 +
    nameH +
    5 +
    presH +
    4 +
    userH +
    (flair ? 6 + flairH : 0) +
    (balance ? 8 + balH : 0);
  const expandedBottom = balance
    ? targetBalTop + balH
    : flair
      ? targetFlairTop + flairH
      : targetUserTop + userH;
  hero.style.marginBottom = `${((expandedBottom - naturalBottom) * caption).toFixed(1)}px`;
}

function clearAvatarGeometry(panel: HTMLElement | null, nodes: AvatarNodes) {
  if (panel) {
    panel.style.removeProperty("--avatar-size");
    panel.style.removeProperty("--avatar-radius");
    panel.style.removeProperty("--avatar-bleed");
    panel.style.removeProperty("--avatar-caption-m");
  }
  if (nodes.hero) nodes.hero.style.removeProperty("margin-bottom");
  for (const el of [nodes.name, nodes.presence, nodes.username, nodes.flair, nodes.balance]) {
    if (!el) continue;
    el.style.removeProperty("transform");
    el.style.removeProperty("transform-origin");
  }
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  /**
   * Chosen on the first few pixels: `x` drags the page back, `y` is the
   * vertical avatar pull (mouse/pen only — touch is driven by Touch Events so
   * the scroll container never steals the gesture).
   */
  axis: "x" | "y" | null;
  /** Which way the vertical drag morphs the hero avatar. */
  yMode: "expand" | "collapse" | null;
  yProgress: number;
  lastX: number;
  lastAt: number;
}

/**
 * Telegram-style chat profile panel.
 *
 * Desktop: a quiet sidebar card — who this is, the two switches people actually
 * change here (notifications, block), and the media already exchanged in the
 * conversation.
 *
 * Mobile: the same content as a full page, pushed in from the right the way
 * Telegram opens a chat profile, closed by a back-swipe (drag to the right) or
 * the floating arrow. Everything is loaded when the panel opens — the message
 * history is never touched.
 */
export function UserInfoPanel({
  open,
  onClose,
  conversationId,
  userId,
  username,
  displayName,
  avatarUrl,
  isOnline,
  lastSeenAt,
  presenceHidden = false,
  isMuted = false,
  blockedByMe = false,
  onJumpToMessage,
  isGroup,
  groupName,
  groupAvatarUrl,
  memberCount,
  isNotes = false,
  onOpenSecurity,
}: Props) {
  const setConversationMuted = useMessengerStore((s) => s.setConversationMuted);
  const setConversationBlockedByMe = useMessengerStore((s) => s.setConversationBlockedByMe);
  const loadConversations = useMessengerStore((s) => s.loadConversations);

  const [giftCatalog, setGiftCatalog] = useState<GiftCatalogItem[]>([]);
  const [groupMembers, setGroupMembers] = useState<GroupMember[]>([]);
  const [showAddMember, setShowAddMember] = useState(false);
  const [addMemberQuery, setAddMemberQuery] = useState("");
  const [addMemberResults, setAddMemberResults] = useState<Array<{ id: string; username: string; display_name: string | null; avatar_url: string | null }>>([]);

  const myUsername = useMessengerStore((s) => s.me?.username);
  const [muted, setMuted] = useState(isMuted);
  const [muteBusy, setMuteBusy] = useState(false);
  const [blocked, setBlocked] = useState(blockedByMe);
  const [blockBusy, setBlockBusy] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [media, setMedia] = useState<SharedAttachment[]>([]);
  const [files, setFiles] = useState<SharedAttachment[]>([]);
  const [mediaTotal, setMediaTotal] = useState(0);
  const [filesTotal, setFilesTotal] = useState(0);
  const [mediaHasMore, setMediaHasMore] = useState(false);
  const [filesHasMore, setFilesHasMore] = useState(false);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaLoadingMore, setMediaLoadingMore] = useState(false);
  const [filesLoadingMore, setFilesLoadingMore] = useState(false);
  const [activeSection, setActiveSection] = useState<PanelSection>("media");
  const mediaLoadedForRef = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const mediaSentinelRef = useRef<HTMLDivElement | null>(null);
  const filesSentinelRef = useRef<HTMLDivElement | null>(null);
  const mediaLenRef = useRef(0);
  const filesLenRef = useRef(0);
  const mediaHasMoreRef = useRef(false);
  const filesHasMoreRef = useRef(false);
  const mediaLoadingMoreRef = useRef(false);
  const filesLoadingMoreRef = useRef(false);
  const reduceMotion = useReducedMotion();
  // Slide direction: the page to the right of the current one enters from
  // the right while the old page leaves to the left (and vice versa).
  const previousSectionRef = useRef<PanelSection>("media");
  const sectionIndex = PANEL_SECTIONS.indexOf(activeSection);
  const previousIndex = PANEL_SECTIONS.indexOf(previousSectionRef.current);
  const slideDirection = sectionIndex === previousIndex ? 0 : sectionIndex > previousIndex ? 1 : -1;
  useEffect(() => {
    previousSectionRef.current = activeSection;
  }, [activeSection]);
  const profileSummary = useProfileSummary(!isNotes && !isGroup ? userId : undefined);
  const dropsBalance =
    typeof profileSummary?.drops_balance === "number" ? profileSummary.drops_balance : null;
  const flairText = !isGroup && !isNotes ? normalizeFlairText(profileSummary?.flair) : "";
  const usernameStyle = profileSummary?.customization?.username_css
    ? parseCssToStyle(profileSummary.customization.username_css)
    : undefined;
  const featuredTrophy = profileSummary?.featured_badge
    ? featuredBadgeToTrophy(profileSummary.featured_badge)
    : null;

  useEffect(() => {
    setMuted(isMuted);
  }, [isMuted, conversationId]);

  useEffect(() => {
    setBlocked(blockedByMe);
  }, [blockedByMe, conversationId]);

  // The component stays mounted while the reader switches chats: drop the
  // previous conversation's media/member rows synchronously in the same
  // commit that changes conversationId (no stale group members / attachments).
  useEffect(() => {
    mediaLoadedForRef.current = null;
    mediaLenRef.current = 0;
    filesLenRef.current = 0;
    mediaHasMoreRef.current = false;
    filesHasMoreRef.current = false;
    mediaLoadingMoreRef.current = false;
    filesLoadingMoreRef.current = false;
    setMedia([]);
    setFiles([]);
    setMediaTotal(0);
    setFilesTotal(0);
    setMediaHasMore(false);
    setFilesHasMore(false);
    setMediaLoading(false);
    setMediaLoadingMore(false);
    setFilesLoadingMore(false);
    setGroupMembers([]);
    setActiveSection("media");
  }, [conversationId]);

  useEffect(() => {
    if (!open || isNotes) return;
    apiClient
      .request<GiftCatalogItem[]>("/api/v1/gift_catalog")
      .then((res) => setGiftCatalog((res.data ?? []) as GiftCatalogItem[]))
      .catch(() => {});
  }, [open, isNotes]);

  useEffect(() => {
    if (!open || isGroup || !userId) return;
    let cancelled = false;
    messengerApi
      .listBlocks()
      .then((blocks) => {
        if (!cancelled) setBlocked(blocks.some((block) => block.user_id === userId));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, isGroup, userId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const firstLoad = mediaLoadedForRef.current !== conversationId;
    if (firstLoad) {
      // Fresh conversation (or the very first open): no old list to retain.
      setMedia([]);
      setFiles([]);
      setMediaTotal(0);
      setFilesTotal(0);
      setMediaHasMore(false);
      setFilesHasMore(false);
      setMediaLoading(false);
      setMediaLoadingMore(false);
      setFilesLoadingMore(false);
      mediaLoadingMoreRef.current = false;
      filesLoadingMoreRef.current = false;
      setMediaLoading(true);
    }
    Promise.all([
      messengerApi.listSharedAttachments(conversationId, ["image", "video"], {
        limit: SHARED_MEDIA_PAGE_SIZE,
        offset: 0,
      }),
      messengerApi.listSharedAttachments(conversationId, ["file", "audio"], {
        limit: SHARED_FILE_PAGE_SIZE,
        offset: 0,
      }),
    ])
      .then(([mediaPage, filePage]) => {
        if (cancelled) return;
        mediaLoadedForRef.current = conversationId;
        mediaLenRef.current = mediaPage.items.length;
        filesLenRef.current = filePage.items.length;
        mediaHasMoreRef.current = mediaPage.has_more;
        filesHasMoreRef.current = filePage.has_more;
        setMedia(mediaPage.items);
        setMediaTotal(mediaPage.total);
        setMediaHasMore(mediaPage.has_more);
        setFiles(filePage.items);
        setFilesTotal(filePage.total);
        setFilesHasMore(filePage.has_more);
      })
      .catch(() => {
        // A failed background refresh keeps the already-painted media; only a
        // failed first load falls back to the empty state.
        if (!cancelled && firstLoad) {
          mediaLenRef.current = 0;
          filesLenRef.current = 0;
          mediaHasMoreRef.current = false;
          filesHasMoreRef.current = false;
          setMedia([]);
          setFiles([]);
          setMediaTotal(0);
          setFilesTotal(0);
          setMediaHasMore(false);
          setFilesHasMore(false);
        }
      })
      .finally(() => {
        if (!cancelled) setMediaLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, conversationId]);

  const loadMoreMedia = useCallback(async () => {
    if (mediaLoadingMoreRef.current || !mediaHasMoreRef.current) return;
    const currentConversation = conversationIdRef.current;
    const offset = mediaLenRef.current;
    mediaLoadingMoreRef.current = true;
    setMediaLoadingMore(true);
    try {
      const page = await messengerApi.listSharedAttachments(currentConversation, ["image", "video"], {
        limit: SHARED_MEDIA_PAGE_SIZE,
        offset,
      });
      if (conversationIdRef.current !== currentConversation) return;
      mediaLenRef.current = offset + page.items.length;
      mediaHasMoreRef.current = page.has_more;
      setMedia((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const next = [...prev, ...page.items.filter((item) => !seen.has(item.id))];
        mediaLenRef.current = next.length;
        return next;
      });
      setMediaTotal(page.total);
      setMediaHasMore(page.has_more);
    } catch {
      // Keep hasMore so the next scroll can retry.
    } finally {
      if (conversationIdRef.current === currentConversation) {
        mediaLoadingMoreRef.current = false;
        setMediaLoadingMore(false);
      }
    }
  }, []);

  const loadMoreFiles = useCallback(async () => {
    if (filesLoadingMoreRef.current || !filesHasMoreRef.current) return;
    const currentConversation = conversationIdRef.current;
    const offset = filesLenRef.current;
    filesLoadingMoreRef.current = true;
    setFilesLoadingMore(true);
    try {
      const page = await messengerApi.listSharedAttachments(currentConversation, ["file", "audio"], {
        limit: SHARED_FILE_PAGE_SIZE,
        offset,
      });
      if (conversationIdRef.current !== currentConversation) return;
      filesLenRef.current = offset + page.items.length;
      filesHasMoreRef.current = page.has_more;
      setFiles((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const next = [...prev, ...page.items.filter((item) => !seen.has(item.id))];
        filesLenRef.current = next.length;
        return next;
      });
      setFilesTotal(page.total);
      setFilesHasMore(page.has_more);
    } catch {
      // Keep hasMore so the next scroll can retry.
    } finally {
      if (conversationIdRef.current === currentConversation) {
        filesLoadingMoreRef.current = false;
        setFilesLoadingMore(false);
      }
    }
  }, []);

  // Optimised pagination: an IntersectionObserver on a sentinel near the bottom
  // of the tab panel requests the next page only when it actually scrolls into
  // view (with a small look-ahead margin), instead of doing work on every scroll.
  useEffect(() => {
    if (!open || activeSection !== "media" || !mediaHasMore) return;
    const root = bodyRef.current;
    const sentinel = mediaSentinelRef.current;
    const Observer = window.IntersectionObserver;
    if (!root || !sentinel || typeof Observer !== "function") return;
    const observer = new Observer(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMoreMedia();
      },
      { root, rootMargin: "200px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [open, activeSection, mediaHasMore, mediaLoading, mediaLoadingMore, media.length, loadMoreMedia]);

  useEffect(() => {
    if (!open || activeSection !== "files" || !filesHasMore) return;
    const root = bodyRef.current;
    const sentinel = filesSentinelRef.current;
    const Observer = window.IntersectionObserver;
    if (!root || !sentinel || typeof Observer !== "function") return;
    const observer = new Observer(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMoreFiles();
      },
      { root, rootMargin: "200px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [open, activeSection, filesHasMore, filesLoadingMore, files.length, loadMoreFiles]);

  useEffect(() => {
    if (!open || !isGroup || !conversationId) return;
    let cancelled = false;
    messengerApi.getGroupMembers(conversationId)
      .then((members) => {
        if (!cancelled) setGroupMembers(members);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, isGroup, conversationId]);

  useEffect(() => {
    if (!showAddMember || !addMemberQuery.trim()) {
      setAddMemberResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      apiClient
        .request<Array<{ id: string; username: string; display_name: string | null; avatar_url: string | null }>>(
          `/api/v1/drops/users/search?q=${encodeURIComponent(addMemberQuery.trim())}`,
        )
        .then((res) => setAddMemberResults((res.data ?? []) as typeof addMemberResults))
        .catch(() => setAddMemberResults([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [showAddMember, addMemberQuery]);

  const handleAddMember = useCallback(async (memberId: string) => {
    if (!conversationId) return;
    try {
      await messengerApi.addGroupMembers(conversationId, [memberId]);
      const members = await messengerApi.getGroupMembers(conversationId);
      setGroupMembers(members);
      setShowAddMember(false);
      setAddMemberQuery("");
    } catch (err) {
      const text = err instanceof Error ? err.message : "";
      if (/friend/i.test(text)) toast.error("Добавлять в группу можно только друзей");
      else if (/limit/i.test(text)) toast.error("Достигнут лимит участников группы (100)");
      else toast.error("Не удалось добавить участника");
    }
  }, [conversationId]);

  const handleToggleMute = useCallback(async () => {
    if (muteBusy) return;
    const next = !muted;
    setMuted(next);
    setMuteBusy(true);
    try {
      await messengerApi.setMuted(conversationId, next);
      setConversationMuted(conversationId, next);
    } catch {
      setMuted(!next);
      toast.error("Не удалось изменить уведомления");
    } finally {
      setMuteBusy(false);
    }
  }, [muteBusy, muted, conversationId, setConversationMuted]);

  const handleToggleBlock = useCallback(async () => {
    if (!userId || blockBusy) return;
    const next = !blocked;
    setBlockBusy(true);
    try {
      if (next) await messengerApi.blockUser(userId);
      else await messengerApi.unblockUser(userId);
      setBlocked(next);
      setConfirmBlock(false);
      // The chat behind the panel swaps its composer for the unblock bar (and
      // the peer's presence is hidden immediately, as the server does).
      setConversationBlockedByMe(conversationId, next);
      if (!next) void loadConversations({ force: true });
      toast.success(next ? "Пользователь заблокирован" : "Пользователь разблокирован");
    } catch {
      toast.error(next ? "Не удалось заблокировать" : "Не удалось разблокировать");
    } finally {
      setBlockBusy(false);
    }
  }, [userId, blocked, blockBusy, conversationId, setConversationBlockedByMe, loadConversations]);

  const jumpTo = useCallback((messageId: string) => {
    onJumpToMessage?.(messageId);
    onClose();
  }, [onJumpToMessage, onClose]);

  const avatarSrc = avatarUrl ? storageUrl("post-images", avatarUrl) || undefined : undefined;

  // ── Back-swipe (mobile page mode) ──────────────────────────────────────
  // The page enters from the right, so dragging it back to the right is the
  // reverse gesture. The offset lives in a CSS variable (`--panel-drag`) that
  // is part of both transforms, which lets the release animation continue from
  // the dropped position instead of jumping back to 0 first.
  const panelRef = useRef<HTMLElement | null>(null);
  const heroRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLHeadingElement | null>(null);
  const presenceRef = useRef<HTMLParagraphElement | null>(null);
  const usernameRef = useRef<HTMLAnchorElement | null>(null);
  const flairRef = useRef<HTMLDivElement | null>(null);
  const balanceRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const avatarProgressRef = useRef(0);
  const avatarAnimRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [avatarExpanded, setAvatarExpanded] = useState(false);
  const [avatarPulling, setAvatarPulling] = useState(false);
  // Read inside the native touch listeners so their effect never re-subscribes
  // mid-gesture (folding the avatar changes `avatarExpanded` while the finger
  // is still down).
  const avatarExpandedRef = useRef(avatarExpanded);
  avatarExpandedRef.current = avatarExpanded;
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  // Only real profiles have a photo worth expanding (not groups or notes).
  const canExpandAvatar = !isGroup && !isNotes;

  const readNodes = useCallback(
    (): AvatarNodes => ({
      hero: heroRef.current,
      name: nameRef.current,
      presence: presenceRef.current,
      username: usernameRef.current,
      flair: flairRef.current,
      balance: balanceRef.current,
    }),
    [],
  );

  const applyAvatarProgress = useCallback(
    (progress: number) => {
      avatarProgressRef.current = progress;
      paintAvatarGeometry(panelRef.current, readNodes(), progress);
    },
    [readNodes],
  );

  const cancelAvatarAnimation = useCallback(() => {
    if (avatarAnimRef.current !== null) {
      cancelAnimationFrame(avatarAnimRef.current);
      avatarAnimRef.current = null;
    }
  }, []);

  const animateAvatarTo = useCallback(
    (target: number) => {
      const targetP = Math.max(0, Math.min(1, target));
      cancelAvatarAnimation();
      const startP = avatarProgressRef.current;
      if (
        reduceMotionRef.current ||
        Math.abs(targetP - startP) < 0.001 ||
        typeof requestAnimationFrame !== "function"
      ) {
        applyAvatarProgress(targetP);
        return;
      }
      const startedAt = performance.now();
      const step = () => {
        const elapsed = performance.now() - startedAt;
        const t = Math.min(1, Math.max(0, elapsed / AVATAR_RELEASE_MS));
        const eased = 1 - Math.pow(1 - t, 3);
        applyAvatarProgress(startP + (targetP - startP) * eased);
        if (t < 1) {
          avatarAnimRef.current = requestAnimationFrame(step);
        } else {
          avatarAnimRef.current = null;
          applyAvatarProgress(targetP);
        }
      };
      avatarAnimRef.current = requestAnimationFrame(step);
    },
    [applyAvatarProgress, cancelAvatarAnimation],
  );

  const clearAvatar = useCallback(() => {
    cancelAvatarAnimation();
    avatarProgressRef.current = 0;
    clearAvatarGeometry(panelRef.current, readNodes());
  }, [cancelAvatarAnimation, readNodes]);

  useEffect(() => {
    cancelAvatarAnimation();
    setAvatarExpanded(false);
    setAvatarPulling(false);
    avatarProgressRef.current = 0;
  }, [open, conversationId, canExpandAvatar, cancelAvatarAnimation]);

  useEffect(
    () => () => {
      if (avatarAnimRef.current !== null) cancelAnimationFrame(avatarAnimRef.current);
    },
    [],
  );

  // Keep the avatar geometry in sync at rest and whenever the panel content
  // changes (the caption/flow coordinates depend on the text and balance row).
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (!open || !canExpandAvatar || !window.matchMedia(PAGE_MODE_QUERY).matches) {
      clearAvatar();
      return;
    }
    applyAvatarProgress(avatarProgressRef.current);
  }, [
    open,
    canExpandAvatar,
    conversationId,
    displayName,
    username,
    flairText,
    dropsBalance,
    isOnline,
    lastSeenAt,
    presenceHidden,
    applyAvatarProgress,
    clearAvatar,
  ]);

  useEffect(() => {
    if (!open || !canExpandAvatar) return;
    const onResize = () => {
      const panel = panelRef.current;
      if (!panel) return;
      if (!window.matchMedia(PAGE_MODE_QUERY).matches) {
        cancelAvatarAnimation();
        setAvatarExpanded(false);
        setAvatarPulling(false);
        clearAvatar();
        return;
      }
      applyAvatarProgress(avatarProgressRef.current);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open, canExpandAvatar, applyAvatarProgress, cancelAvatarAnimation, clearAvatar]);

  // Vertical pull gesture (mobile): pulling down at the top of the page grows
  // the avatar and unfolds it into a full-width 1:1 square; any upward scroll
  // from the top folds it back into the circle (direct manipulation first, then
  // the remaining travel continues as a normal page scroll). Touch Events are
  // used here (non-passive `touchmove`) so the browser's scroll container
  // cannot steal the gesture before the pointer handler sees it.
  useEffect(() => {
    const el = panelRef.current;
    if (!el || !open || !canExpandAvatar) return;

    interface TouchPull {
      startX: number;
      startY: number;
      startScrollTop: number;
      blocked: boolean;
      expanded: boolean;
      active: "expand" | "collapse" | null;
      progress: number;
      pulling: boolean;
      folded: boolean;
    }
    let pull: TouchPull | null = null;

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || !window.matchMedia(PAGE_MODE_QUERY).matches) {
        pull = null;
        return;
      }
      if (avatarAnimRef.current !== null) {
        cancelAvatarAnimation();
        applyAvatarProgress(avatarExpandedRef.current ? 1 : 0);
      }
      const target = event.target instanceof Element ? event.target : null;
      const expanded = avatarExpandedRef.current;
      pull = {
        startX: touch.clientX,
        startY: touch.clientY,
        startScrollTop: bodyRef.current?.scrollTop ?? 0,
        blocked: Boolean(target?.closest("input, textarea, select, [contenteditable='true']")),
        expanded,
        active: null,
        progress: expanded ? 1 : 0,
        pulling: false,
        folded: false,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      const state = pull;
      if (!state) return;
      const touch = event.touches[0];
      if (!touch) return;
      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;

      if (!state.active) {
        if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
        if (Math.abs(dx) >= Math.abs(dy)) {
          // Horizontal swipe-back belongs to the pointer handler.
          pull = null;
          return;
        }
        if (state.blocked || state.startScrollTop > 0) {
          pull = null;
          return;
        }
        if (!state.expanded && dy > 0) state.active = "expand";
        else if (state.expanded && dy < 0) state.active = "collapse";
        else {
          pull = null;
          return;
        }
      }

      const progress = Math.max(0, Math.min(1, state.active === "expand"
        ? dy / AVATAR_EXPAND_PULL_PX
        : 1 + dy / AVATAR_EXPAND_PULL_PX));

      if (state.active === "collapse" && progress <= 0) {
        // Folded completely: finish the morph and let the rest of the upward
        // travel scroll the page in the same gesture.
        if (!state.folded) {
          state.folded = true;
          state.pulling = false;
          state.progress = 0;
          // Land the geometry exactly on the circle so the fold never snaps or
          // shifts the page after the commit.
          applyAvatarProgress(0);
          setAvatarPulling(false);
          setAvatarExpanded(false);
        }
        const extra = -dy - AVATAR_EXPAND_PULL_PX;
        const body = bodyRef.current;
        if (body && extra > 0) {
          body.scrollTop = extra;
          if (event.cancelable) event.preventDefault();
        }
        return;
      }

      if (event.cancelable) event.preventDefault();

      if (!state.pulling) {
        state.pulling = true;
        setAvatarPulling(true);
        panelRef.current?.classList.add("is-avatar-pulling");
      }

      state.progress = progress;
      applyAvatarProgress(progress);
    };

    const onTouchEnd = () => {
      const state = pull;
      pull = null;
      if (!state?.active) return;
      if (state.folded) {
        setAvatarPulling(false);
        setAvatarExpanded(false);
        applyAvatarProgress(0);
        return;
      }
      const nextExpanded = state.progress >= AVATAR_COMMIT;
      setAvatarPulling(false);
      setAvatarExpanded(nextExpanded);
      animateAvatarTo(nextExpanded ? 1 : 0);
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchEnd);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [open, canExpandAvatar, applyAvatarProgress, animateAvatarTo, cancelAvatarAnimation]);

  // Any page scroll — wheel, trackpad, scrollbar, keyboard, programmatic —
  // folds the expanded photo back into the circular avatar.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !open || !canExpandAvatar) return;
    const onScroll = () => {
      if (body.scrollTop <= 0) return;
      if (!avatarExpandedRef.current && avatarProgressRef.current === 0) return;
      setAvatarExpanded(false);
      setAvatarPulling(false);
      animateAvatarTo(0);
    };
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, [open, canExpandAvatar, animateAvatarTo]);

  const writeDragOffset = useCallback((px: number) => {
    panelRef.current?.style.setProperty("--panel-drag", `${px.toFixed(1)}px`);
  }, []);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!open) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!window.matchMedia(PAGE_MODE_QUERY).matches) return;
    // A control that owns the horizontal axis (button, link, input, media with
    // native controls) keeps it. This is deliberately narrower than
    // `canStartOverlayDrag`: the page body is a scroll container, and that
    // helper treats any scrollable ancestor as an owner of the gesture — which
    // would make the swipe work nowhere on the page itself.
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(GESTURE_OWNING_SELECTOR)) return;
    if (avatarAnimRef.current !== null) {
      cancelAvatarAnimation();
      applyAvatarProgress(avatarExpandedRef.current ? 1 : 0);
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: null,
      yMode: null,
      yProgress: avatarExpanded ? 1 : 0,
      lastX: event.clientX,
      lastAt: event.timeStamp,
    };
  }, [open, avatarExpanded]);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (!drag.axis) {
      if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        // Touch vertical drags are handled by the Touch Events listener above;
        // for mouse/pen (narrow desktop window) the pointer drives the avatar.
        if (event.pointerType === "touch") {
          dragRef.current = null;
          return;
        }
        const atTop = (bodyRef.current?.scrollTop ?? 0) <= 0;
        const canExpand = !avatarExpanded && atTop && dy > 0;
        const canCollapse = avatarExpanded && atTop && dy < 0;
        if (!canExpand && !canCollapse) {
          dragRef.current = null;
          return;
        }
        drag.axis = "y";
        drag.yMode = canExpand ? "expand" : "collapse";
        setAvatarPulling(true);
        panelRef.current?.classList.add("is-avatar-pulling");
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } else {
        drag.axis = "x";
        setDragging(true);
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
    }

    if (drag.axis === "y") {
      const raw = drag.yMode === "expand"
        ? dy / AVATAR_EXPAND_PULL_PX
        : 1 + dy / AVATAR_EXPAND_PULL_PX;
      drag.yProgress = Math.max(0, Math.min(1, raw));
      applyAvatarProgress(drag.yProgress);
      return;
    }

    drag.lastX = event.clientX;
    drag.lastAt = event.timeStamp;

    const width = event.currentTarget.getBoundingClientRect().width || window.innerWidth;
    // Rightwards only: the page entered from the right, so that is "back".
    writeDragOffset(Math.min(width, Math.max(0, dx)));
  }, [avatarExpanded, writeDragOffset]);

  const finishDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>, cancelled: boolean) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag) return;

      if (drag.axis === "y") {
        const nextExpanded = cancelled
          ? avatarExpandedRef.current
          : drag.yProgress >= AVATAR_COMMIT;
        if (!cancelled) setAvatarExpanded(nextExpanded);
        setAvatarPulling(false);
        animateAvatarTo(nextExpanded ? 1 : 0);
        return;
      }

      if (drag.axis !== "x") return;

      const width = event.currentTarget.getBoundingClientRect().width || window.innerWidth;
      const dx = Math.min(width, Math.max(0, event.clientX - drag.startX));
      const elapsed = event.timeStamp - drag.lastAt;
      const velocity = elapsed > 0 ? (event.clientX - drag.lastX) / elapsed : 0;

      const close = !cancelled && (dx > width * CLOSE_FRACTION || velocity > CLOSE_VELOCITY);

      // Reset the finger offset in the same commit that drops `is-dragging`, so
      // the transform animates from where it was released (0 → exit when
      // closing, back to 0 when snap-back is the answer).
      setDragging(false);
      writeDragOffset(0);
      if (close) onClose();
    },
    [onClose, writeDragOffset],
  );

  return (
    <>
      {open && <div className="user-info-panel-backdrop" onClick={onClose} />}

      <aside
        ref={panelRef}
        className={`user-info-panel ${open ? "is-open" : ""}${dragging ? " is-dragging" : ""}${avatarPulling ? " is-avatar-pulling" : ""}${avatarExpanded ? " is-avatar-expanded" : ""}`}
        aria-label="Информация о чате"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishDrag(event, false)}
        onPointerCancel={(event) => finishDrag(event, true)}
      >
        {/* No title bar: the page is just the profile, and the way out floats
            below the status bar (Telegram's back button) instead of sitting in
            a strip that ate 47px of a phone screen. The actions that used to be
            a row of switches in the body live behind the three dots on the
            other side — same circle, same glass. */}
        <button type="button" className="user-info-panel-back" onClick={onClose} aria-label="Назад">
          <ChevronLeft size={22} />
        </button>

        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button type="button" className="user-info-panel-more" aria-label="Ещё">
              <MoreHorizontal size={20} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[13.5rem]">
            {isNotes ? (
              <DropdownMenuItem
                onClick={() => {
                  onClose();
                  onOpenSecurity?.();
                }}
                title="Шифрование заметок"
              >
                <KeyRound className="h-4 w-4" />
                Шифрование заметок
              </DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuItem
                  onClick={() => void handleToggleMute()}
                  disabled={muteBusy}
                  title={muted ? "Включить уведомления" : "Отключить уведомления"}
                >
                  {muted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
                  {muted ? "Включить уведомления" : "Отключить уведомления"}
                </DropdownMenuItem>
                {userId && (
                  <DropdownMenuItem
                    onClick={() => (blocked ? void handleToggleBlock() : setConfirmBlock(true))}
                    disabled={blockBusy}
                    className={
                      blocked
                        ? "text-green-600 focus:bg-green-500/15 focus:text-green-600"
                        : "text-destructive focus:bg-destructive/15 focus:text-destructive"
                    }
                    title={blocked ? "Разблокировать" : "Заблокировать"}
                  >
                    {blocked ? <Unlock className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
                    {blocked ? "Разблокировать" : "Заблокировать"}
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="user-info-panel-body" ref={bodyRef}>
          {isGroup ? (
            <>
              <div className="user-info-avatar">
                {groupAvatarUrl ? (
                  <img src={storageUrl("post-images", groupAvatarUrl) || undefined} alt={groupName || ""} />
                ) : (
                  <span>{getGroupInitials(groupName)}</span>
                )}
              </div>

              <h3 className="user-info-name">{groupName || "Группа"}</h3>
              <p className="user-info-presence">
                {memberCount} участник{memberCount === 1 ? "" : memberCount && memberCount < 5 ? "а" : "ов"}
              </p>

              <div className="user-info-section">
                <div className="user-info-section-head">
                  <span>Участники</span>
                  <button
                    type="button"
                    className="user-info-inline-btn"
                    onClick={() => setShowAddMember((value) => !value)}
                  >
                    <UserPlus size={13} />
                    Добавить
                  </button>
                </div>

                {showAddMember && (
                  <div className="user-info-member-search">
                    <div className="user-info-member-search-field">
                      <Search size={14} aria-hidden="true" />
                      <input
                        type="text"
                        value={addMemberQuery}
                        onChange={(event) => setAddMemberQuery(event.target.value)}
                        placeholder="Найти пользователя…"
                        autoFocus
                      />
                    </div>
                    {addMemberResults.map((user) => (
                      <button
                        key={user.id}
                        type="button"
                        className="user-info-member-row is-result"
                        onClick={() => void handleAddMember(user.id)}
                      >
                        <span className="avatar small">
                          {user.avatar_url ? (
                            <img src={storageUrl("post-images", user.avatar_url) || undefined} alt={user.username} />
                          ) : (
                            <span>{getInitials(user.username)}</span>
                          )}
                        </span>
                        <span className="user-info-member-name">{user.display_name || user.username}</span>
                        <UserPlus size={13} className="user-info-member-add" />
                      </button>
                    ))}
                  </div>
                )}

                {groupMembers.map((member) => (
                  <div key={member.user_id} className="user-info-member-row">
                    <span className="avatar small">
                      {member.avatar_url ? (
                        <img src={storageUrl("post-images", member.avatar_url) || undefined} alt={member.username} />
                      ) : (
                        <span>{getInitials(member.username)}</span>
                      )}
                    </span>
                    <span className="user-info-member-name">
                      <UserLevelBadge userId={member.user_id} />
                      {member.display_name || member.username}
                      <UserInlineBadges
                        userId={member.user_id}
                        emojiId={member.nickname_emoji_id}
                        className="contents"
                      />
                    </span>
                    {member.role === "admin" && <span className="user-info-member-role">admin</span>}
                    {member.is_online && <span className="online-dot" />}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              {isNotes ? (
                <div className="user-info-hero">
                  <div className="user-info-photo">
                    <div className="user-info-avatar">
                      <div className="notes-avatar">
                        <span className="notes-avatar-icon"><StickyNote size={30} strokeWidth={2} /></span>
                      </div>
                    </div>
                    <div className="user-info-hero-copy">
                      <h3 className="user-info-name">Заметки</h3>
                      <p className="user-info-presence">Шифрование на устройстве</p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="user-info-hero" ref={heroRef}>
                  <div className="user-info-photo">
                    <div className="user-info-avatar">
                      {avatarSrc ? (
                        <UserAvatar src={avatarUrl || ""} userId={userId || ""} alt={username || ""} className="h-full w-full" />
                      ) : (
                        <span>{getInitials(username || "")}</span>
                      )}
                    </div>
                    <div className="user-info-hero-copy">
                      <h3 className="user-info-name" ref={nameRef}>
                        <UserLevelBadge userId={userId || ""} nicknameStyle={usernameStyle} />
                        <span className="user-info-name-text" style={usernameStyle}>
                          {displayName || username}
                        </span>
                        <UserInlineBadges
                          userId={userId || ""}
                          emojiId={profileSummary?.nickname_emoji_id ?? null}
                          featuredTrophy={featuredTrophy}
                          className="contents"
                        />
                      </h3>
                      <p className="user-info-presence" ref={presenceRef}>{formatPresence(isOnline ?? null, lastSeenAt ?? null, presenceHidden)}</p>
                    </div>
                  </div>
                  {userId && username && (
                    <Link to={`/profile/${userId}`} className="user-info-username" onClick={onClose} ref={usernameRef} aria-label={`@${username}`}>
                      <span className="user-info-username-at">@</span>
                      <span className="user-info-username-handle">{username}</span>
                    </Link>
                  )}
                  {!isNotes && flairText && (
                    <div className="user-info-flair" ref={flairRef}>
                      <ProfileFlair
                        flair={flairText}
                        css={profileSummary?.customization?.flair_css ?? undefined}
                        centered
                      />
                    </div>
                  )}
                  {dropsBalance !== null && (
                    <div
                      className="user-info-balance"
                      title="Баланс дропсов"
                      aria-label={`Баланс: ${dropsBalance} ${formatDropsLabel(dropsBalance)}`}
                      ref={balanceRef}
                    >
                      <CurrencyIcon kind="drops" className="h-3.5 w-3.5" />
                      <span className="user-info-balance-value">
                        {dropsBalance.toLocaleString("ru-RU")}
                      </span>
                      <span>{formatDropsLabel(dropsBalance)}</span>
                    </div>
                  )}
                </div>
              )}

              <div className="user-info-tabs" role="tablist" aria-label="Медиа, файлы и подарки">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSection === "media"}
                  className={`user-info-tab${activeSection === "media" ? " is-active" : ""}`}
                  onClick={() => setActiveSection("media")}
                >
                  Медиа
                  {mediaTotal > 0 && <span className="user-info-tab-count">{mediaTotal}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSection === "files"}
                  className={`user-info-tab${activeSection === "files" ? " is-active" : ""}`}
                  onClick={() => setActiveSection("files")}
                >
                  Файлы
                  {filesTotal > 0 && <span className="user-info-tab-count">{filesTotal}</span>}
                </button>
                {!isNotes && userId && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeSection === "gifts"}
                    className={`user-info-tab${activeSection === "gifts" ? " is-active" : ""}`}
                    onClick={() => setActiveSection("gifts")}
                  >
                    Подарки
                  </button>
                )}
              </div>

              <div className="user-info-tab-panels">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.div
                    key={activeSection}
                    className="user-info-tab-panel"
                    initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: slideDirection * 44 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: slideDirection * -44 }}
                    transition={{
                      duration: reduceMotion ? 0.1 : 0.18,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                  >
                    {activeSection === "media" && (
                      <div className="user-info-section">
                        {mediaLoading ? (
                          <div className="user-info-media-empty">Загружаем…</div>
                        ) : media.length > 0 ? (
                          <>
                            <div className="user-info-media-grid">
                              {media.map((item) => (
                                <SharedMediaTile key={item.id} item={item} onOpen={() => jumpTo(item.message_id)} />
                              ))}
                            </div>
                            {mediaHasMore && (
                              <div ref={mediaSentinelRef} className="user-info-tab-more" aria-hidden="true">
                                {mediaLoadingMore ? "Загружаем…" : null}
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="user-info-media-empty">
                            <ImageIcon size={16} />
                            <span>Пока нет фото и видео</span>
                          </div>
                        )}
                      </div>
                    )}

                    {activeSection === "files" && (
                      <div className="user-info-section">
                        {files.length > 0 ? (
                          <>
                            <div className="user-info-files">
                              {files.map((item) => (
                                <button key={item.id} type="button" className="user-info-file-row" onClick={() => jumpTo(item.message_id)}>
                                  <span className="user-info-file-icon"><FileText size={15} /></span>
                                  <span className="user-info-file-copy">
                                    <span>{item.name}</span>
                                    <small>{Math.max(1, Math.round(item.size / 1024))} КБ</small>
                                  </span>
                                </button>
                              ))}
                            </div>
                            {filesHasMore && (
                              <div ref={filesSentinelRef} className="user-info-tab-more" aria-hidden="true">
                                {filesLoadingMore ? "Загружаем…" : null}
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="user-info-media-empty">
                            <FileText size={16} />
                            <span>Пока нет файлов</span>
                          </div>
                        )}
                      </div>
                    )}

                    {activeSection === "gifts" && !isNotes && userId && (
                      <div className="user-info-section user-info-gifts">
                        <GiftsTab
                          key={userId}
                          userId={userId}
                          isOwnProfile={false}
                          giftCatalog={giftCatalog}
                          recipientUsername={username || ""}
                          senderUsername={myUsername || ""}
                        />
                      </div>
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
            </>
          )}
        </div>
      </aside>

      <Dialog open={confirmBlock} onOpenChange={setConfirmBlock}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Заблокировать @{username}?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Вы больше не сможете обмениваться сообщениями. Разблокировать можно здесь же.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className="user-info-action-btn" onClick={() => setConfirmBlock(false)}>
              Отмена
            </button>
            <button
              type="button"
              className="user-info-action-btn is-danger"
              onClick={() => void handleToggleBlock()}
              disabled={blockBusy}
            >
              Заблокировать
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * One shared-media cell. The full image is fetched through the authenticated
 * attachment cache (the storage bucket is private), and the tile itself links
 * back to the message it came from instead of opening a separate viewer.
 */
