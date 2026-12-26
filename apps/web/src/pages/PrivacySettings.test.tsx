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
  flair_visibility: "everyone",
  counters_visibility: "everyone",
  drops_visibility: "nobody",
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
  public_avatar_url: "",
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
  show_in_leaderboard: true,
  show_pass_level: true,
  show_forward_username: true,
  wall_posts_policy: "everyone",
  dm_policy: "everyone",
  mentions_policy: "everyone",
  follows_policy: "everyone",
  invites_policy: "everyone",
  replies_policy: "everyone",
  show_detailed_stats: false,
  stats_metrics: {
    aura: false,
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

const lastBody = () => {
  const [, options] = requestMock.mock.calls.at(-1) as [string, { body: string }];
  return JSON.parse(options.body) as { preset: string; settings?: typeof settings };
};

describe("PrivacySettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requestMock.mockResolvedValue({ success: true, data: payload });
  });

  it("renders the Telegram-style list with the current values", async () => {
    renderPage();

    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /^Пресет приватности/ })).toHaveTextContent("Публичный");
    expect(screen.getByRole("button", { name: /^Аватар/ })).toHaveTextContent("Все");
    expect(screen.getByRole("button", { name: /^Флейр/ })).toHaveTextContent("Все");
    expect(screen.getByRole("button", { name: /^История аватаров/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Записи/ })).toBeInTheDocument();
    expect(requestMock).toHaveBeenCalledWith("/api/v1/privacy/settings");
  });

  it("opens a setting, picks an audience and saves a custom config", async () => {
    const user = userEvent.setup();
    requestMock.mockResolvedValueOnce({ success: true, data: payload });
    requestMock.mockResolvedValue({ success: true, data: { ...payload, preset: "custom" } });

    renderPage();
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /^Аватар/ }));
    expect(screen.getByText("Кто видит мой аватар")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Никто" }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const body = lastBody();
      expect(body.preset).toBe("custom");
      expect(body.settings?.avatar_visibility).toBe("nobody");
    });
    // Back on the list, with the new value shown.
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());
  });

  it("saves the flair visibility audience independently", async () => {
    const user = userEvent.setup();
    requestMock.mockResolvedValueOnce({ success: true, data: payload });
    requestMock.mockResolvedValue({
      success: true,
      data: { ...payload, preset: "custom", settings: { ...settings, flair_visibility: "friends" } },
    });

    renderPage();
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /^Флейр/ }));
    expect(screen.getByText("Кто видит мой флейр")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Друзья" }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const body = lastBody();
      expect(body.preset).toBe("custom");
      expect(body.settings?.flair_visibility).toBe("friends");
    });
  });

  it("toggles showing @username in forwards with Да/Нет and saves it", async () => {
    const user = userEvent.setup();
    requestMock.mockResolvedValueOnce({ success: true, data: payload });
    requestMock.mockResolvedValue({
      success: true,
      data: { ...payload, preset: "custom", settings: { ...settings, show_forward_username: false } },
    });

    renderPage();
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());
    const row = screen.getByRole("button", { name: /Показывать @username при пересылке/ });
    expect(row).toHaveTextContent("Да");

    await user.click(row);
    expect(screen.getByRole("radio", { name: "Да" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "Нет" }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const body = lastBody();
      expect(body.preset).toBe("custom");
      expect(body.settings?.show_forward_username).toBe(false);
    });
  });

  it("applies a preset from its own screen", async () => {
    const user = userEvent.setup();
    requestMock.mockResolvedValueOnce({ success: true, data: payload });
    requestMock.mockResolvedValue({ success: true, data: { ...payload, preset: "private" } });

    renderPage();
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /^Пресет приватности/ }));
    await user.click(screen.getByRole("radio", { name: "Приватный профиль" }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() =>
      expect(requestMock).toHaveBeenLastCalledWith("/api/v1/privacy/settings", {
        method: "PUT",
        body: JSON.stringify({ preset: "private" }),
      }),
    );
  });

  it("saves the avatar-history audience on its own screen", async () => {
    const user = userEvent.setup();
    requestMock.mockResolvedValueOnce({ success: true, data: payload });
    requestMock.mockResolvedValue({ success: true, data: { ...payload, preset: "custom" } });

    renderPage();
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /^История аватаров/ }));
    await user.click(screen.getByRole("radio", { name: "Друзья" }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(lastBody().settings?.avatar_history_visibility).toBe("friends"));
  });

  it("removes the public avatar from the avatar screen", async () => {
    const user = userEvent.setup();
    const withAvatar = {
      ...payload,
      settings: { ...settings, avatar_visibility: "friends", public_avatar_url: "u1/public_avatar_1.png" },
    };
    requestMock.mockResolvedValueOnce({ success: true, data: withAvatar });
    requestMock.mockResolvedValue({ success: true, data: { ...withAvatar, preset: "custom" } });

    renderPage();
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /^Аватар/ }));
    await user.click(screen.getByRole("button", { name: /Удалить публичный аватар/ }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(lastBody().settings?.public_avatar_url).toBe(""));
  });

  it("cancels without saving", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText("Приватность")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /^Аватар/ }));
    await user.click(screen.getByRole("radio", { name: "Никто" }));
    await user.click(screen.getByRole("button", { name: "Отмена" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Аватар/ })).toHaveTextContent("Все"),
    );
    expect(requestMock).not.toHaveBeenCalledWith(
      "/api/v1/privacy/settings",
      expect.objectContaining({ method: "PUT" }),
    );
  });
});
