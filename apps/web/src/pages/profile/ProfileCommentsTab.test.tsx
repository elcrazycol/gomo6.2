import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProfileCommentsTab } from "./ProfileCommentsTab";
import type { Profile } from "./types";

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));
vi.stubGlobal("fetch", mockFetch);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "profile.noComments": "Комментариев пока нет",
        "profile.toThread": "К обсуждению",
        "profile.toWallPost": "К записи на стене",
        "profile.commentsLoadError": "Не удалось загрузить комментарии",
      })[key] ?? key,
  }),
}));
vi.mock("@/components/comments/CommentCore", () => ({
  CommentCore: ({ content, actions }: { content: string; actions?: React.ReactNode }) => (
    <div data-testid="comment-core">
      <span>{content}</span>
      {actions}
    </div>
  ),
}));
vi.mock("@/components/motion/ContentEnter", () => ({
  ContentEnter: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/post/PostCardChrome", () => ({
  PostStream: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/stores/loadingBarStore", () => ({
  useLoadingBarStore: { getState: () => ({ begin: vi.fn(), end: vi.fn() }) },
}));

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
};

const profile: Profile = {
  id: "u1",
  public_id: 7,
  username: "owner",
  display_name: "Owner",
  bio: null,
  is_anonymous: false,
  thread_count: 1,
  post_count: 1,
  wall_post_count: 0,
  comment_count: 2,
  likes_received_count: 0,
  views_received_count: 0,
  aura: 5,
  drops: 0,
  created_at: "2026-01-01T00:00:00Z",
};

const jsonResponse = (data: unknown) =>
  Promise.resolve({ ok: true, json: () => Promise.resolve({ data }) });

describe("ProfileCommentsTab", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("merges thread and wall comments newest-first and links each to its context", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.startsWith("/api/v1/posts?user_id=eq.u1")) {
        return jsonResponse([
          {
            id: "c-thread",
            thread_id: "t1",
            content: "Комментарий в треде",
            content_json: null,
            reply_to: "parent-thread",
            created_at: "2026-01-02T10:00:00Z",
            updated_at: "2026-01-02T10:00:00Z",
          },
        ]);
      }
      if (url.startsWith("/api/v1/posts?id=in.")) {
        return jsonResponse([
          {
            id: "parent-thread",
            thread_id: "t1",
            user_id: "other-user",
            username: "other",
            user_public_id: 101,
            content: "Родительский комментарий в треде",
            content_json: null,
            created_at: "2026-01-01T09:00:00Z",
            updated_at: "2026-01-01T09:00:00Z",
          },
        ]);
      }
      if (url.startsWith("/api/v1/profile_wall_post_comments?user_id=eq.u1")) {
        return jsonResponse([
          {
            id: "c-wall",
            post_id: "wp1",
            content: "Комментарий на стене",
            content_json: null,
            parent_id: "parent-wall",
            created_at: "2026-01-03T10:00:00Z",
            updated_at: "2026-01-03T10:00:00Z",
          },
        ]);
      }
      if (url.startsWith("/api/v1/profile_wall_post_comments?id=in.")) {
        return jsonResponse([
          {
            id: "parent-wall",
            post_id: "wp1",
            user_id: "wall-friend",
            content: "Комментарий, на который ответили",
            content_json: null,
            created_at: "2026-01-01T12:00:00Z",
            updated_at: "2026-01-01T12:00:00Z",
            author: {
              username: "friend",
              display_name: "Friend",
              public_id: 55,
              nickname_emoji_id: null,
              is_anonymous: false,
              avatar_url: null,
            },
          },
        ]);
      }
      if (url.startsWith("/api/v1/profile_wall_posts?id=in.")) {
        return jsonResponse([{ id: "wp1", public_id: 12, user_id: "wall-owner", user_public_id: 9 }]);
      }
      return jsonResponse([]);
    });

    render(
      <MemoryRouter>
        <ProfileCommentsTab
          userId="u1"
          profile={profile}
          currentUser={{ id: "me" }}
          currentUsername="me"
          currentUserColor="#fff"
        />
        <LocationProbe />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Комментарий на стене")).toBeInTheDocument();
      expect(screen.getByText("Комментарий в треде")).toBeInTheDocument();
      expect(screen.getByText("Комментарий, на который ответили")).toBeInTheDocument();
      expect(screen.getByText("Родительский комментарий в треде")).toBeInTheDocument();
    });

    const rows = screen.getAllByTestId("comment-core");
    // Each reply is rendered as its parent comment followed by the owner's reply.
    expect(rows[0]).toHaveTextContent("Комментарий, на который ответили");
    expect(rows[1]).toHaveTextContent("Комментарий на стене");
    expect(rows[2]).toHaveTextContent("Родительский комментарий в треде");
    expect(rows[3]).toHaveTextContent("Комментарий в треде");
    // Clicking anywhere in the comment block opens its discussion and asks the
    // destination tree to scroll to and highlight this exact comment.
    fireEvent.click(screen.getByText("Комментарий на стене"));
    expect(screen.getByTestId("location")).toHaveTextContent("/profile/9/wall/12?comment=c-wall");

    fireEvent.click(screen.getByText("Комментарий в треде"));
    expect(screen.getByTestId("location")).toHaveTextContent("/thread/t1?comment=c-thread");
  });

  it("shows the empty state when both sources have no comments", async () => {
    mockFetch.mockImplementation(() => jsonResponse([]));

    render(
      <MemoryRouter>
        <ProfileCommentsTab
          userId="u1"
          profile={profile}
          currentUser={null}
          currentUsername=""
          currentUserColor=""
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Комментариев пока нет")).toBeInTheDocument();
    });
  });
});
