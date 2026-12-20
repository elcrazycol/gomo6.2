import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Bell } from "lucide-react";
import { useNotificationStore } from "@/stores/notificationStore";
import { HeaderIconButton } from "@/components/HeaderIconButton";
import { NotificationItem } from "@/components/NotificationItem";
import { UnreadBadge } from "@/components/UnreadBadge";
import { PentagramLoader } from "@/components/PentagramLoader";
import type { Notification } from "@/integrations/api/client";

/** Marks a notification read once its row has been visible inside the panel
 * (or viewport) for a moment — opening the preview is enough, no click needed. */
const SeenNotification = ({
  notification,
  scrollRootRef,
  onSeen,
  onOpen,
}: {
  notification: Notification;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  onSeen: (id: string) => void;
  onOpen: (id: string) => void;
}) => {
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (notification.is_read) return;
    const el = rowRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          if (!timer) timer = setTimeout(() => onSeen(notification.id), 700);
        } else if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      { root: scrollRootRef.current, threshold: 0.5 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [notification.id, notification.is_read, onSeen, scrollRootRef]);

  return (
    <div ref={rowRef}>
      <NotificationItem
        notification={notification}
        onOpen={() => {
          onOpen(notification.id);
        }}
      />
    </div>
  );
};

/**
 * The bell and its preview panel.
 *
 * Hover opens the panel; the cursor LEAVING the bell-or-panel zone closes it
 * after a short grace delay (the timer bridges the dead gap between the
 * button and the floating panel, and lets the mouse trip over the edge
 * without killing the panel). Outside click + Escape still close it too, so
 * keyboard and touch users are not stranded.
 */
export const NotificationBell = ({ userId }: { userId: string }) => {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // On the notifications page itself the preview is pointless — hovering the
  // bell there used to pop the mini panel over the very list it duplicates.
  const onNotificationsPage = pathname.startsWith("/notify");
  const [showCard, setShowCard] = useState(false);
  // Hover preview only makes sense with a fine pointer (mouse). On touch
  // devices the bell opens the same preview on tap (never a surprise full-page
  // jump); «Все →» inside the panel is the explicit route to the inbox.
  const [canHover, setCanHover] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelScheduledClose();
    closeTimerRef.current = setTimeout(() => setShowCard(false), 160);
  }, [cancelScheduledClose]);

  useEffect(() => cancelScheduledClose, [cancelScheduledClose]);

  const notifications = useNotificationStore((s) => s.notifications);
  const unreadCount = useNotificationStore((s) => s.unreadCount);
  const hasMore = useNotificationStore((s) => s.hasMore);
  const isLoadingMore = useNotificationStore((s) => s.isLoadingMore);
  const init = useNotificationStore((s) => s.init);
  const markAsRead = useNotificationStore((s) => s.markAsRead);
  const fetchMore = useNotificationStore((s) => s.fetchMore);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    const update = (e?: MediaQueryListEvent) => setCanHover(e ? e.matches : mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    init(userId);
  }, [userId, init]);

  // Landing on /notify must drop the panel even if it was open.
  useEffect(() => {
    if (onNotificationsPage) setShowCard(false);
  }, [onNotificationsPage]);

  useEffect(() => {
    if (!showCard) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setShowCard(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowCard(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showCard]);

  // Pull older notifications as the panel's list approaches the bottom.
  const listScrollContext = useRef({ hasMore, isLoadingMore, fetchMore });
  listScrollContext.current = { hasMore, isLoadingMore, fetchMore };
  const onListScroll = useCallback(() => {
    const { hasMore, isLoadingMore, fetchMore } = listScrollContext.current;
    const el = listRef.current;
    if (!el || !hasMore || isLoadingMore) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 96) void fetchMore();
  }, []);

  return (
    <div
      className="relative z-10"
      ref={rootRef}
      onMouseEnter={
        canHover && !onNotificationsPage
          ? () => { cancelScheduledClose(); setShowCard(true); }
          : undefined
      }
      onMouseLeave={canHover && !onNotificationsPage ? scheduleClose : undefined}
    >
      <HeaderIconButton
        label={t("nav.notifications")}
        active={onNotificationsPage || showCard}
        badge={<UnreadBadge count={unreadCount} />}
        onClick={() => {
          if (onNotificationsPage) return;
          if (canHover) {
            setShowCard(false);
            navigate("/notify");
          } else {
            setShowCard((open) => !open);
          }
        }}
      >
        <Bell className="h-4 w-4" />
      </HeaderIconButton>

      {!onNotificationsPage && showCard && (
        <div
          data-testid="notification-panel"
          className="fixed left-1/2 top-[calc(var(--app-header-height,60px)+8px)] z-50 w-[min(22rem,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-border bg-background text-foreground shadow-lg"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-border/60">
            <h3 className="font-bold">{t("nav.notifications")}</h3>
            <Link
              to="/notify"
              className="text-xs text-primary hover:underline"
              onClick={() => setShowCard(false)}
            >
              {t("notif.viewAll")}
            </Link>
          </div>

          {notifications.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">
              {t("notif.noNotifications")}
            </p>
          ) : (
            <div
              ref={listRef}
              onScroll={onListScroll}
              className="notif-scroll max-h-[min(45vh,17rem)] divide-y divide-border/60 overflow-y-auto overscroll-contain"
            >
              {notifications.map((notif) => (
                <SeenNotification
                  key={notif.id}
                  notification={notif}
                  scrollRootRef={listRef}
                  onSeen={markAsRead}
                  onOpen={(id) => {
                    if (!notif.is_read) markAsRead(id);
                    setShowCard(false);
                  }}
                />
              ))}

              {isLoadingMore && (
                <div className="flex justify-center py-3">
                  <PentagramLoader size="sm" />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
