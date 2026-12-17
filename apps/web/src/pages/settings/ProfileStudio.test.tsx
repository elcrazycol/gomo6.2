import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { describe, it, expect, beforeEach, vi, beforeAll } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const mockFrom = vi.fn();
const mockUpsert = vi.fn();
const mockAuth = {
  getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: "tok" } } }),
  getUser: vi.fn().mockResolvedValue({ data: { user: { id: "u1" } } }),
  onAuthStateChange: vi.fn(),
  signOut: vi.fn(),
  updateUser: vi.fn(),
};
const mockFetch = vi.fn();

/** Saved profile_customization row for the current test (null when none). */
let customizationRow: Record<string, unknown> | null = null;

vi.stubGlobal("fetch", mockFetch);

vi.mock("@/integrations/api/compat", () => ({
  api: { from: (...args: any[]) => mockFrom(...args), auth: mockAuth },
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: () => null,
  uploadFile: vi.fn(),
}));

vi.mock("@/utils/profileTheme", async () => {
  const actual = await vi.importActual("@/utils/profileTheme");
  return {
    ...actual,
    generateThemeVariants: vi.fn().mockResolvedValue([
      { id: "dominant", name: "Преобладающий", color: { h: 200, s: 50, l: 40 }, tokens: { "--primary": "0.5 0.1 200" } },
      { id: "vibrant", name: "Яркий", color: { h: 200, s: 70, l: 50 }, tokens: { "--primary": "0.6 0.15 200" } },
    ]),
  };
});

vi.mock("@/components/PentagramLoader", () => ({
  PentagramLoader: () => <div data-testid="pentagram-loader">Loading...</div>,
}));
vi.mock("@/components/NicknameEmoji", () => ({
  NicknameEmoji: () => null,
}));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderStudio(path = "/settings/prof-studio") {
  window.history.replaceState({}, "", path);
  return render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ProfileStudioComponent />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

// ─── Tests ────────────────────────────────────────────────────────────────────

let ProfileStudioComponent: any;

describe("ProfileStudio", () => {
  beforeAll(async () => {
    const mod = await import("./ProfileStudio");
    ProfileStudioComponent = mod.default;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockUpsert.mockResolvedValue({ error: null });
    window.history.replaceState({}, "", "/");

    const profileRow = {
      id: "u1",
      public_id: 1,
      username: "testuser",
      display_name: "Test User",
      avatar_url: null,
      nickname_emoji_id: null,
    };

    customizationRow = null;

    mockFetch.mockImplementation((url: string) => {
      if (url.includes("/api/v1/profiles?id=eq.")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ data: [profileRow] }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ data: [] }),
        blob: () => Promise.resolve(new Blob(["bg"])),
      });
    });

    mockFrom.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: vi.fn().mockImplementation(() => Promise.resolve({ data: customizationRow, error: null })),
        }),
      }),
      upsert: mockUpsert,
    }));
  });

  it("renders the nickname tab with a live preview and no badge editor", async () => {
    renderStudio();

    expect(await screen.findByText("Студия профиля")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Никнейм" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Флейр" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Тема" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Как в теме" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Цвет" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Градиент" })).toBeInTheDocument();
    expect(screen.queryByText("Бейдж")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("switches to the theme tab without growing history", async () => {
    renderStudio();
    await screen.findByText("Студия профиля");

    await userEvent.click(screen.getByRole("button", { name: "Тема" }));
    expect(mockNavigate).toHaveBeenCalledWith("/settings/prof-studio/theme", { replace: true });
  });

  it("opens the flair tab and autosaves flair_css", async () => {
    customizationRow = { flair_css: "" };
    renderStudio("/settings/prof-studio/flair");
    await screen.findByText("Студия профиля");

    expect(screen.getByRole("button", { name: "Флейр" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("Цвет флейра")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Цвет" }));
    fireEvent.change(screen.getByLabelText("Цвет в HEX"), { target: { value: "#00ff00" } });

    await waitFor(() => expect(mockUpsert).toHaveBeenCalled(), { timeout: 2500 });
    const payload = mockUpsert.mock.calls[mockUpsert.mock.calls.length - 1][0];
    expect(payload.flair_css).toBe("color: #00ff00");
  });

  it("shows the profile name in the live preview", async () => {
    renderStudio();
    expect((await screen.findAllByText("Test User")).length).toBeGreaterThan(0);
    expect(screen.getByText("@testuser")).toBeInTheDocument();
  });

  it("builds an arbitrary multi-stop gradient and autosaves it", async () => {
    renderStudio();
    await screen.findByText("Студия профиля");

    await userEvent.click(screen.getByRole("button", { name: "Градиент" }));
    expect(screen.getByText("Угол")).toBeInTheDocument();
    expect(screen.getAllByLabelText("Цвет в HEX")).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "Добавить цвет" }));
    expect(screen.getAllByLabelText("Цвет в HEX")).toHaveLength(3);

    await waitFor(() => expect(mockUpsert).toHaveBeenCalled(), { timeout: 2500 });
    const css = mockUpsert.mock.calls[mockUpsert.mock.calls.length - 1][0].username_css as string;
    expect(css).toContain("linear-gradient(90deg");
    expect(css.match(/#[0-9a-f]{6}/gi)).toHaveLength(3);
  });

  it("accepts any solid colour via the hex field", async () => {
    renderStudio();
    await screen.findByText("Студия профиля");

    await userEvent.click(screen.getByRole("button", { name: "Цвет" }));
    const hex = screen.getByLabelText("Цвет в HEX");
    fireEvent.change(hex, { target: { value: "#ff0000" } });

    await waitFor(() => expect(mockUpsert).toHaveBeenCalled(), { timeout: 2500 });
    const payload = mockUpsert.mock.calls[mockUpsert.mock.calls.length - 1][0];
    expect(payload.username_css).toBe("color: #ff0000");
  });

  it("maps a legacy raw CSS value onto the editor", async () => {
    customizationRow = { username_css: "color: #ff0000; text-shadow: 0 0 4px #ff0000" };
    renderStudio();
    await screen.findByText("Студия профиля");

    expect(screen.getByRole("button", { name: "Цвет" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Цвет в HEX")).toHaveValue("#ff0000");
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("shows the theme switch on the theme tab and autosaves it", async () => {
    renderStudio("/settings/prof-studio/theme");
    await screen.findByText("Студия профиля");

    const toggle = screen.getByRole("switch", { name: "Показывать тему зрителям" });
    await userEvent.click(toggle);

    await waitFor(() => expect(mockUpsert).toHaveBeenCalled(), { timeout: 2500 });
    expect(mockUpsert.mock.calls[mockUpsert.mock.calls.length - 1][0].theme_enabled).toBe(true);
  });

  it("builds a palette from the saved background and publishes a variant", async () => {
    customizationRow = {
      background_url: "u1/background.webp",
      theme_enabled: false,
      theme_tokens: null,
    };
    renderStudio("/settings/prof-studio/theme");
    await screen.findByText("Студия профиля");

    const swatch = await screen.findByRole("button", { name: "Преобладающий" });
    await userEvent.click(swatch);

    await waitFor(() => expect(mockUpsert).toHaveBeenCalled(), { timeout: 2500 });
    const payload = mockUpsert.mock.calls[mockUpsert.mock.calls.length - 1][0];
    expect(payload.theme_enabled).toBe(true);
    expect(payload.theme_tokens).toEqual({ "--primary": "0.5 0.1 200" });
  });

  it("goes back to the owner's profile on a direct visit", async () => {
    renderStudio();
    await screen.findByText("Студия профиля");

    await userEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(mockNavigate).toHaveBeenCalledWith("/profile/1");
  });
});
