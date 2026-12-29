import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

import Tickets from "./Tickets";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u1", username: "alice" }, isLoading: false }),
}));

const nav = vi.hoisted(() => ({
  pathname: "/tickets/bugs",
  ticketId: undefined as string | undefined,
  navigate: vi.fn(),
}));

vi.mock("react-router-dom", () => ({
  useLocation: () => ({ pathname: nav.pathname }),
  useNavigate: () => nav.navigate,
  useParams: () => ({ ticketId: nav.ticketId }),
}));

const { mockRawRequest } = vi.hoisted(() => ({ mockRawRequest: vi.fn() }));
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
  last_message: "Не работает кнопка сохранения",
  message_count: 1,
  created_at: "2026-12-27T10:00:00Z",
  updated_at: "2026-12-27T10:00:00Z",
  ...overrides,
});

const ticket = (overrides: Record<string, unknown> = {}) => ({
  ...summary(),
  messages: [
    {
      id: "m1",
      ticket_id: "t1",
      author_id: "u1",
      author_username: "alice",
      is_staff: false,
      body: "Не работает кнопка сохранения",
      attachments: [],
      created_at: "2026-12-27T10:00:00Z",
    },
  ],
  viewer_is_author: true,
  can_reply: true,
  can_close: false,
  can_reopen: false,
  ...overrides,
});

describe("Tickets page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.pathname = "/tickets/bugs";
    nav.ticketId = undefined;
    nav.navigate = vi.fn();
  });

  it("lists the user's tickets and opens a minimal create dialog", async () => {
    mockRawRequest.mockImplementation((url: string, opts?: { method?: string }) => {
      if (url.startsWith("/api/v1/tickets?kind=bug")) {
        return Promise.resolve(apiResponse({ items: [summary()] }));
      }
      if (url === "/api/v1/tickets" && opts?.method === "POST") {
        return Promise.resolve(apiResponse(ticket()));
      }
      return Promise.resolve(apiResponse({ items: [] }));
    });

    render(<Tickets />);
    await waitFor(() => {
      expect(screen.getByText("Не работает кнопка сохранения")).toBeInTheDocument();
    });

    await userEvent.click(screen.getByRole("button", { name: "Новый тикет" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(
      withinDialog(dialog).getByPlaceholderText(/Что сломалось/),
      "При нажатии на кнопку ничего не происходит",
    );
    await userEvent.click(withinDialog(dialog).getByRole("button", { name: /Отправить/ }));

    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/tickets", {
        method: "POST",
        body: JSON.stringify({
          kind: "bug",
          body: "При нажатии на кнопку ничего не происходит",
          attachments: [],
        }),
      });
      expect(nav.navigate).toHaveBeenCalledWith("/tickets/bugs/t1");
    });
  });

  it("renders a ticket thread and appends a sent reply", async () => {
    nav.ticketId = "t1";
    nav.pathname = "/tickets/bugs/t1";
    mockRawRequest.mockImplementation((url: string, opts?: { method?: string }) => {
      if (url === "/api/v1/tickets/t1" && (!opts || opts.method !== "POST")) {
        return Promise.resolve(apiResponse(ticket()));
      }
      if (url === "/api/v1/tickets/t1/messages" && opts?.method === "POST") {
        return Promise.resolve(
          apiResponse({
            id: "m2",
            ticket_id: "t1",
            author_id: "u1",
            author_username: "alice",
            is_staff: false,
            body: "Дополнение к багу",
            attachments: [],
            created_at: "2026-12-27T10:05:00Z",
          }),
        );
      }
      return Promise.resolve(apiResponse({}));
    });

    render(<Tickets />);
    await waitFor(() => {
      expect(screen.getByText("Не работает кнопка сохранения")).toBeInTheDocument();
    });

    await userEvent.type(screen.getByPlaceholderText("Написать сообщение…"), "Дополнение к багу");
    await userEvent.click(screen.getByRole("button", { name: "Отправить" }));

    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/tickets/t1/messages", {
        method: "POST",
        body: JSON.stringify({ body: "Дополнение к багу", attachments: [] }),
      });
      expect(screen.getByText("Дополнение к багу")).toBeInTheDocument();
    });
  });

  it("uses the admin contact page kind on /tickets/admin", async () => {
    nav.pathname = "/tickets/admin";
    mockRawRequest.mockImplementation((url: string) => {
      if (url.startsWith("/api/v1/tickets?kind=admin")) {
        return Promise.resolve(apiResponse({ items: [] }));
      }
      return Promise.resolve(apiResponse({ items: [] }));
    });

    render(<Tickets />);
    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/tickets?kind=admin");
    });
    expect(screen.getByRole("heading", { name: "Связь с администрацией" })).toBeInTheDocument();
  });
});

function withinDialog(dialog: HTMLElement) {
  return {
    getByPlaceholderText: (text: RegExp) => {
      const el = Array.from(dialog.querySelectorAll("textarea")).find((t) =>
        text.test(t.getAttribute("placeholder") || ""),
      );
      if (!el) throw new Error("textarea not found");
      return el as HTMLTextAreaElement;
    },
    getByRole: (role: string, options?: { name?: RegExp }) => {
      const candidates = Array.from(dialog.querySelectorAll("button"));
      const el = candidates.find((b) => {
        const label = b.textContent || b.getAttribute("aria-label") || "";
        return options?.name ? options.name.test(label) : b.getAttribute("role") === role;
      });
      if (!el) throw new Error(`button ${role} not found`);
      return el;
    },
  };
}
