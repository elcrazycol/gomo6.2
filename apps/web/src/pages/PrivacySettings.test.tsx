import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import PrivacySettings from "./PrivacySettings";

const requestMock = vi.fn();
vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: (...args: unknown[]) => requestMock(...args) },
}));

const settings = {
  preset: "public",
  anonymous_mode: false,
  profile_visibility: "everyone",
  avatar_visibility: "everyone",
  banner_visibility: "everyone",
  bio_visibility: "everyone",
  counters_visibility: "everyone",
  join_date_visibility: "everyone",
  public_id_visibility: "everyone",
  badges_visibility: "everyone",
  theme_visibility: "everyone",
  online_visibility: "everyone",
  last_seen_visibility: "everyone",
  threads_visibility: "everyone",
  replies_visibility: "everyone",
  wall_visibility: "everyone",
  likes_given_visibility: "everyone",
  likes_received_visibility: "everyone",
  reactions_visibility: "everyone",
  albums_visibility: "everyone",
  stories_visibility: "everyone",
  gifts_visibility: "everyone",
  achievements_visibility: "everyone",
  stats_visibility: "everyone",
  avatar_history_visibility: "everyone",
  friends_visibility: "everyone",
  subscribers_visibility: "everyone",
  subscriptions_visibility: "everyone",
  communities_visibility: "everyone",
  roles_visibility: "everyone",
  search_users: true,
  search_content: true,
  search_by_username: true,
  search_by_public_id: true,
  search_engines: true,
  wall_posts_policy: "everyone",
  dm_policy: "everyone",
  mentions_policy: "everyone",
  follows_policy: "everyone",
  invites_policy: "everyone",
  replies_policy: "everyone",
  show_detailed_stats: false,
  stats_metrics: {
    garma: false,
    posts: false,
    threads: false,
    postLikes: false,
    threadLikes: false,
    replies: false,
    time: false,
  },
  strip_metadata: true,
};

const payload = { preset: "public", anonymous_mode: false, settings };

const renderPage = () =>
  render(
    <MemoryRouter>
      <PrivacySettings />
    </MemoryRouter>,
  );

describe("PrivacySettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requestMock.mockResolvedValue({ success: true, data: payload });
  });

  it("loads the current settings and shows the presets", async () => {
    renderPage();

    await waitFor(() => expect(screen.getByText("Публичный")).toBeInTheDocument());
    expect(screen.getByText("Приватный профиль")).toBeInTheDocument();
    expect(screen.getByText("Анонимный режим")).toBeInTheDocument();
    expect(screen.getByText("Сохранено")).toBeInTheDocument();
    expect(requestMock).toHaveBeenCalledWith("/api/v1/privacy/settings");
  });

  it("applies a preset after confirmation", async () => {
    const user = userEvent.setup();
    requestMock.mockResolvedValueOnce({ success: true, data: payload });
    requestMock.mockResolvedValueOnce({ success: true, data: { ...payload, preset: "private" } });

    renderPage();
    await waitFor(() => expect(screen.getByText("Приватный профиль")).toBeInTheDocument());

    await user.click(screen.getByText("Приватный профиль"));
    await waitFor(() => expect(screen.getByText("Применить пресет?")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Применить" }));

    await waitFor(() =>
      expect(requestMock).toHaveBeenLastCalledWith("/api/v1/privacy/settings", {
        method: "PUT",
        body: JSON.stringify({ preset: "private" }),
      }),
    );
  });

  it("saves manual edits as a custom preset", async () => {
    const user = userEvent.setup();
    requestMock.mockResolvedValueOnce({ success: true, data: payload });
    requestMock.mockResolvedValue({ success: true, data: { ...payload, preset: "custom" } });

    renderPage();
    await waitFor(() => expect(screen.getByText("Публичный")).toBeInTheDocument());

    // Open «Профиль» and switch the avatar audience to «Никто».
    await user.click(screen.getByRole("button", { name: /^Профиль/ }));
    const avatarRow = screen.getByText("Аватар").closest("div")?.parentElement?.parentElement;
    expect(avatarRow).not.toBeNull();
    await user.click(withinRow(avatarRow as HTMLElement, "Никто"));

    await waitFor(() => expect(screen.getByText("Несохранённые изменения")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const [, options] = requestMock.mock.calls.at(-1) as [string, { body: string }];
      const body = JSON.parse(options.body) as { preset: string; settings: typeof settings };
      expect(body.preset).toBe("custom");
      expect(body.settings.avatar_visibility).toBe("nobody");
    });
  });
});

/** Finds a «Никто» / «Друзья» / «Все» segment inside one control row. */
const withinRow = (row: HTMLElement, label: string) => {
  const matches = Array.from(row.querySelectorAll("button")).filter(
    (button) => button.textContent?.trim() === label,
  );
  if (matches.length === 0) throw new Error(`no «${label}» button in row`);
  return matches[matches.length - 1];
};
