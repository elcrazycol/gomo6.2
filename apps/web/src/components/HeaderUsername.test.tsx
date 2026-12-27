import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { HeaderUsername } from "./HeaderUsername";

const mockNavigate = vi.fn();
const mockGetProfile = vi.fn();
const mockLoadProfile = vi.fn();

vi.mock("react-router-dom", () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock("@/contexts/ProfileCacheContext", () => ({
  useProfileCache: () => ({
    getProfile: (...args: any[]) => mockGetProfile(...args),
    loadProfile: (...args: any[]) => mockLoadProfile(...args),
  }),
}));

// Click-through warming is irrelevant here — and the real helper would pull
// the router's matchPath through the react-router-dom mock below.
vi.mock("@/lib/routeChunks", () => ({
  warmRouteIntent: vi.fn(),
}));

vi.mock("@/components/ProfileHoverCard", () => ({
  ProfileHoverCard: ({ children }: any) => <div data-testid="hover-card">{children}</div>,
}));

vi.mock("@/components/AdminBadge", () => ({
  AdminBadge: () => <span data-testid="admin-badge" />,
}));

vi.mock("@/utils/profileCustomization", () => ({
  parseCssToStyle: (css: string) => {
    if (css === "color: red") return { color: "red" };
    return {};
  },
}));

describe("HeaderUsername", () => {
  it("returns null when no profile data", () => {
    mockGetProfile.mockReturnValue(null);
    mockLoadProfile.mockResolvedValue(undefined);
    const { container } = render(<HeaderUsername userId="user-1" />);
    expect(container.innerHTML).toBe("");
  });

  it("renders username from cached profile", async () => {	mockGetProfile.mockReturnValue({ username: "alice", customization: null });
    render(<HeaderUsername userId="user-1" />);
    expect(screen.getByText("alice")).toBeInTheDocument();
  });

  it("loads profile from API when not cached", async () => {
    mockGetProfile.mockReturnValue(null);	mockLoadProfile.mockResolvedValue({ username: "bob", customization: null });
    render(<HeaderUsername userId="user-1" />);
    await screen.findByText("bob");
    expect(mockLoadProfile).toHaveBeenCalledWith("user-1");
  });

  it("applies custom CSS style from customization", () => {
    mockGetProfile.mockReturnValue({	    username: "styled",
      customization: { username_css: "color: red" },
    });
    render(<HeaderUsername userId="user-1" />);
    const el = screen.getByText("styled");
    expect(el.style.color).toBe("red");
  });

  it("shows 'Профиль' when username is empty", () => {	mockGetProfile.mockReturnValue({ username: "", customization: null });
    render(<HeaderUsername userId="user-1" />);
    expect(screen.getByText("Профиль")).toBeInTheDocument();
  });

  it("navigates to profile on click", async () => {	mockGetProfile.mockReturnValue({ username: "clickable", customization: null });
    const user = userEvent.setup();
    render(<HeaderUsername userId="user-1" />);
    await user.click(screen.getByText("clickable"));
    expect(mockNavigate).toHaveBeenCalledWith("/profile/user-1");
  });

  it("renders admin badge", () => {
    mockGetProfile.mockReturnValue({ username: "admin", color: "", customization: null });
    render(<HeaderUsername userId="user-1" />);
    expect(screen.getByTestId("admin-badge")).toBeInTheDocument();
  });

  it("updates the name on profile invalidation and keeps it when the refresh fails", async () => {
    mockGetProfile.mockReturnValue({ id: "user-1", username: "alice", customization: null });
    mockLoadProfile.mockResolvedValue({ id: "user-1", username: "bob", customization: null });
    render(<HeaderUsername userId="user-1" />);
    expect(screen.getByText("alice")).toBeInTheDocument();

    // Cache dropped by an edit; fetch resolves the new name.
    mockGetProfile.mockReturnValue(null);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("profile-cache:invalidate", { detail: { userId: "user-1" } }));
    });
    expect(await screen.findByText("bob")).toBeInTheDocument();

    // A transient failure (EMPTY_PROFILE) must not blank the painted name.
    mockLoadProfile.mockResolvedValue({ username: "", id: undefined });
    await act(async () => {
      window.dispatchEvent(new CustomEvent("profile-cache:invalidate", { detail: { userId: "user-1" } }));
    });
    expect(screen.getByText("bob")).toBeInTheDocument();
  });
});
