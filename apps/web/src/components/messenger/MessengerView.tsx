import { useEffect, useLayoutEffect, useRef, useCallback, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { useMessengerConnection } from "@/hooks/useMessengerConnection";
import { useSearchParams } from "react-router-dom";
import { useMessengerStore, selectSelectedConversation } from "@/stores/messengerStore";
import { toast } from "sonner";
import { messengerWs } from "@/services/messengerWebSocket";
import { eventManager } from "@/services/eventManager";
import { useMessengerPresence } from "@/hooks/useMessengerPresence";
import { useSwipeBackToClose } from "@/hooks/useSwipeBackToClose";
import { MessengerErrorBoundary } from "./ErrorBoundary";
import { ConversationList } from "./ConversationList";
import { ChatView } from "./ChatView";
import type { GomoRichEditorHandle } from "@/components/GomoRichEditor";
import "./messenger.css";
import "./chatFeatures.css";

const SIDEBAR_DEFAULT_WIDTH = 320;
const SIDEBAR_MIN_WIDTH = 220;
const SIDEBAR_MAX_WIDTH = 460;
const SIDEBAR_COLLAPSED_WIDTH = 76;
const SIDEBAR_COLLAPSE_THRESHOLD = 180;
const SIDEBAR_EXPAND_THRESHOLD = 220;
const SIDEBAR_WIDTH_STORAGE_KEY = "gomo6:messenger-sidebar-width";

function getInitialSidebarWidth() {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT_WIDTH;
  try {
    const stored = Number(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
    return Number.isFinite(stored) && stored >= SIDEBAR_COLLAPSED_WIDTH && stored <= SIDEBAR_MAX_WIDTH
      ? stored
      : SIDEBAR_DEFAULT_WIDTH;
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

function saveSidebarWidth(width: number) {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Storage can be unavailable in private browsing or restricted contexts.
  }
}

export const MessengerView = () => {
  const [searchParams, setSearchParams] = useSearchParams();

  // Store
  const init = useMessengerStore((s) => s.init);
  const isInitialLoading = useMessengerStore((s) => s.isInitialLoading);
  const selectConversation = useMessengerStore((s) => s.selectConversation);
  const selectedConversationId = useMessengerStore((s) => s.selectedConversationId);
  const createConversation = useMessengerStore((s) => s.createConversation);
  const typingUsers = useMessengerStore((s) => s.typingUsers);
  const error = useMessengerStore((s) => s.error);
  const setError = useMessengerStore((s) => s.setError);

  // Refs
  const composerRef = useRef<GomoRichEditorHandle | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const handledBotStartRef = useRef<string | null>(null);

  // Mobile. Read the media query synchronously: starting at `false` made the
  // first frame render the desktop layout (chat panel open) on a phone, and
  // when the effect flipped it the panel animated its close over the list.
  const [isMobile, setIsMobile] = useState(() => (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 980px)").matches
      : false
  ));
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(getInitialSidebarWidth);
  const sidebarWidthRef = useRef(sidebarWidth);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const resizeRafRef = useRef(0);

  const sidebarCollapsed = !isMobile && sidebarWidth === SIDEBAR_COLLAPSED_WIDTH;

  const conversation = useMessengerStore(selectSelectedConversation);
  const connection = useMessengerConnection();
  const conversations = useMessengerStore((s) => s.conversations);
  const showMobileChat = Boolean(conversation) && (!isMobile || !sidebarOpen);

  // ChatIcon (always in header) manages store init + WS connect lifecycle.
  // Here we just ensure store is initialized (idempotent if already done)
  // and WS is connected. No disconnect — ChatIcon stays alive across page navs.
  useEffect(() => {
    init();
    messengerWs.connect(); // registers handlers on shared wsService
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Transient messenger errors are a toast, not a banner: a failed action must
  // not push the conversation list or the messages down. The store keeps one
  // error slot, so the toast is consumed and cleared immediately.
  useEffect(() => {
    if (!error) return;
    toast.error(error);
    setError(null);
  }, [error, setError]);

  // Live presence for 1:1 conversation partners (sidebar dots + chat header).
  // Subscribes to their presence rooms and feeds snapshots/deltas into the
  // messenger store.
  useMessengerPresence();

  // ── URL sync ──────────────────────────────────────────────────────────
  // Layout effect: the route decides what is open before the first paint. A
  // bare `/messages` (opening the messenger from a profile / bottom nav) must
  // clear the conversation the store still holds from the previous visit so
  // the chat panel never flashes and animates its close over the chat list.
  useLayoutEffect(() => {
    if (isInitialLoading) return;
    const reqConv = searchParams.get("conversation");
    const targetUser = searchParams.get("user");
    const current = useMessengerStore.getState().selectedConversationId;
    if (reqConv) {
      // Header-search navigation can change the query while /messages is
      // already mounted. Only reload when the selection actually changed
      // (handleSelectConversation sets both the store and the URL together).
      if (current !== reqConv) {
        selectConversation(reqConv);
      }
      // A deep link / search-opened chat must land ON that chat on mobile too.
      // The panel only slides in while the sidebar is closed, and the sidebar
      // starts open — so a `?conversation=` URL used to show the list (push
      // notifications and shared chat links looked broken).
      setSidebarOpen(false);
    } else if (targetUser && targetUser !== "null") {
      // Starting a chat from a profile: drop the stale selection first so the
      // old conversation is not shown while the target chat is being created.
      if (current !== null) selectConversation(null);
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      handleStartChat(targetUser);
    } else {
      if (current !== null) selectConversation(null);
      setSidebarOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isInitialLoading, searchParams]);

  // Deep link for bots: ?start=<payload> opens the chat and sends /start once.
  useEffect(() => {
    const start = searchParams.get("start");
    if (!start || !conversation) return;
    if (!conversation.other_username?.endsWith("bot")) return;
    const key = `${conversation.id}:${start}`;
    if (handledBotStartRef.current === key) return;
    handledBotStartRef.current = key;
    const payload = start.trim().slice(0, 64);
    const text = payload ? `/start ${payload}` : "/start";
    const clientId = `s${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    void useMessengerStore.getState().sendMessage(text, clientId).catch(() => {});
    const next = new URLSearchParams(searchParams);
    next.delete("start");
    setSearchParams(next, { replace: true });
  }, [conversation, searchParams, setSearchParams]);

  // A conversation that vanished (deleted bot/account, left group, removed
  // from chat) must not stay as a dead ?conversation= deep link.
  useEffect(() => {
    if (isInitialLoading) return;
    const reqConv = searchParams.get("conversation");
    if (!reqConv || conversations.length === 0) return;
    if (conversations.some((c) => c.id === reqConv)) return;
    setSearchParams({}, { replace: true });
  }, [conversations, isInitialLoading, searchParams, setSearchParams]);

  // ── WS subscription ───────────────────────────────────────────────────
  useEffect(() => {
    if (!selectedConversationId) return;
    eventManager.subscribeConversation(selectedConversationId);
    return () => {
      messengerWs.stopTyping(selectedConversationId);
      eventManager.unsubscribeConversation(selectedConversationId);
    };
  }, [selectedConversationId]);

  // If the realtime socket is down (blocked by a proxy/network), keep the
  // open chat usable with a bounded REST delta poll instead of showing an
  // endless "connecting" state. Only runs while disconnected.
  useEffect(() => {
    if (connection === "connected") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    let stopped = false;
    const poll = async () => {
      if (stopped || document.visibilityState === "hidden") return;
      try {
        const store = useMessengerStore.getState();
        await store.loadConversations({ force: true });
        const selected = useMessengerStore.getState().selectedConversationId;
        if (selected) await useMessengerStore.getState().syncMessages(selected);
      } catch {
        // Best effort: the next tick retries.
      }
    };
    const timer = window.setInterval(() => void poll(), 5000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    void poll();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [connection]);

  // ── Mobile detection ──────────────────────────────────────────────────
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 980px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // ── Hide AppLayout header on mobile when chat is open ─────────────────
  useEffect(() => {
    if (!isMobile) return;
    if (showMobileChat) {
      document.body.classList.add("messenger-mobile-chat-active");
    } else {
      document.body.classList.remove("messenger-mobile-chat-active");
    }
    window.dispatchEvent(new CustomEvent("gomo6:messenger-mobile-chat"));
    return () => {
      if (showMobileChat) {
        document.body.classList.remove("messenger-mobile-chat-active");
        window.dispatchEvent(new CustomEvent("gomo6:messenger-mobile-chat"));
      }
    };
  }, [isMobile, showMobileChat]);

  // ── Sidebar resize ─────────────────────────────────────────────────────
  const updateSidebarWidth = useCallback((width: number) => {
    sidebarWidthRef.current = width;
    setSidebarWidth(width);
    saveSidebarWidth(width);
  }, []);

  const handleSidebarResizeStart = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isMobile) return;
    event.preventDefault();

    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const wasCollapsed = startWidth === SIDEBAR_COLLAPSED_WIDTH;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const targetWidth = startWidth + moveEvent.clientX - startX;
      const nextWidth = wasCollapsed
        ? targetWidth > SIDEBAR_EXPAND_THRESHOLD
          ? Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, targetWidth))
          : SIDEBAR_COLLAPSED_WIDTH
        : targetWidth <= SIDEBAR_COLLAPSE_THRESHOLD
          ? SIDEBAR_COLLAPSED_WIDTH
          : Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, targetWidth));
      sidebarWidthRef.current = nextWidth;
      // One commit per frame: mousemove fires faster than the display and
      // every commit re-renders the whole messenger.
      if (resizeRafRef.current) return;
      resizeRafRef.current = requestAnimationFrame(() => {
        resizeRafRef.current = 0;
        setSidebarWidth(sidebarWidthRef.current);
      });
    };

    let cleanup = () => undefined;
    const handleMouseUp = () => {
      if (resizeRafRef.current) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = 0;
        setSidebarWidth(sidebarWidthRef.current);
      }
      cleanup();
      resizeCleanupRef.current = null;
      saveSidebarWidth(sidebarWidthRef.current);
    };
    cleanup = () => {
      if (resizeRafRef.current) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = 0;
      }
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    // Keep the drag smooth even when the pointer crosses images or text.
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = cleanup;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  }, [isMobile, sidebarWidth]);

  const handleSidebarResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isMobile) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();

    if (event.key === "ArrowLeft") {
      updateSidebarWidth(SIDEBAR_COLLAPSED_WIDTH);
    } else if (sidebarCollapsed) {
      updateSidebarWidth(SIDEBAR_MIN_WIDTH);
    } else {
      updateSidebarWidth(Math.min(SIDEBAR_MAX_WIDTH, sidebarWidth + 16));
    }
  }, [isMobile, sidebarCollapsed, sidebarWidth, updateSidebarWidth]);

  // Avoid retaining document styles/listeners if the view disappears mid-drag.
  useEffect(() => () => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
  }, []);

  // ── Handlers ──────────────────────────────────────────────────────────
  const handleStartChat = useCallback(async (userId: string) => {
    const convId = await createConversation(userId);
    if (convId) {
      const start = searchParams.get("start");
      const startapp = searchParams.get("startapp");
      const params: Record<string, string> = { conversation: convId, user: userId };
      if (start) params.start = start;
      if (startapp) params.startapp = startapp;
      setSearchParams(params, { replace: true });
      selectConversation(convId);
      setSidebarOpen(false);
    }
  }, [createConversation, searchParams, setSearchParams, selectConversation]);

  const handleSelectConversation = useCallback((id: string) => {
    selectConversation(id);
    setSidebarOpen(false);
    const conv = useMessengerStore.getState().conversations.find((c) => c.id === id);
    if (conv) {
      const params: Record<string, string> = { conversation: id };
      if (conv.other_user_id) params.user = conv.other_user_id;
      setSearchParams(params, { replace: true });
    }
  }, [selectConversation, setSearchParams]);

  // The chat-list Web App button opens the bot chat and immediately launches
  // the bot's menu Mini App (ChatView handles the `openapp` token).
  const handleOpenListBotWebApp = useCallback((conv: { id: string; other_user_id?: string | null }) => {
    selectConversation(conv.id);
    setSidebarOpen(false);
    const params: Record<string, string> = {
      conversation: conv.id,
      openapp: String(Date.now()),
    };
    if (conv.other_user_id) params.user = conv.other_user_id;
    setSearchParams(params, { replace: true });
  }, [selectConversation, setSearchParams]);

  const handleTyping = useCallback((isTyping: boolean) => {
    if (!selectedConversationId) return;
    messengerWs.sendTyping(selectedConversationId, isTyping);
  }, [selectedConversationId]);

  const finishBack = useCallback(() => {
    setSidebarOpen(true);
    selectConversation(null);
    setSearchParams({}, { replace: true });
  }, [selectConversation, setSearchParams]);

  // ── Mobile swipe-right-to-go-back ───────────────────────────────────────
  // The chat panel slides with the finger over the conversation list; on
  // release past the threshold (or a fast flick) it glides fully off and
  // leaves the chat. Works even while the soft keyboard is up: committing the
  // swipe blurs the composer so the keyboard dismisses and the gesture goes
  // through. Desktop never drags. The stylesheet transition owns open/close
  // (compositor-only, no Spring RAF loop); see `useSwipeBackToClose` for the
  // drag hand-off.
  const {
    panelRef: chatPanelRef,
    isBackDragging,
    close: closeChatPanel,
  } = useSwipeBackToClose({
    enabled: isMobile,
    open: showMobileChat,
    onBack: finishBack,
  });

  // Keep the conversation mounted while the panel leaves. Both the swipe hook
  // and this handler wait for the CSS slide to finish before clearing the
  // selection, so MessageList is not unmounted mid-animation.
  const requestBack = useCallback(() => {
    const mobileNow = window.matchMedia("(max-width: 980px)").matches;
    if (!mobileNow) {
      finishBack();
      return;
    }
    closeChatPanel();
  }, [finishBack, closeChatPanel]);

  // While the panel is sliding, drop the expensive backdrop-filter layers
  // inside the chat (header/composer melt) and swap in a flat tint. The
  // blurred strips are only ~60px tall, but re-blurring them over a moving
  // full-screen surface every frame is what turned the push into 20fps on
  // slower compositors. Written as a data attribute (not React state) so the
  // animation start costs no extra render.
  const prevShowMobileChatRef = useRef(showMobileChat);
  useLayoutEffect(() => {
    if (prevShowMobileChatRef.current === showMobileChat) return;
    prevShowMobileChatRef.current = showMobileChat;
    // Closing is animated by useSwipeBackToClose while the store still holds
    // the conversation; it owns its own sliding flag. Here we only mark the
    // open push (the class flips on this commit).
    if (!showMobileChat) return;
    if (!window.matchMedia("(max-width: 980px)").matches) return;
    const shell = shellRef.current;
    if (!shell) return;
    shell.dataset.chatSliding = "true";
    const timer = window.setTimeout(() => {
      delete shell.dataset.chatSliding;
    }, 260);
    return () => {
      window.clearTimeout(timer);
      delete shell.dataset.chatSliding;
    };
  }, [showMobileChat]);

  // Get typing user for this conversation (scoped to the chat, so a stale
  // entry from another chat or our own echo never leaks into the header).
  const meId = useMessengerStore((s) => s.me?.id ?? null);
  const typingUsername = conversation
    ? Object.values(typingUsers).find((t) => {
        if (!t.is_typing) return false;
        if (meId && t.user_id === meId) return false;
        if (t.conversation_id && t.conversation_id !== conversation.id) return false;
        if (conversation.is_group) return t.conversation_id === conversation.id;
        return t.user_id === conversation.other_user_id;
      })?.username ?? null
    : null;

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <MessengerErrorBoundary>
      <div className="messenger-app">
        <div
          ref={shellRef}
          className={`messenger-shell ${showMobileChat ? "mobile-chat-open" : ""}`}
          style={!isMobile ? { gridTemplateColumns: `${sidebarWidth}px minmax(0, 1fr)` } : undefined}
        >
          <aside
            className={`sidebar-panel ${sidebarOpen ? "is-open" : ""}${sidebarCollapsed ? " is-collapsed" : ""}`}
          >
            <div
              className="sidebar-depth-scrim"
              aria-hidden="true"
            />
            <ConversationList
              onStartChat={handleStartChat}
              onSelectConversation={handleSelectConversation}
              onOpenBotWebApp={handleOpenListBotWebApp}
              targetUserId={searchParams.get("user")}
              isCollapsed={sidebarCollapsed}
            />
            {!isMobile && (
              /* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
              <div
                className="sidebar-resizer"
                role="separator"
                aria-label="Изменить ширину списка диалогов"
                aria-orientation="vertical"
                aria-valuenow={sidebarWidth}
                aria-valuemin={SIDEBAR_COLLAPSED_WIDTH}
                aria-valuemax={SIDEBAR_MAX_WIDTH}
                tabIndex={0}
                onMouseDown={handleSidebarResizeStart}
                onKeyDown={handleSidebarResizeKeyDown}
              />
              /* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
            )}
          </aside>

          <section
            ref={chatPanelRef}
            className={`chat-panel${showMobileChat ? " is-open" : ""}${!conversation ? " is-empty" : ""}${isBackDragging ? " is-back-dragging" : ""}`}
          >
            <ChatView
              onBack={requestBack}
              composerRef={composerRef}
              typingUsername={typingUsername}
              onTyping={handleTyping}
            />
          </section>
        </div>
      </div>
    </MessengerErrorBoundary>
  );
};
