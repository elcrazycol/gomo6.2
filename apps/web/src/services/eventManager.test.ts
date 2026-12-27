import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => {
  const wsHandlers: Record<string, Set<(msg: unknown) => void>> = {};
  return {
    wsHandlers,
    mockWsService: {
      connected: false,
      on: (type: string, handler: (msg: unknown) => void) => {
        (wsHandlers[type] ??= new Set()).add(handler);
        return () => {
          wsHandlers[type]?.delete(handler);
        };
      },
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      subscribeToNotifications: vi.fn(),
    },
    mockSyncFromServer: vi.fn(),
    mockLoadConversations: vi.fn(),
  };
});

function emitWs(type: string, data: unknown) {
  h.wsHandlers[type]?.forEach((handler) => handler({ type, data, timestamp: Date.now() }));
}

vi.mock("./websocket", () => ({ wsService: h.mockWsService }));

vi.mock("@/stores/notificationStore", () => ({
  useNotificationStore: {
    getState: () => ({ syncFromServer: h.mockSyncFromServer }),
  },
}));

vi.mock("@/stores/messengerStore", () => ({
  useMessengerStore: {
    getState: () => ({ loadConversations: h.mockLoadConversations }),
  },
}));

import { eventManager } from "./eventManager";

beforeEach(() => {
  eventManager.cleanup();
  vi.clearAllMocks();
  for (const key of Object.keys(h.wsHandlers)) delete h.wsHandlers[key];
  h.mockWsService.connected = false;
  h.mockSyncFromServer.mockResolvedValue(undefined);
  h.mockLoadConversations.mockResolvedValue([]);
});

afterEach(() => {
  eventManager.cleanup();
});

describe("eventManager", () => {
  it("keeps consumer handlers across cleanup + init", () => {
    const handler = vi.fn();
    eventManager.on("new_notification", handler);

    eventManager.init("u1");
    emitWs("new_notification", { id: "n1" });
    expect(handler).toHaveBeenCalledTimes(1);

    eventManager.cleanup();
    eventManager.init("u1");
    emitWs("new_notification", { id: "n2" });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls[1][0]).toEqual(
      expect.objectContaining({ data: { id: "n2" } }),
    );
  });

  it("forwards connected/disconnected lifecycle events to subscribers", () => {
    const onConnected = vi.fn();
    const onDisconnected = vi.fn();
    eventManager.on("connected", onConnected);
    eventManager.on("disconnected", onDisconnected);

    eventManager.init("u1");
    emitWs("connected", {});
    emitWs("disconnected", {});
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
  });

  it("forces notification and conversation recovery on reconnect", async () => {
    h.mockWsService.connected = true;
    eventManager.init("u1");
    emitWs("connected", {});

    await vi.waitFor(() => {
      expect(h.mockSyncFromServer).toHaveBeenCalledWith(true);
      expect(h.mockLoadConversations).toHaveBeenCalledWith({ force: true });
    });
  });

  it("starts polling when disconnected and stops on reconnect", async () => {
    vi.useFakeTimers();
    try {
      eventManager.init("u1");
      emitWs("disconnected", {});
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.mockSyncFromServer).toHaveBeenCalledWith(false);

      h.mockSyncFromServer.mockClear();
      h.mockWsService.connected = true;
      emitWs("connected", {});
      await vi.waitFor(() => {
        expect(h.mockSyncFromServer).toHaveBeenCalledWith(true);
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
