import { create } from "zustand";
import { apiClient, type Notification } from "@/integrations/api/client";
import type { WebSocketMessage } from "@/services/websocket";
import { eventManager } from "@/services/eventManager";
import { invalidateByPrefix } from "@/integrations/api/queryCache";

type NotificationStore = {
  notifications: Notification[];
  unreadCount: number;
  hasMore: boolean;
  offset: number;
  isLoading: boolean;
  isLoadingMore: boolean;
  initialized: boolean;
  activeFilter: string | undefined;

  init: (userId: string) => void;
  fetchInitial: (isRead?: string) => Promise<void>;
  fetchMore: () => Promise<void>;
  resetAndFetch: (isRead?: string) => Promise<void>;
  fetchUnreadCount: (force?: boolean) => Promise<void>;
  /** Re-sync the badge and merge new notifications without clearing the list. */
  syncFromServer: (force?: boolean) => Promise<void>;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  cleanup: () => void;
};

const PAGE_SIZE = 20;

// Freshness window for the unread badge: WS pushes every increment
// immediately, so background re-reads only need to heal drift (missed socket
// events while offline). Anything inside the window is served from the store.
const UNREAD_COUNT_TTL_MS = 15_000;
let unreadCountInFlight: Promise<void> | null = null;
let unreadCountLoadedAt = 0;

// Session/generation guards: an async response from a logged-out account must
// never repopulate the next account's store.
let sessionGeneration = 0;
let listEpoch = 0;
let initialFetchSeq = 0;
let unreadMutationVersion = 0;
let unreadReconcileTimer: ReturnType<typeof setTimeout> | null = null;
let notificationHandlerOff: (() => void) | null = null;

function scheduleUnreadReconcile(get: () => NotificationStore): void {
  if (unreadReconcileTimer) clearTimeout(unreadReconcileTimer);
  unreadReconcileTimer = setTimeout(() => {
    unreadReconcileTimer = null;
    // Reconcile with the server: a WS increment can race an in-flight count
    // read and a grouped/old-row notification can land outside the loaded
    // window, so the authoritative total is fetched shortly after the burst.
    void get().fetchUnreadCount(true);
  }, 300);
}

export const useNotificationStore = create<NotificationStore>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  hasMore: true,
  offset: 0,
  isLoading: true,
  isLoadingMore: false,
  initialized: false,
  activeFilter: undefined,

  init: (userId: string) => {
    if (get().initialized) return;
    // Mark synchronously: with StrictMode (or two mounters racing) the second
    // init() must observe the first BEFORE its async work settles, otherwise
    // both fetch the badge and the first page.
    set({ initialized: true, isLoading: true, notifications: [], offset: 0, hasMore: true });

    // Ensure eventManager is initialized
    eventManager.init(userId);

    // Register WS handler for new notifications (replace any leftover handler
    // from a previous init that was not cleaned up explicitly).
    notificationHandlerOff?.();
    notificationHandlerOff = eventManager.on("new_notification", (message: WebSocketMessage) => {
      const notif = message.data as Notification;
      if (!notif || !notif.id) return;

      let unreadChanged = false;
      set((state) => {
        // A burst group is merged server-side and re-sent with the same id,
        // updated title/count and a bumped created_at. Replace it in place and
        // move it to the top instead of adding a duplicate row.
        const existing = state.notifications.find((n) => n.id === notif.id);
        const notifications = existing
          ? [notif, ...state.notifications.filter((n) => n.id !== notif.id)]
          : [notif, ...state.notifications];

        const update: Partial<NotificationStore> = { notifications };

        if (existing) {
          if (existing.is_read && !notif.is_read) {
            update.unreadCount = state.unreadCount + 1;
            unreadChanged = true;
          } else if (!existing.is_read && notif.is_read) {
            update.unreadCount = Math.max(0, state.unreadCount - 1);
            unreadChanged = true;
          }
        } else if (!notif.is_read) {
          update.unreadCount = state.unreadCount + 1;
          unreadChanged = true;
        }

        return update;
      });

      if (unreadChanged) {
        unreadMutationVersion += 1;
        scheduleUnreadReconcile(get);
      }

      if (
        notif.type === "award_granted" ||
        notif.type === "award_revoked" ||
        notif.type === "badge_granted" ||
        notif.type === "achievement_unlock"
      ) {
        // The trophy case is cached per user for 30s — drop the recipient's
        // awards/achievements entries at once, so the profile wall shows the
        // new badge (or its revoke) as soon as the user opens it instead of
        // after the TTL.
        if (notif.user_id) {
          invalidateByPrefix(`trophies:awards:${notif.user_id}`);
          invalidateByPrefix(`trophies:achievements:${notif.user_id}`);
        }
      }
    });

    // Register callback for EventManager count updates (reconnection recovery)
    eventManager.setNotificationCallbacks({
      onCountUpdate: (count: number) => {
        set({ unreadCount: count });
      },
    });

    // Fetch the unread badge independently of the messenger store's sync, so
    // the bell is correct even before the messenger initializes.
    void get().fetchUnreadCount();
    void get().fetchInitial().then(() => set({ isLoading: false }));
  },

  fetchInitial: async (isRead?: string) => {
    const generation = sessionGeneration;
    const epoch = listEpoch;
    const seq = ++initialFetchSeq;
    try {
      const params: { limit: number; offset: number; is_read?: string } = {
        limit: PAGE_SIZE,
        offset: 0,
      };
      if (isRead) params.is_read = isRead;

      const resp = await apiClient.getNotifications(params);
      if (generation !== sessionGeneration || epoch !== listEpoch || seq !== initialFetchSeq) {
        return;
      }
      const data = (resp.data as Notification[] | null) ?? [];

      set((state) => {
        if (generation !== sessionGeneration || epoch !== listEpoch || seq !== initialFetchSeq) {
          return {};
        }
        const existingIds = new Set(state.notifications.map((n) => n.id));
        const newItems = data.filter((n) => !existingIds.has(n.id));
        const merged = [...newItems, ...state.notifications].sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        return {
          notifications: merged,
          offset: data.length,
          hasMore: resp.has_more ?? data.length >= PAGE_SIZE,
          activeFilter: isRead,
        };
      });
    } catch {
      // Silent
    } finally {
      // Cleared even on failure so a page waiting on the first page never keeps
      // showing a skeleton. Only the newest request may clear the flag.
      if (generation === sessionGeneration && seq === initialFetchSeq) {
        set({ isLoading: false });
      }
    }
  },

  fetchMore: async () => {
    const { offset, hasMore, isLoadingMore, activeFilter } = get();
    if (isLoadingMore || !hasMore) return;

    const generation = sessionGeneration;
    const epoch = listEpoch;
    set({ isLoadingMore: true });

    try {
      const params: { limit: number; offset: number; is_read?: string } = { limit: PAGE_SIZE, offset };
      if (activeFilter) params.is_read = activeFilter;
      const resp = await apiClient.getNotifications(params);
      if (generation !== sessionGeneration || epoch !== listEpoch) return;
      if (get().activeFilter !== activeFilter) return;
      const data = (resp.data as Notification[] | null) ?? [];

      set((state) => {
        if (generation !== sessionGeneration || epoch !== listEpoch) return {};
        const existingIds = new Set(state.notifications.map((n) => n.id));
        const newItems = data.filter((n) => !existingIds.has(n.id));
        return {
          notifications: [...state.notifications, ...newItems],
          offset: state.offset + data.length,
          hasMore: resp.has_more ?? data.length >= PAGE_SIZE,
          isLoadingMore: false,
        };
      });
    } catch {
      if (generation === sessionGeneration && epoch === listEpoch) {
        set({ isLoadingMore: false });
      }
    }
  },

  resetAndFetch: async (isRead?: string) => {
    listEpoch += 1;
    // `isLoading` so a page that just cleared the list shows a skeleton rather
    // than flashing «нет уведомлений» until the first page lands.
    set({
      notifications: [],
      offset: 0,
      hasMore: true,
      activeFilter: isRead,
      isLoading: true,
      isLoadingMore: false,
    });
    await get().fetchInitial(isRead);
  },

  fetchUnreadCount: async (force?: boolean) => {
    if (unreadCountInFlight) return unreadCountInFlight;
    if (!force && Date.now() - unreadCountLoadedAt < UNREAD_COUNT_TTL_MS) return;
    const generation = sessionGeneration;
    const requestVersion = unreadMutationVersion;
    let retry = false;

    // Suspend before the first await so `unreadCountInFlight` is assigned
    // before the body can settle (even a synchronous mock rejection).
    const request = (async () => {
      await Promise.resolve();
      try {
        const resp = await apiClient.getUnreadNotificationsCount();
        if (generation !== sessionGeneration) return;
        if (requestVersion !== unreadMutationVersion) {
          // A WS notification or local read changed the count while this read
          // was in flight — applying a possibly pre-delta answer would lose
          // the change. Re-read once instead.
          retry = true;
          return;
        }
        if (resp.data) {
          const d = resp.data as { unread_count: number };
          set({ unreadCount: d.unread_count });
          unreadCountLoadedAt = Date.now();
        }
      } catch {
        // Silent
      } finally {
        if (unreadCountInFlight === request) unreadCountInFlight = null;
        if (retry && generation === sessionGeneration) {
          void get().fetchUnreadCount(true);
        }
      }
    })();
    unreadCountInFlight = request;
    return request;
  },

  syncFromServer: async (force = false) => {
    if (!get().initialized) return;
    if (force) unreadCountLoadedAt = 0;
    const generation = sessionGeneration;
    const epoch = listEpoch;
    const filter = get().activeFilter;

    const tasks: Promise<unknown>[] = [get().fetchUnreadCount(force)];

    // While the initial fetch is in flight it already owns the first page;
    // otherwise merge the freshest page in place without clearing the list.
    if (force || !get().isLoading || get().notifications.length > 0) {
      tasks.push(
        (async () => {
          try {
            const params: { limit: number; offset: number; is_read?: string } = {
              limit: PAGE_SIZE,
              offset: 0,
            };
            if (filter) params.is_read = filter;
            const resp = await apiClient.getNotifications(params);
            if (generation !== sessionGeneration || epoch !== listEpoch) return;
            if (get().activeFilter !== filter) return;
            const data = (resp.data as Notification[] | null) ?? [];
            set((state) => {
              if (generation !== sessionGeneration || epoch !== listEpoch) return {};
              if (state.activeFilter !== filter) return {};
              const existingIds = new Set(state.notifications.map((n) => n.id));
              const newCount = data.reduce(
                (count, item) => count + (existingIds.has(item.id) ? 0 : 1),
                0,
              );
              const topIds = new Set(data.map((n) => n.id));
              const merged = [
                ...data,
                ...state.notifications.filter((n) => !topIds.has(n.id)),
              ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
              const offset =
                state.notifications.length === 0
                  ? data.length
                  : newCount === 0
                    ? state.offset
                    : newCount < PAGE_SIZE
                      ? state.offset + newCount
                      : data.length;
              const hasMore =
                state.notifications.length === 0
                  ? (resp.has_more ?? data.length >= PAGE_SIZE)
                  : Boolean(resp.has_more) || state.hasMore;
              return { notifications: merged, offset, hasMore };
            });
          } catch {
            // Keep the painted list on a transient refresh failure.
          }
        })(),
      );
    }

    await Promise.allSettled(tasks);
  },

  markAsRead: (id: string) => {
    const target = get().notifications.find((n) => n.id === id && !n.is_read);
    if (!target) return;

    const generation = sessionGeneration;
    unreadMutationVersion += 1;
    set((state) => {
      const current = state.notifications.find((n) => n.id === id && !n.is_read);
      if (!current) return {};
      return {
        notifications: state.notifications.map((n) =>
          n.id === id ? { ...n, is_read: true } : n
        ),
        unreadCount: Math.max(0, state.unreadCount - 1),
      };
    });

    apiClient.markNotificationAsRead(id).catch(() => {
      if (generation !== sessionGeneration) return;
      // Revert only this row: notifications delivered over WS while the
      // request was in flight must stay in the list and keep their count.
      set((state) => {
        const row = state.notifications.find((n) => n.id === id);
        if (!row || !row.is_read) return {};
        unreadMutationVersion += 1;
        return {
          notifications: state.notifications.map((n) =>
            n.id === id ? { ...n, is_read: false } : n
          ),
          unreadCount: state.unreadCount + 1,
        };
      });
    });
  },

  markAllAsRead: () => {
    const generation = sessionGeneration;
    const prevCount = get().unreadCount;
    const unreadIds = new Set(
      get()
        .notifications.filter((n) => !n.is_read)
        .map((n) => n.id),
    );
    unreadMutationVersion += 1;

    set((state) => ({
      notifications: state.notifications.map((n) => ({ ...n, is_read: true })),
      unreadCount: 0,
    }));

    apiClient.markAllNotificationsAsRead().catch(() => {
      if (generation !== sessionGeneration) return;
      set((state) => {
        let restoredRows = 0;
        const notifications = state.notifications.map((n) => {
          if (unreadIds.has(n.id) && n.is_read) {
            restoredRows += 1;
            return { ...n, is_read: false };
          }
          return n;
        });
        if (restoredRows === 0 && prevCount === 0) return {};
        unreadMutationVersion += 1;
        // prevCount covers rows beyond the loaded window; newly arrived WS
        // notifications (state.unreadCount) stay unread on top of it.
        return {
          notifications,
          unreadCount: state.unreadCount + prevCount,
        };
      });
    });
  },

  cleanup: () => {
    sessionGeneration += 1;
    listEpoch += 1;
    initialFetchSeq += 1;
    if (unreadReconcileTimer) {
      clearTimeout(unreadReconcileTimer);
      unreadReconcileTimer = null;
    }
    if (notificationHandlerOff) {
      notificationHandlerOff();
      notificationHandlerOff = null;
    }
    unreadCountInFlight = null;
    unreadCountLoadedAt = 0;
    unreadMutationVersion = 0;
    set({
      notifications: [],
      unreadCount: 0,
      offset: 0,
      hasMore: true,
      isLoading: true,
      isLoadingMore: false,
      initialized: false,
      activeFilter: undefined,
    });
  },
}));
