import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

import ModerationTickets from "./ModerationTickets";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("react-router-dom", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const gate = vi.hoisted(() => ({
  current: {
    user: { id: "dev-1" },
    isModerator: false,
    isAdmin: false,
    isDeveloper: true,
    isCurator: false,
    canReadModeration: true,
    canAccessBugTickets: true,
    canAccessAdminTickets: true,
    canViewTickets: true,
    canReopenTickets: true,
    currentUserUsername: "dev",
    currentUserColor: "",
  },
}));
vi.mock("@/hooks/useModeratorGate", () => ({
  useModeratorGate: () => gate.current,
}));

const { mockRawRequest, mockWsService } = vi.hoisted(() => ({
  mockRawRequest: vi.fn(),
  mockWsService: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    on: vi.fn(() => vi.fn()),
    subscribeShared: vi.fn(),
    unsubscribeShared: vi.fn(),
  },
}));
vi.mock("@/services/websocket", () => ({ wsService: mockWsService }));
vi.mock("@/integrations/api/client", () => ({
  apiClient: { rawRequest: (...args: unknown[]) => mockRawRequest(...args) },
}));

const apiResponse = (data: unknown) => ({ success: true, data });

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: "t1",
  kind: "bug",
  status: "open",
  author_id: "u1",
  author_username: "alice",
  last_message: "Кнопка не работает",
  message_count: 1,
  created_at: "2026-12-27T10:00:00Z",
  updated_at: "2026-12-27T10:00:00Z",
  ...overrides,
});

const makeTicket = (status: "open" | "closed", canReopen = true) => ({
  ...summary({ status }),
  messages: [
    {
      id: "m1",
      ticket_id: "t1",
      author_id: "u1",
      author_username: "alice",
      is_staff: false,
      body: "Кнопка не работает",
      attachments: [],
      created_at: "2026-12-27T10:00:00Z",
    },
  ],
  viewer_is_author: false,
  can_reply: status === "open",
  can_close: status === "open",
  can_reopen: status === "closed" && canReopen,
});

describe("ModerationTickets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.current = {
      ...gate.current,
      user: { id: "dev-1" },
      isModerator: false,
      isAdmin: false,
      isDeveloper: true,
      canReadModeration: true,
      canAccessBugTickets: true,
      canAccessAdminTickets: true,
      canViewTickets: true,
      canReopenTickets: true,
    };
    mockWsService.on.mockReturnValue(vi.fn());
  });

  it("shows only the ticket tab to a pure developer and lists bug tickets", async () => {
    mockRawRequest.mockImplementation((url: string) => {
      if (url.startsWith("/api/v1/moderation/counters")) {
        return Promise.resolve(apiResponse({ open_bug_tickets: 2, open_admin_tickets: 1, open_tickets: 3, total: 3 }));
      }
      if (url.startsWith("/api/v1/moderation/tickets")) {
        return Promise.resolve(apiResponse({ items: [summary()] }));
      }
      return Promise.resolve(apiResponse({}));
    });

    render(<ModerationTickets />);

    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/moderation/tickets?kind=bug&status=open");
    });
    expect(screen.getByRole("link", { name: "Тикеты" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Очередь жалоб" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Баги/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Обращения/ })).toBeInTheDocument();
    expect(await screen.findByText("Кнопка не работает")).toBeInTheDocument();
    expect(screen.getByText("@alice")).toBeInTheDocument();
  });

  it("restricts a moderator to admin tickets and allows closing then reopening is hidden without reopen gate", async () => {
    gate.current = {
      ...gate.current,
      user: { id: "mod-1" },
      isModerator: true,
      isDeveloper: false,
      canAccessBugTickets: false,
      canAccessAdminTickets: true,
      canViewTickets: true,
      canReopenTickets: false,
    };
    let currentStatus: "open" | "closed" = "open";
    mockRawRequest.mockImplementation((url: string, opts?: { method?: string }) => {
      if (url.startsWith("/api/v1/moderation/counters")) {
        return Promise.resolve(apiResponse({ open_admin_tickets: 1, open_tickets: 1, total: 1 }));
      }
      if (url.startsWith("/api/v1/moderation/tickets")) {
        return Promise.resolve(apiResponse({ items: [summary({ kind: "admin", status: currentStatus })] }));
      }
      if (url === "/api/v1/tickets/t1") {
        return Promise.resolve(apiResponse(makeTicket(currentStatus, false)));
      }
      if (url === "/api/v1/tickets/t1/close" && opts?.method === "POST") {
        currentStatus = "closed";
        return Promise.resolve(apiResponse({ id: "t1", status: "closed" }));
      }
      return Promise.resolve(apiResponse({}));
    });

    render(<ModerationTickets />);
    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/moderation/tickets?kind=admin&status=open");
    });
    expect(screen.queryByRole("button", { name: /Баги/ })).not.toBeInTheDocument();
    expect(screen.getByText("Обращения к администрации")).toBeInTheDocument();

    await userEvent.click(await screen.findByText("Кнопка не работает"));
    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/tickets/t1");
    });
    const closeButton = await screen.findByRole("button", { name: /Закрыть/ });
    await userEvent.click(closeButton);

    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/tickets/t1/close", { method: "POST" });
      expect(toast.success).toHaveBeenCalledWith("Тикет закрыт");
    });
    // Moderator cannot reopen closed tickets.
    expect(screen.queryByRole("button", { name: /Открыть снова/ })).not.toBeInTheDocument();
  });

  it("lets a developer reopen a closed ticket and reply in the thread", async () => {
    let currentStatus: "open" | "closed" = "closed";
    mockRawRequest.mockImplementation((url: string, opts?: { method?: string }) => {
      if (url.startsWith("/api/v1/moderation/counters")) {
        return Promise.resolve(apiResponse({ open_bug_tickets: 0, total: 0 }));
      }
      if (url.startsWith("/api/v1/moderation/tickets")) {
        return Promise.resolve(apiResponse({ items: [summary({ status: currentStatus })] }));
      }
      if (url === "/api/v1/tickets/t1" && (!opts || opts.method !== "POST")) {
        return Promise.resolve(apiResponse(makeTicket(currentStatus)));
      }
      if (url === "/api/v1/tickets/t1/reopen" && opts?.method === "POST") {
        currentStatus = "open";
        return Promise.resolve(apiResponse({ id: "t1", status: "open" }));
      }
      if (url === "/api/v1/tickets/t1/messages" && opts?.method === "POST") {
        return Promise.resolve(
          apiResponse({
            id: "m2",
            ticket_id: "t1",
            author_id: "dev-1",
            author_username: "dev",
            is_staff: true,
            body: "Починили",
            attachments: [],
            created_at: "2026-12-27T11:00:00Z",
          }),
        );
      }
      return Promise.resolve(apiResponse({}));
    });

    render(<ModerationTickets />);
    await userEvent.click(await screen.findByText("Кнопка не работает"));
    const reopen = await screen.findByRole("button", { name: /Открыть снова/ });
    await userEvent.click(reopen);

    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/tickets/t1/reopen", { method: "POST" });
      expect(toast.success).toHaveBeenCalledWith("Тикет открыт снова");
    });

    const composer = await screen.findByPlaceholderText("Написать сообщение…");
    await userEvent.type(composer, "Починили");
    await userEvent.click(screen.getByRole("button", { name: "Отправить" }));

    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/tickets/t1/messages", {
        method: "POST",
        body: JSON.stringify({ body: "Починили", attachments: [] }),
      });
      expect(screen.getByText("Починили")).toBeInTheDocument();
    });
  });
});
