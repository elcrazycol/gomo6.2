import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { resetMentionProfileLoader } from "@/utils/mentionProfiles";

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));

vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: mockRequest },
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => (keyOrUrl ? `/storage/${keyOrUrl}` : null),
}));

vi.mock("react-router-dom", () => ({
  Link: ({ children, to, className, title }: any) => (
    <a href={to} className={className} title={title}>{children}</a>
  ),
}));

vi.mock("@/components/ProfileHoverCard", () => ({
  ProfileHoverCard: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="profile-hover-card">{children}</span>
  ),
}));

import { MentionLink } from "./MentionLink";

const respond = (rows: unknown[]) =>
  mockRequest.mockResolvedValue({ success: true, data: rows });

describe("MentionLink", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMentionProfileLoader();
  });

  it("shows @username while the profile lookup is pending", () => {
    mockRequest.mockReturnValue(new Promise(() => {}));
    render(<MentionLink username="testuser" />);
    expect(screen.getByText("@testuser")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("renders a clickable chip with the privacy-resolved avatar and public-id link", async () => {
    respond([
      {
        id: "user-1",
        public_id: 3,
        username: "bob",
        display_name: "Bob",
        avatar_url: "user-1/avatar.webp",
      },
    ]);

    render(<MentionLink username="bob" />);
    await waitFor(() => {
      expect(screen.getByRole("link")).toHaveAttribute("href", "/profile/3");
    });
    expect(screen.getByRole("link")).toHaveTextContent("@bob");
    expect(screen.getByRole("img", { name: "bob avatar" })).toHaveAttribute(
      "src",
      "/storage/user-1/avatar.webp",
    );
    // One batched request for the handle.
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest.mock.calls[0][0]).toContain("/api/v1/profiles/mentions?usernames=bob");
  });

  it("can skip the mini-profile hover card (messenger mentions)", async () => {
    respond([{ id: "u-msg", username: "bob", avatar_url: null }]);
    render(<MentionLink username="bob" disableHoverCard />);
    await waitFor(() => expect(screen.getByRole("link")).toHaveAttribute("href", "/profile/u-msg"));
    expect(screen.queryByTestId("profile-hover-card")).not.toBeInTheDocument();
  });

  it("wraps the mention in the mini-profile hover card by default", async () => {
    respond([{ id: "u-card", username: "bob", avatar_url: null }]);
    render(<MentionLink username="bob" />);
    await waitFor(() => expect(screen.getByTestId("profile-hover-card")).toBeInTheDocument());
  });

  it("renders without an avatar when the user has none", async () => {
    respond([{ id: "u2", username: "shaytan", display_name: "шайтан", avatar_url: null }]);
    render(<MentionLink username="shaytan" />);
    await waitFor(() => expect(screen.getByRole("link")).toBeInTheDocument());
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/profile/u2");
  });

  it("renders muted non-clickable text for a hidden profile (block/anonymous/nobody)", async () => {
    respond([{ id: "u3", username: "demo", hidden: true, avatar_url: null }]);
    render(<MentionLink username="demo" />);
    await waitFor(() => expect(screen.getByText("@demo")).toBeInTheDocument());
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("shows disabled state when the user does not exist", async () => {
    respond([]);
    render(<MentionLink username="ghostuser" />);
    await waitFor(() => {
      expect(screen.getByText("@ghostuser")).toBeInTheDocument();
    });
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("re-resolves and swaps the avatar when profile-cache:invalidate fires for that user", async () => {
    mockRequest
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: "u1", public_id: 7, username: "alice", avatar_url: "u1/old.webp" }],
      })
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: "u1", public_id: 7, username: "alice", avatar_url: "u1/new.webp" }],
      });

    render(<MentionLink username="alice" />);
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "alice avatar" })).toHaveAttribute(
        "src",
        "/storage/u1/old.webp",
      ),
    );

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("profile-cache:invalidate", { detail: { userId: "u1" } }),
      );
    });

    await waitFor(() =>
      expect(screen.getByRole("img", { name: "alice avatar" })).toHaveAttribute(
        "src",
        "/storage/u1/new.webp",
      ),
    );
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it("batches several mentions into one request", async () => {
    respond([
      { id: "u1", username: "alice", avatar_url: null },
      { id: "u2", username: "bob", avatar_url: null },
    ]);

    render(
      <div>
        <MentionLink username="alice" />
        <MentionLink username="bob" />
      </div>,
    );
    await waitFor(() => expect(screen.getAllByRole("link")).toHaveLength(2));
    expect(mockRequest).toHaveBeenCalledTimes(1);
    const url = mockRequest.mock.calls[0][0] as string;
    expect(url).toContain("alice,bob");
  });
});
