import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { MobileMenu } from "@/components/MobileMenu";
import { ProfileCacheProvider } from "@/contexts/ProfileCacheContext";
import { resetProfileSummaryLoader } from "@/utils/profileSummaryLoader";
import { useMessengerStore } from "@/stores/messengerStore";
import { clearQueryCache } from "@/integrations/api/queryCache";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", (...args: unknown[]) => mockFetch(...args));

vi.mock("@/integrations/api/compat", () => {
  // A chainable PostgREST-ish stub so the profile/subscription loads settle.
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  ["select", "eq", "in", "order", "limit", "single", "maybeSingle", "insert", "update", "delete"].forEach(
    (method) => {
      chain[method] = self;
    },
  );
  chain.then = (cb: (value: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null }).then(cb);
  return { api: { from: vi.fn(() => chain), auth: { signOut: vi.fn() } } };
});
vi.mock("@/components/MrRandom", () => ({ MrRandom: () => null }));
vi.mock("@/components/HeaderUsername", () => ({ HeaderUsername: () => null }));

type MenuUser = React.ComponentProps<typeof MobileMenu>["user"];

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const defineWindowWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { value: width, writable: true, configurable: true });

const renderMenu = (user: MenuUser, path = "/") =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <ProfileCacheProvider>
          <MobileMenu user={user} isModerator={false} />
        </ProfileCacheProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("MobileMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearQueryCache();
    resetProfileSummaryLoader();
    useMessengerStore.setState({ selectedConversationId: null });
    document.body.classList.remove("messenger-mobile-chat-active", "app-surface-active");
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [] }),
    });
  });

  it("renders the hamburger for guests and a login CTA inside the menu", async () => {
    renderMenu(null);

    const trigger = screen.getByTestId("mobile-menu-trigger");
    expect(trigger).toBeInTheDocument();

    fireEvent.click(trigger);

    await waitFor(() => expect(screen.getByText("Лента")).toBeInTheDocument());
    expect(screen.getByText("Войдите, чтобы увидеть профиль")).toBeInTheDocument();
    expect(screen.queryByText("Войти")).not.toBeInTheDocument();
  });

  it("hides the hamburger dot when only pass rewards are waiting", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (String(url).includes("/pass/attention")) {
        const payload = { success: true, data: { daily_ready: 0, pass_ready: 3, total: 3 } };
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => payload,
          text: async () => JSON.stringify(payload),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [] }),
      });
    });
    renderMenu({ id: "user-1" } as MenuUser);
    await waitFor(() =>
      expect(mockFetch.mock.calls.some(([u]) => String(u).includes("/pass/attention"))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByTestId("pass-attention-dot")).toBeNull());
  });

  it("counts only completed daily quests in the Pass badge, not unclaimed pass levels", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (String(url).includes("/pass/attention")) {
        const payload = { success: true, data: { daily_ready: 2, pass_ready: 3, total: 5 } };
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => payload,
          text: async () => JSON.stringify(payload),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [] }),
      });
    });
    renderMenu({ id: "user-1" } as MenuUser);
    fireEvent.click(screen.getByTestId("mobile-menu-trigger"));

    await waitFor(() => expect(screen.getByLabelText("2 к получению")).toBeInTheDocument());
    expect(screen.queryByLabelText("5 к получению")).not.toBeInTheDocument();
  });

  it("shows the hamburger dot when a daily quest is waiting to be claimed", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (String(url).includes("/pass/attention")) {
        const payload = { success: true, data: { daily_ready: 1, pass_ready: 0, total: 1 } };
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => payload,
          text: async () => JSON.stringify(payload),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [] }),
      });
    });
    renderMenu({ id: "user-1" } as MenuUser);
    await waitFor(() => expect(screen.getByTestId("pass-attention-dot")).toBeInTheDocument());
  });

  it("shows the account panel instead of the login CTA for a logged-in user", async () => {
    renderMenu({ id: "user-1" } as MenuUser);

    fireEvent.click(screen.getByTestId("mobile-menu-trigger"));

    await waitFor(() => expect(screen.getByText("Лента")).toBeInTheDocument());
    expect(screen.queryByText("Войдите, чтобы увидеть профиль")).not.toBeInTheDocument();
  });

  it("renders the new primary destinations in the side menu without the add-tab row", async () => {
    renderMenu({ id: "user-1" } as MenuUser);

    fireEvent.click(screen.getByTestId("mobile-menu-trigger"));

    await waitFor(() => expect(screen.getByText("Лента")).toBeInTheDocument());
    expect(screen.getByText("Лента")).toBeInTheDocument();
    expect(screen.getByText("GomoSub")).toBeInTheDocument();
    expect(screen.getByText("Чаты")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Профиль" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Создать тему" })).not.toBeInTheDocument();
    expect(screen.queryByText("вкладка")).not.toBeInTheDocument();
  });

  const touchEvent = (type: "touchstart" | "touchmove" | "touchend" | "touchcancel", x?: number, y = 200) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    if (x !== undefined) {
      Object.defineProperty(event, "touches", { value: type === "touchend" || type === "touchcancel" ? [] : [{ clientX: x, clientY: y }] });
    }
    return event;
  };

  it("follows the finger while swiping the side menu in from the right edge", async () => {
    defineWindowWidth(390);
    renderMenu({ id: "user-1" } as MenuUser);

    act(() => {
      window.dispatchEvent(touchEvent("touchstart", 378));
      window.dispatchEvent(touchEvent("touchmove", 330));
    });

    const dialog = await screen.findByRole("dialog");
    // 390 * 0.78 = 304.2px wide; dragging 48px leaves the panel at 256.2px.
    expect(parseFloat(dialog.style.transform.replace("translate3d(", ""))).toBeCloseTo(304.2 - 48, 1);

    act(() => {
      window.dispatchEvent(touchEvent("touchmove", 270));
    });
    expect(parseFloat(dialog.style.transform.replace("translate3d(", ""))).toBeCloseTo(304.2 - 108, 1);

    act(() => {
      window.dispatchEvent(touchEvent("touchend"));
    });
    await waitFor(() => expect(dialog.style.transform).toBe("translate3d(0px, 0, 0)"));
    expect(screen.getByText("Лента")).toBeInTheDocument();
  });

  it("snaps back when the swipe does not pass the threshold", async () => {
    defineWindowWidth(390);
    renderMenu({ id: "user-1" } as MenuUser);

    act(() => {
      window.dispatchEvent(touchEvent("touchstart", 378));
      window.dispatchEvent(touchEvent("touchmove", 350));
    });
    const dialog = await screen.findByRole("dialog");
    act(() => {
      window.dispatchEvent(touchEvent("touchend"));
    });

    // No committed open — the role is dropped after the close settle timer.
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(), { timeout: 1000 });
    expect(dialog.style.transform).toBe("");
  });

  it("allows starting the edge swipe further from the right edge", async () => {
    defineWindowWidth(390);
    renderMenu({ id: "user-1" } as MenuUser);

    act(() => {
      // 60px from the right edge: outside the old 44px strip, inside the new 72px.
      window.dispatchEvent(touchEvent("touchstart", 330));
      window.dispatchEvent(touchEvent("touchmove", 300));
    });

    await screen.findByRole("dialog");
  });

  it("does not open the side menu by edge swipe inside an open chat", async () => {
    defineWindowWidth(390);
    useMessengerStore.setState({ selectedConversationId: "conv-1" });
    renderMenu({ id: "user-1" } as MenuUser, "/messages?conversation=conv-1");

    act(() => {
      window.dispatchEvent(touchEvent("touchstart", 378));
      window.dispatchEvent(touchEvent("touchmove", 300));
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    useMessengerStore.setState({ selectedConversationId: null });
  });

  it("does not open by edge swipe while the mobile chat body class is active", async () => {
    defineWindowWidth(390);
    document.body.classList.add("messenger-mobile-chat-active");
    renderMenu({ id: "user-1" } as MenuUser);

    act(() => {
      window.dispatchEvent(touchEvent("touchstart", 378));
      window.dispatchEvent(touchEvent("touchmove", 300));
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    document.body.classList.remove("messenger-mobile-chat-active");
  });

  it("does not open on a vertical scroll from the edge", async () => {
    defineWindowWidth(390);
    renderMenu({ id: "user-1" } as MenuUser);

    act(() => {
      window.dispatchEvent(touchEvent("touchstart", 378, 200));
      window.dispatchEvent(touchEvent("touchmove", 376, 240));
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
