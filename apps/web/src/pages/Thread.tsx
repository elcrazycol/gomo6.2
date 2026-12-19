import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { NavigationLink } from "@/components/NavigationLink";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/integrations/api/compat";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useThread, useThreadSubscription } from "@/hooks/queries";
import { useDateLocale } from "@/i18n/dateLocale";
import { useTranslation } from "react-i18next";
import { safeDate } from "@/utils/safeDate";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { ArrowLeft, Bell, BellOff, Edit3, MessageCircle, Pin, PinOff, Share2, Trash2 } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { PostActionsMenu } from "@/components/PostActionsMenu";
import { VotePairIcon } from "@/components/votes/VotePairIcon";
import { Poll } from "@/components/Poll";
import type { Poll as PollData } from "@/components/Poll";
import { storageUrl } from "@/utils/storage";
import { getContentTagLabel, getFormatTagLabel, getAtmosphereTagLabel } from "@/constants/tags";
import { parseAttachments } from "@/components/ThreadAttachments";
import { ProcessedContent } from "@/components/ProcessedContent";
import { PentagramLoader } from "@/components/PentagramLoader";
import { VoteButtons } from "@/components/VoteButtons";
import { PostReactions } from "@/components/PostReactions";
import { FavoriteButton } from "@/components/FavoriteButton";
import {
  PostCardActions,
  PostCardHeader,
  PostCardShell,
  PostStream,
} from "@/components/post/PostCardChrome";
import { getCurrentUserMeta } from "@/utils/currentUserMeta";
import { recordContentView } from "@/utils/viewHistory";
import { registerThreadView } from "@/hooks/usePostViewTracking";
import { submitNotInterested } from "@/services/feedFeedback";
import { GomoRichEditor } from "@/components/GomoRichEditor";
import type { Thread as ThreadModel } from "@/types/forum";
import { WallAttachments } from "@/components/WallAttachments";
import { MediaAttachmentsProvider } from "@/components/editor/media/mediaViewContext";
import { docHasMediaNodes, ensureAttachmentIds, getDocCover } from "@/components/editor/media/mediaSchema";
import { PostCover } from "@/components/wall/PostCover";
import { isFeatureEnabled } from "@/lib/featureFlags";
import { ActionButton } from "@/components/WallActionButton";
import { ShareSheet } from "@/components/share/ShareSheet";
import { ThreadCommentTree } from "@/components/thread/ThreadCommentTree";
import type { AttachmentMeta } from "@/types/forum";
import { entityParam } from "@/utils/entityUrl";
import {
  useThreadPinToggle,
} from "@/hooks/queries/useProfilePinnedThreads";

interface ThreadWithExtras extends ThreadModel {
  content_json?: unknown;
  ephemeral_type?: string;
  ephemeral_value?: number;
  custom_message?: string;
  views_count?: number;
  username?: string;
  display_name?: string | null;
  nickname_emoji_id?: string | null;
  avatar_url?: string;
  tags?: { content?: string; format?: string; atmosphere?: string; flag?: string; topic_tags?: unknown };
}

// Record a thread visit at most once per browser session. The backend upsert
// is idempotent, but writing on EVERY mount/back-navigation is needless DB
// load — one write per unique thread per session is enough.
const recordedVisits = new Set<string>();

const legacyImageUrls = (thread: ThreadWithExtras): string[] =>
  Array.isArray(thread.image_urls) && thread.image_urls.length > 0
    ? thread.image_urls
    : thread.image_url
      ? [thread.image_url]
      : [];

const buildAttachments = (thread: ThreadWithExtras): AttachmentMeta[] => {
  const parsed = parseAttachments(thread.attachments);
  if (parsed.length > 0) {
    const known = new Set(
      parsed.filter((att) => att.type === "image").map((att) => att.url),
    );
    const extra = legacyImageUrls(thread)
      .filter((url) => !known.has(url))
      .map((url) => ({
        url,
        type: "image" as const,
        mime: "image/*",
        name: "image",
        size: 0,
      }));
    return [...parsed, ...extra];
  }
  return legacyImageUrls(thread).map((url) => ({
    url,
    type: "image" as const,
    mime: "image/*",
    name: "image",
    size: 0,
  }));
};

const Thread = () => {
  const { slug, threadId, channelSlug } = useParams();
  const dateLocale = useDateLocale();
  const { t } = useTranslation();
  const location = useLocation();
  const isGomoRoute = location.pathname.startsWith("/g/");
  const pathPrefix = isGomoRoute ? "/g" : "";
  // g-sub threads live under /g/<sub>/... ; global topics under /thread/<id>.
  const boardBasePath = slug ? `${pathPrefix}/${slug}${channelSlug ? `/c/${channelSlug}` : ""}` : "";
  const threadPath = boardBasePath || `/thread/${threadId}`;
  // Set when the thread opened by tapping a feed video — autoplays the clip.
  const autoplayVideo = Boolean((location.state as { autoplayVideo?: boolean } | null)?.autoplayVideo);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: thread, isLoading: threadLoading, isError: threadError } = useThread(threadId);

  const [user, setUser] = useState<{ id: string } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [currentUserUsername, setCurrentUserUsername] = useState("");
  const [currentUserColor, setCurrentUserColor] = useState("");
  const [pollData, setPollData] = useState<PollData | null>(null);
  const [postCount, setPostCount] = useState(0);

  // Thread-level editing.
  const [editingThread, setEditingThread] = useState(false);
  const [editContent, setEditContent] = useState("");
  const [editContentJson, setEditContentJson] = useState<unknown>(null);

  // Attachment gallery for the thread card.
  const [galleryItems, setGalleryItems] = useState<LightboxItem[] | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);
  const [shareOpen, setShareOpen] = useState(false);

  // The route parameter is a public number on new links and a UUID on old ones.
  // The thread query accepts both, but every downstream write/read (polls,
  // subscriptions, history, edit/delete, the comment tree) needs the canonical
  // UUID — so the loaded row's id is what gets passed around.
  const resolvedThreadId = thread?.id ?? "";

  const { data: isSubscribed = false } = useThreadSubscription(resolvedThreadId, user?.id);

  // «Закрепить в профиле» (issue #518): any signed-in user can pin a thread —
  // their own or somebody else's — into their own profile. The menu item lives
  // here rather than in the owner block below, so it shows for every viewer.
  const {
    isPinned: isThreadPinned,
    limitReached: pinnedLimitReached,
    toggle: toggleThreadPin,
  } = useThreadPinToggle(resolvedThreadId || undefined, user?.id);

  const handleToggleThreadPin = async () => {
    const outcome = await toggleThreadPin();
    if (outcome.status === "ok") {
      toast.success(
        outcome.pinned ? t("thread.pinnedToProfile") : t("thread.unpinnedFromProfile"),
      );
      return;
    }
    // The cap is a normal, expected rejection — say why instead of the generic
    // failure, and the hook has already refreshed the (stale) pin list.
    toast.error(
      outcome.status === "limit" ? t("thread.pinLimitReached") : t("thread.pinProfileError"),
    );
  };

  // Record the open in the viewer's «История» (once the id + viewer are known).
  useEffect(() => {
    if (!resolvedThreadId) return;
    registerThreadView(resolvedThreadId);
    if (user?.id) recordContentView("thread", resolvedThreadId);
  }, [resolvedThreadId, user?.id]);

  const handleNotInterested = useCallback(async () => {
    if (!resolvedThreadId) return;
    const ok = await submitNotInterested("thread", resolvedThreadId);
    if (!ok) {
      toast.error("Не удалось скрыть запись");
      return;
    }
    toast.success("Скрыто из рекомендаций");
    if (typeof window !== "undefined" && window.history.length > 1) {
      navigate(-1);
    } else {
      navigate("/feed", { replace: true });
    }
  }, [resolvedThreadId, navigate]);

  // Sync the visible post count with the loaded thread + live changes.
  useEffect(() => {
    if (typeof thread?.post_count === "number") setPostCount(thread.post_count);
  }, [thread?.post_count]);

  useEffect(() => {
    const checkAuth = async () => {
      const { data: { session } } = await api.auth.getSession();
      setUser(session?.user ?? null);
      if (session?.user) {
        const meta = await getCurrentUserMeta(session.user.id);
        setIsAdmin(meta.roles.includes("admin"));
        setCurrentUserUsername(meta.username);
        setCurrentUserColor(meta.color);
      }
    };
    checkAuth();

    const { data: { subscription } } = api.auth.onAuthStateChange(
      (_event, session) => {
        setUser(session?.user ?? null);
      }
    );
    return () => subscription.unsubscribe();
  }, []);

  // Load poll data + record a visit when the thread is loaded.
  useEffect(() => {
    if (!resolvedThreadId) return;

    const loadPollData = async () => {
      try {
        const token = (await api.auth.getSession()).data.session?.access_token;
        const headers = token ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } : undefined;

        const pollRes = await fetch(`/api/v1/polls?thread_id=eq.${resolvedThreadId}`);
        const pollResult = await pollRes.json();
        const poll = pollResult.data?.[0];

        if (poll) {
          let userVotes: string[] = [];
          if (user?.id && token) {
            const voteRes = await fetch(`/api/v1/poll_votes?poll_id=eq.${poll.id}&user_id=eq.${user.id}`, { headers });
            const voteResult = await voteRes.json();
            const userVote = voteResult.data?.[0];
            userVotes = userVote?.option_ids || [];
          }
          setPollData({ ...poll, user_votes: userVotes });
        }

        if (user && thread && token && !recordedVisits.has(thread.id)) {
          try {
            const hasCustomMessage = (thread as ThreadWithExtras).custom_message && (thread as ThreadWithExtras).custom_message.trim().length > 0;
            const visitRes = await fetch("/api/v1/thread_custom_message_visits", {
              method: "POST",
              headers,
              body: JSON.stringify({
                user_id: user.id,
                thread_id: thread.id,
                has_custom_message: hasCustomMessage,
              }),
            });
            if (visitRes.ok) recordedVisits.add(thread.id);
          } catch (error) {
            console.error("Thread visit tracking unavailable:", error);
          }
        }
      } catch (error) {
        console.error("Error loading poll data:", error);
      }
    };

    loadPollData();
  }, [thread, resolvedThreadId, user]);

  const toggleSubscription = async () => {
    if (!user) {
      toast.error(t("auth.needLogin"));
      return;
    }
    if (!resolvedThreadId) return;
    const queryKey = ["thread-subscription", resolvedThreadId, user.id] as const;
    try {
      if (isSubscribed) {
        const { error } = await api
          .from("thread_subscriptions")
          .delete()
          .eq("user_id", user.id)
          .eq("thread_id", resolvedThreadId);
        if (error) throw error;
        queryClient.setQueryData(queryKey, false);
        toast.success(t("thread.unsubscribed"));
      } else {
        const { error } = await api
          .from("thread_subscriptions")
          .insert({ user_id: user.id, thread_id: resolvedThreadId });
        if (error) throw error;
        queryClient.setQueryData(queryKey, true);
        toast.success(t("thread.subscribed"));
      }
    } catch (error) {
      console.error("Error toggling thread subscription:", error);
      toast.error("Не удалось изменить подписку");
    }
  };

  const authHeaders = async (): Promise<Record<string, string>> => {
    const { data: { session } } = await api.auth.getSession();
    return {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    };
  };

  const handleEditThread = async () => {
    if (!editContent.trim() || !resolvedThreadId) return;
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/v1/threads?id=eq.${resolvedThreadId}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ content: editContent.trim(), content_json: editContentJson }),
      });
      if (!res.ok) throw new Error("Не удалось сохранить изменения");
      toast.success(t("thread.postEdited"));
      setEditingThread(false);
      setEditContent("");
      setEditContentJson(null);
      queryClient.invalidateQueries({ queryKey: ["thread", threadId] });
      invalidateByPrefix("/api/v1/threads");
    } catch {
      toast.error(t("thread.postEditError"));
    }
  };

  const handleDeleteThread = async () => {
    if (!resolvedThreadId) return;
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/v1/threads?id=eq.${resolvedThreadId}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) throw new Error("Не удалось удалить запись");
      toast.success(t("thread.threadDeleted"));
      invalidateByPrefix("/api/v1/threads");
      invalidateByPrefix("/api/v1/boards");
      invalidateByPrefix("/api/v1/feed");
      // The pin row cascades away with the thread — drop the cached pin list so
      // a profile's «Закреплённые темы» block stops showing the deleted thread.
      invalidateByPrefix("/api/v1/profile_pinned_threads");
      queryClient.invalidateQueries({ queryKey: ["profile-pinned-threads"] });
      queryClient.invalidateQueries({ queryKey: ["pinned-thread-ids"] });
      navigate(boardBasePath || "/", { replace: true });
    } catch {
      toast.error(t("thread.threadDeleteError"));
    }
  };

  // Hooks must run before the early returns below.
  const tx = thread as ThreadWithExtras | null;
  const attachments = useMemo(() => (tx ? ensureAttachmentIds(buildAttachments(tx)) : []), [tx]);
  // Inline media is the new presentation; when the document has no media nodes
  // (every legacy thread) the attachments fall back to the bottom gallery.
  const hasMediaNodes = useMemo(() => docHasMediaNodes(tx?.content_json), [tx?.content_json]);
  const inlineMedia = isFeatureEnabled("wallInlineMedia") && hasMediaNodes;
  const coverId = useMemo(() => getDocCover(tx?.content_json), [tx?.content_json]);
  const hiddenMediaIds = useMemo(
    () => (coverId && !coverId.placements.includes("inline") ? new Set([coverId.id]) : undefined),
    [coverId],
  );

  if (threadLoading) {
    return (
      <div className="bg-background flex items-center justify-center min-h-screen">
        <PentagramLoader size="lg" />
      </div>
    );
  }

  if (threadError || !thread) {
    return (
      <div className="bg-background flex items-center justify-center min-h-screen flex-col gap-4">
        <p className="text-muted-foreground text-lg">{t("thread.threadNotFound")}</p>
        <NavigationLink to="/" className="text-primary hover:underline text-sm">{t("thread.goHome")}</NavigationLink>
      </div>
    );
  }

  const canPost = user && (!thread.boards?.is_rules_board || isAdmin);
  const isOwner = user && thread.user_id === user.id;
  const authorName = tx.display_name || tx.username || t("common.anonymous");
  const authorAvatar = tx.avatar_url ? storageUrl("post-images", tx.avatar_url) || undefined : undefined;

  return (
    <>
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 p-3 sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => {
              if (window.history.length > 1) {
                navigate(-1);
              } else {
                navigate(threadPath, { replace: true });
              }
            }}
            className="inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t("common.back")}</span>
          </button>
          <div className="text-sm text-muted-foreground">
            {authorName ? `Тема @${tx.username || authorName}` : "Тема"}
          </div>
          {user && (
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleSubscription}
              aria-pressed={isSubscribed}
              title={isSubscribed ? "Не следить" : "Следить"}
              className={`ml-auto h-8 rounded-none border px-2.5 text-xs transition-colors ${
                isSubscribed
                  ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary"
                  : "border-border/70 bg-muted/45 text-foreground/80 hover:border-border hover:bg-muted/65 hover:text-foreground"
              }`}
            >
              {isSubscribed ? "Не следить" : "Следить"}
            </Button>
          )}
        </div>

        <PostStream>
          <PostCardShell>
            <PostCardHeader
              userId={thread.user_id}
              userPublicId={thread.user_public_id}
              username={tx.username || authorName}
              displayName={tx.display_name}
              emojiId={tx.nickname_emoji_id}
              isAnonymous={false}
              avatarUrl={authorAvatar}
              createdAt={thread.created_at}
              viewsCount={Number(tx.views_count ?? thread.views_count ?? 0)}
              trailing={
                <PostActionsMenu
                  targetType="thread"
                  targetId={thread.id}
                  reportLabel="Пожаловаться на запись"
                  reportTargetLabel="на запись"
                  triggerTitle="Меню записи"
                  onNotInterested={user ? () => void handleNotInterested() : undefined}
                >
                  <DropdownMenuItem
                    onClick={() => navigate(`/votes/thread/${thread.id}`)}
                    className="cursor-pointer px-3 py-2 hover:bg-primary/15 hover:text-primary focus:bg-primary/15 focus:text-primary"
                    title="Голоса"
                  >
                    <VotePairIcon className="mr-3 h-4 w-4" />
                    Голоса
                  </DropdownMenuItem>
                  {isOwner && (
                    <>
                      <DropdownMenuItem
                        onClick={() => {
                          setEditingThread(true);
                          setEditContent(tx.content);
                          setEditContentJson(tx.content_json ?? null);
                        }}
                        className="cursor-pointer px-3 py-2 hover:bg-primary/15 hover:text-primary focus:bg-primary/15 focus:text-primary"
                        title="Изменить запись"
                      >
                        <Edit3 className="mr-3 h-4 w-4" />
                        Изменить запись
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={handleDeleteThread}
                        className="cursor-pointer px-3 py-2 text-destructive hover:bg-destructive/15 hover:text-destructive focus:bg-destructive/15 focus:text-destructive"
                        title="Удалить запись"
                      >
                        <Trash2 className="mr-3 h-4 w-4" />
                        Удалить запись
                      </DropdownMenuItem>
                    </>
                  )}
                  {user && (
                    <DropdownMenuItem
                      onClick={handleToggleThreadPin}
                      disabled={pinnedLimitReached}
                      className="cursor-pointer px-3 py-2 hover:bg-primary/15 hover:text-primary focus:bg-primary/15 focus:text-primary disabled:cursor-not-allowed disabled:text-muted-foreground disabled:hover:bg-transparent"
                      title={
                        pinnedLimitReached
                          ? t("thread.pinLimitReached")
                          : isThreadPinned
                            ? t("thread.unpinFromProfile")
                            : t("thread.pinToProfile")
                      }
                    >
                      {isThreadPinned ? (
                        <PinOff className="mr-3 h-4 w-4" />
                      ) : (
                        <Pin className="mr-3 h-4 w-4" />
                      )}
                      {isThreadPinned ? t("thread.unpinFromProfile") : t("thread.pinToProfile")}
                    </DropdownMenuItem>
                  )}
                </PostActionsMenu>
              }
            />

            {/* Title */}
            <h1 className="break-words text-[17px] font-semibold leading-[1.35] tracking-[-0.01em] sm:text-[19px]">{thread.title}</h1>

            {/* Legacy tags / ephemeral */}
            {tx.tags && (
              <div className="flex flex-wrap gap-1.5">
                {tx.ephemeral_type && (
                  <span className="inline-block px-2 py-0.5 text-xs bg-orange-500/10 text-orange-700 rounded-full border border-orange-500/20">
                    {tx.ephemeral_type === "time"
                      ? t("thread.ephemeralHours", { count: tx.ephemeral_value })
                      : t("thread.ephemeralPosts", { count: tx.ephemeral_value })}
                  </span>
                )}
                {tx.tags.content && (
                  <span className="inline-block px-2 py-0.5 text-xs bg-blue-500/10 text-blue-600 rounded-full border border-blue-500/20">
                    {getContentTagLabel(tx.tags.content)}
                  </span>
                )}
                {tx.tags.format && (
                  <span className="inline-block px-2 py-0.5 text-xs bg-green-500/10 text-green-600 rounded-full border border-green-500/20">
                    {getFormatTagLabel(tx.tags.format)}
                  </span>
                )}
                {tx.tags.atmosphere && (
                  <span className="inline-block px-2 py-0.5 text-xs bg-purple-500/10 text-purple-600 rounded-full border border-purple-500/20">
                    {getAtmosphereTagLabel(tx.tags.atmosphere)}
                  </span>
                )}
                {tx.tags.flag === "night" && (
                  <span className="inline-block px-2 py-0.5 text-xs bg-blue-500/10 text-blue-600 rounded-full border border-blue-500/20">
                    Ночной
                  </span>
                )}
              </div>
            )}

            {/* Content / edit */}
            {editingThread ? (
              <div className="space-y-2">
                <GomoRichEditor
                  contentJson={editContentJson}
                  legacyContent={editContent}
                  onChange={({ json, text }) => {
                    setEditContentJson(json);
                    setEditContent(text);
                  }}
                  onSubmit={handleEditThread}
                  placeholder={t("thread.messagePlaceholder")}
                  minHeightClassName="min-h-[120px]"
                />
                <div className="flex gap-2">
                  <Button onClick={handleEditThread} size="sm">{t("common.save")}</Button>
                  <Button
                    onClick={() => {
                      setEditingThread(false);
                      setEditContent("");
                      setEditContentJson(null);
                    }}
                    variant="outline"
                    size="sm"
                  >
                    Отмена
                  </Button>
                </div>
              </div>
            ) : (
              <MediaAttachmentsProvider
                value={{
                  attachments,
                  inlineMedia,
                  galleryKey: `thread-${thread.id}`,
                  hiddenMediaIds,
                  onImageClick: (items, idx) => {
                    setGalleryItems(items);
                    setGalleryIndex(idx);
                  },
                  autoPlayVideo: autoplayVideo,
                }}
              >
                {coverId?.placements.includes("top") && <PostCover attachmentId={coverId.id} />}
                <div className="break-words text-[15px] leading-[1.6]">
                  <ProcessedContent
                    content={thread.content}
                    contentJson={tx.content_json}
                    currentUserId={user?.id || null}
                    isAdmin={isAdmin}
                    currentUsername={currentUserUsername}
                    currentUserColor={currentUserColor}
                    postAuthorId={thread.user_id}
                    postAuthorPublicId={thread.user_public_id}
                    authorUsername={tx.username}
                  />
                </div>

                {/* Attachments — legacy bottom gallery. With inline media on the
                    photos already live inside the document (including spoilers). */}
                {attachments.length > 0 && !inlineMedia && (
                  <WallAttachments
                    attachments={attachments}
                    galleryKey={`thread-${thread.id}`}
                    onImageClick={(items, idx) => {
                      setGalleryItems(items);
                      setGalleryIndex(idx);
                    }}
                    autoPlayVideo={autoplayVideo}
                  />
                )}
              </MediaAttachmentsProvider>
            )}

            {/* Poll */}
            {pollData && (
              <Poll
                poll={pollData}
                threadId={resolvedThreadId}
                currentUserId={user?.id || null}
                isPageLoading={false}
              />
            )}

            <PostReactions
              kind="thread"
              targetId={resolvedThreadId}
              currentUserId={user?.id || null}
              postAuthorId={thread.user_id}
              className="pt-1"
            />

            <PostCardActions>
              <ActionButton
                minimal
                icon={<MessageCircle className="h-4 w-4" />}
                label="Ответы"
                count={postCount}
                onClick={() => {
                  document.querySelector("[data-thread-comments]")?.scrollIntoView({ block: "start" });
                }}
              />
              <ActionButton
                minimal
                icon={<Share2 className="h-4 w-4" />}
                label={t("share.title")}
                showLabel={false}
                title={t("share.title")}
                disabled={!user}
                onClick={() => setShareOpen(true)}
              />
              {user && <FavoriteButton itemType="thread" itemId={thread.id} />}
              <div className="ml-auto">
                <VoteButtons
                  targetId={thread.id}
                  kind="thread"
                  currentUserId={user?.id || null}
                  size="detail"
                />
              </div>
            </PostCardActions>

            <div data-thread-comments className="border-t border-border/60 pt-4">
              <ThreadCommentTree
                threadId={resolvedThreadId}
                currentUserId={canPost ? user?.id ?? null : null}
                onPostCountChange={(delta) => setPostCount((prev) => Math.max(0, prev + delta))}
              />
            </div>
          </PostCardShell>
        </PostStream>
      </main>

      {/* Attachment lightbox */}
      {!!galleryItems && (
        <Lightbox
          items={galleryItems}
          initialIndex={galleryIndex}
          onClose={() => setGalleryItems(null)}
        />
      )}

      <ShareSheet
        open={shareOpen}
        onOpenChange={setShareOpen}
        target={{ type: "thread", id: thread.id }}
        url={`${window.location.origin}${slug ? `${threadPath}/thread/${entityParam(thread)}` : `/thread/${entityParam(thread)}`}`}
        title={thread.title || "Запись"}
      />
    </>
  );
};

export default Thread;
