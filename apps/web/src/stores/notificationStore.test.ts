import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, waitFor } from '@testing-library/react';
import { useNotificationStore } from './notificationStore';

vi.mock('@/integrations/api/client', () => ({
  apiClient: {
    getNotifications: vi.fn().mockResolvedValue({ data: [], has_more: false }),
    getUnreadNotificationsCount: vi.fn().mockResolvedValue({ data: { unread_count: 0 } }),
    markNotificationAsRead: vi.fn().mockResolvedValue({}),
    markAllNotificationsAsRead: vi.fn().mockResolvedValue({}),
  },
}));

const wsHandlers: Record<string, Set<(m: { type?: string; data?: unknown }) => void>> = {};
vi.mock('@/services/websocket', () => ({
  wsService: {
    subscribeToNotifications: vi.fn(),
    unsubscribe: vi.fn(),
    on: (type: string, handler: (m: { type?: string; data?: unknown }) => void) => {
      (wsHandlers[type] ??= new Set()).add(handler);
      return () => {
        wsHandlers[type]?.delete(handler);
      };
    },
    connected: false,
  },
}));

function emitWs(type: string, data: unknown) {
  wsHandlers[type]?.forEach((handler) => handler({ type, data }));
}

const notif = (id: string, is_read = false) => ({
  id,
  is_read,
  type: 'test',
  created_at: new Date().toISOString(),
  user_id: 'u1',
  title: 'test',
  message: 'test',
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('notificationStore', () => {
  beforeEach(async () => {
    useNotificationStore.getState().cleanup();
    vi.clearAllMocks();
    const { apiClient } = await import('@/integrations/api/client');
    vi.mocked(apiClient.getNotifications).mockReset().mockResolvedValue({ data: [], has_more: false } as never);
    vi.mocked(apiClient.getUnreadNotificationsCount).mockReset().mockResolvedValue({ data: { unread_count: 0 } } as never);
    vi.mocked(apiClient.markNotificationAsRead).mockReset().mockResolvedValue({} as never);
    vi.mocked(apiClient.markAllNotificationsAsRead).mockReset().mockResolvedValue({} as never);
  });

  it('has correct initial state', () => {
    const state = useNotificationStore.getState();
    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);
    expect(state.hasMore).toBe(true);
    expect(state.offset).toBe(0);
    expect(state.initialized).toBe(false);
  });

  it('markAsRead updates notification and decrements count', () => {
    const store = useNotificationStore;
    store.setState({
      notifications: [
        { id: 'n1', is_read: false, type: 'test', created_at: new Date().toISOString(), user_id: 'u1', title: 'test', message: 'test' },
        { id: 'n2', is_read: true, type: 'test', created_at: new Date().toISOString(), user_id: 'u1', title: 'test2', message: 'test2' },
      ],
      unreadCount: 1,
    });

    act(() => {
      store.getState().markAsRead('n1');
    });

    const state = store.getState();
    expect(state.notifications.find((n) => n.id === 'n1')?.is_read).toBe(true);
    expect(state.unreadCount).toBe(0);
  });

  it('markAsRead does nothing for already-read notification', () => {
    const store = useNotificationStore;
    store.setState({
      notifications: [
        { id: 'n1', is_read: true, type: 'test', created_at: new Date().toISOString(), user_id: 'u1', title: 'test', message: 'test' },
      ],
      unreadCount: 0,
    });

    act(() => {
      store.getState().markAsRead('n1');
    });

    expect(store.getState().unreadCount).toBe(0);
  });

  it('markAllAsRead marks all as read', () => {
    const store = useNotificationStore;
    store.setState({
      notifications: [
        { id: 'n1', is_read: false, type: 'test', created_at: new Date().toISOString(), user_id: 'u1', title: 'test1', message: 'test1' },
        { id: 'n2', is_read: false, type: 'test', created_at: new Date().toISOString(), user_id: 'u1', title: 'test2', message: 'test2' },
      ],
      unreadCount: 2,
    });

    act(() => {
      store.getState().markAllAsRead();
    });

    const state = store.getState();
    expect(state.notifications.every((n) => n.is_read)).toBe(true);
    expect(state.unreadCount).toBe(0);
  });

  it('cleanup resets all state', () => {
    const store = useNotificationStore;
    store.setState({
      notifications: [{ id: 'n1', is_read: false, type: 'test', created_at: new Date().toISOString(), user_id: 'u1', title: 'test', message: 'test' }],
      unreadCount: 5,
      initialized: true,
      offset: 10,
      hasMore: false,
    });

    act(() => {
      store.getState().cleanup();
    });

    const state = store.getState();
    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);
    expect(state.initialized).toBe(false);
    expect(state.offset).toBe(0);
    expect(state.hasMore).toBe(true);
  });

  it('fetchMore does nothing when hasMore is false', async () => {
    const store = useNotificationStore;
    store.setState({ hasMore: false, isLoadingMore: false });

    await act(async () => {
      await store.getState().fetchMore();
    });

    expect(store.getState().isLoadingMore).toBe(false);
  });

  it('fetchMore does nothing when isLoadingMore is true', async () => {
    const store = useNotificationStore;
    store.setState({ hasMore: true, isLoadingMore: true });

    await act(async () => {
      await store.getState().fetchMore();
    });

    expect(store.getState().isLoadingMore).toBe(true);
  });

  it('racing init() calls fetch the badge and first page once', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;

    await act(async () => {
      await Promise.all([store.getState().init('u1'), store.getState().init('u1')]);
    });

    expect(vi.mocked(apiClient.getUnreadNotificationsCount)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiClient.getNotifications)).toHaveBeenCalledTimes(1);
  });

  it('fetchUnreadCount reuses a fresh badge instead of refetching', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;

    await act(async () => {
      await store.getState().fetchUnreadCount();
      await store.getState().fetchUnreadCount();
    });

    expect(vi.mocked(apiClient.getUnreadNotificationsCount)).toHaveBeenCalledTimes(1);

    await act(async () => {
      await store.getState().fetchUnreadCount(true);
    });

    expect(vi.mocked(apiClient.getUnreadNotificationsCount)).toHaveBeenCalledTimes(2);
  });

  it('markAsRead rollback keeps notifications delivered over WS while the request was in flight', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;
    const pending = deferred<unknown>();
    vi.mocked(apiClient.getNotifications).mockReturnValue(new Promise(() => {}) as never);
    vi.mocked(apiClient.getUnreadNotificationsCount).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiClient.markNotificationAsRead).mockReturnValueOnce(pending.promise as never);
    store.getState().init('u1');
    store.setState({ notifications: [notif('n1')], unreadCount: 1 });

    act(() => {
      store.getState().markAsRead('n1');
    });
    expect(store.getState().unreadCount).toBe(0);

    act(() => {
      emitWs('new_notification', notif('n2'));
    });
    expect(store.getState().notifications.map((n) => n.id)).toEqual(['n2', 'n1']);
    expect(store.getState().unreadCount).toBe(1);

    await act(async () => {
      pending.reject(new Error('network'));
      await Promise.resolve();
    });

    const state = store.getState();
    expect(state.notifications.map((n) => n.id)).toEqual(expect.arrayContaining(['n1', 'n2']));
    expect(state.notifications.find((n) => n.id === 'n1')?.is_read).toBe(false);
    expect(state.notifications.find((n) => n.id === 'n2')?.is_read).toBe(false);
    expect(state.unreadCount).toBe(2);
  });

  it('markAllAsRead rollback restores the unread state without erasing a new WS notification', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;
    const pending = deferred<unknown>();
    vi.mocked(apiClient.getNotifications).mockReturnValue(new Promise(() => {}) as never);
    vi.mocked(apiClient.getUnreadNotificationsCount).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiClient.markAllNotificationsAsRead).mockReturnValueOnce(pending.promise as never);
    store.getState().init('u1');
    store.setState({ notifications: [notif('n1'), notif('n2')], unreadCount: 2 });

    act(() => {
      store.getState().markAllAsRead();
    });
    expect(store.getState().unreadCount).toBe(0);

    act(() => {
      emitWs('new_notification', notif('n3'));
    });
    expect(store.getState().unreadCount).toBe(1);

    await act(async () => {
      pending.reject(new Error('network'));
      await Promise.resolve();
    });

    const state = store.getState();
    expect(state.notifications.find((n) => n.id === 'n1')?.is_read).toBe(false);
    expect(state.notifications.find((n) => n.id === 'n2')?.is_read).toBe(false);
    expect(state.notifications.find((n) => n.id === 'n3')?.is_read).toBe(false);
    expect(state.unreadCount).toBe(3);
  });

  it('ignores an in-flight first page from the previous session after cleanup', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;
    const oldPage = deferred<unknown>();
    vi.mocked(apiClient.getNotifications)
      .mockReturnValueOnce(oldPage.promise as never)
      .mockResolvedValueOnce({ data: [notif('new-user-row')], has_more: false } as never);

    const oldRequest = store.getState().fetchInitial();
    store.getState().cleanup();
    await store.getState().fetchInitial();
    expect(store.getState().notifications.map((n) => n.id)).toEqual(['new-user-row']);

    await act(async () => {
      oldPage.resolve({ data: [notif('old-user-row')], has_more: false });
      await oldRequest;
    });
    expect(store.getState().notifications.map((n) => n.id)).toEqual(['new-user-row']);
  });

  it('ignores an in-flight unread count from the previous session after cleanup', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;
    const oldCount = deferred<unknown>();
    vi.mocked(apiClient.getUnreadNotificationsCount)
      .mockReturnValueOnce(oldCount.promise as never)
      .mockResolvedValueOnce({ data: { unread_count: 5 } } as never);

    const oldRequest = store.getState().fetchUnreadCount(true);
    store.getState().cleanup();
    await store.getState().fetchUnreadCount(true);
    expect(store.getState().unreadCount).toBe(5);

    await act(async () => {
      oldCount.resolve({ data: { unread_count: 99 } });
      await oldRequest;
    });
    expect(store.getState().unreadCount).toBe(5);
  });

  it('does not apply a WS notification after cleanup', async () => {
    const store = useNotificationStore;
    store.getState().init('u1');
    store.getState().cleanup();
    act(() => {
      emitWs('new_notification', notif('late'));
    });
    expect(store.getState().notifications).toEqual([]);
    expect(store.getState().unreadCount).toBe(0);
  });

  it('does not roll back markAllAsRead into a new session after cleanup', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;
    const pending = deferred<unknown>();
    vi.mocked(apiClient.getNotifications).mockReturnValue(new Promise(() => {}) as never);
    vi.mocked(apiClient.getUnreadNotificationsCount).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiClient.markAllNotificationsAsRead).mockReturnValueOnce(pending.promise as never);
    store.getState().init('u1');
    store.setState({ notifications: [notif('old')], unreadCount: 1 });

    act(() => {
      store.getState().markAllAsRead();
    });
    store.getState().cleanup();
    store.setState({ notifications: [notif('fresh')], unreadCount: 1 });

    await act(async () => {
      pending.reject(new Error('network'));
      await Promise.resolve();
    });

    expect(store.getState().notifications.map((n) => n.id)).toEqual(['fresh']);
    expect(store.getState().notifications[0]?.is_read).toBe(false);
    expect(store.getState().unreadCount).toBe(1);
  });

  it('re-reads the badge instead of applying a count that raced a WS notification', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;
    const firstCount = deferred<unknown>();
    vi.mocked(apiClient.getNotifications).mockResolvedValue({ data: [], has_more: false } as never);
    vi.mocked(apiClient.getUnreadNotificationsCount)
      .mockReturnValueOnce(firstCount.promise as never)
      .mockResolvedValue({ data: { unread_count: 1 } } as never);

    act(() => {
      store.getState().init('u1');
    });
    act(() => {
      emitWs('new_notification', notif('n1'));
    });
    expect(store.getState().unreadCount).toBe(1);

    await act(async () => {
      firstCount.resolve({ data: { unread_count: 0 } });
      await Promise.resolve();
    });

    await waitFor(() => expect(store.getState().unreadCount).toBe(1));
    expect(vi.mocked(apiClient.getUnreadNotificationsCount).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('reconciles a double-counted WS notification with the server total', async () => {
    const { apiClient } = await import('@/integrations/api/client');
    const store = useNotificationStore;
    vi.mocked(apiClient.getNotifications).mockResolvedValue({ data: [], has_more: false } as never);
    vi.mocked(apiClient.getUnreadNotificationsCount).mockResolvedValue({ data: { unread_count: 1 } } as never);

    await act(async () => {
      store.getState().init('u1');
      await Promise.resolve();
    });
    await waitFor(() => expect(store.getState().unreadCount).toBe(1));

    act(() => {
      // Same notification the server count already included.
      emitWs('new_notification', notif('n1'));
    });
    expect(store.getState().unreadCount).toBe(2);

    await waitFor(() => expect(store.getState().unreadCount).toBe(1), { timeout: 1500 });
  });
});
