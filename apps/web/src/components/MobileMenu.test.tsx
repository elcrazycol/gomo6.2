import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { MobileMenu } from "@/components/MobileMenu";
import { ProfileCacheProvider } from "@/contexts/ProfileCacheContext";
import { resetProfileSummaryLoader } from "@/utils/profileSummaryLoader";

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
vi.mock("@/hooks/useThreadSections", () => ({
  useThreadSections: () => ({ sections: [], loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("@/stores/sidebarTabsStore", () => ({
  useSidebarTabsStore: (selector: (s: unknown) => unknown) =>
    selector({ tabs: [], loaded: true, removeTab: vi.fn() }),
}));
vi.mock("@/components/MrRandom", () => ({ MrRandom: () => null }));
vi.mock("@/components/AddTabDialog", () => ({ AddTabDialog: () => null }));
vi.mock("@/components/HeaderUsername", () => ({ HeaderUsername: () => null }));
vi.mock("@/components/topic/sectionIcons", () => ({ SectionIcon: () => null }));

type MenuUser = React.ComponentProps<typeof MobileMenu>["user"];

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const defineWindowWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { value: width, writable: true, configurable: true });

const renderMenu = (user: MenuUser) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ProfileCacheProvider>
          <MobileMenu user={user} isModerator={false} />
        </ProfileCacheProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("MobileMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetProfileSummaryLoader();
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

  it("opens the side menu with a swipe from the right edge", async () => {
    defineWindowWidth(390);
    renderMenu({ id: "user-1" } as MenuUser);

    const start = new Event("touchstart", { bubbles: true, cancelable: true });
    Object.defineProperty(start, "touches", { value: [{ clientX: 378, clientY: 200 }] });
    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(move, "touches", { value: [{ clientX: 300, clientY: 205 }] });

    act(() => {
      window.dispatchEvent(start);
      window.dispatchEvent(move);
    });

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
  });
});
