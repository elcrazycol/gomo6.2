import { render, screen, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { TelegramSearchPanel } from "./TelegramSearchPanel";
import {
  clearRecentSearchItems,
  getRecentSearchItems,
  recentFromBoard,
  recentFromUser,
  recordSearchVisit,
} from "@/utils/searchHistory";
import type { GlobalSearchResult } from "@/utils/globalSearch";

const EMPTY_RESULTS: GlobalSearchResult = {
  users: [],
  boards: [],
  threads: [],
  posts: [],
  wall_posts: [],
};

describe("TelegramSearchPanel", () => {
  beforeEach(() => {
    clearRecentSearchItems();
  });

  it("renders quick-peer circles and recent items when query is empty (Telegram Screenshot 2)", () => {
    recordSearchVisit(
      recentFromUser({ id: "u1", public_id: 10, username: "durov", display_name: "Pavel Durov" }),
    );
    recordSearchVisit(
      recentFromBoard({ id: "b1", slug: "anime", name: "Аниме", is_gomosub: true }),
    );

    const onNavigateHref = vi.fn();
    render(
      <MemoryRouter>
        <TelegramSearchPanel
          query=""
          loading={false}
          results={EMPTY_RESULTS}
          onNavigateHref={onNavigateHref}
          onShowAllResults={vi.fn()}
        />
      </MemoryRouter>,
    );

    // Quick peer circles strip is mounted
    expect(screen.getByTestId("search-quick-peers")).toBeInTheDocument();
    // Recent section header & clear button
    expect(screen.getByText("Недавние")).toBeInTheDocument();

    // Clicking "Очистить все" wipes recent history
    fireEvent.click(screen.getByTestId("search-clear-recents"));
    expect(getRecentSearchItems()).toHaveLength(0);
    expect(screen.queryByTestId("search-quick-peers")).not.toBeInTheDocument();
  });

  it("shows both matching recents and global search hits when typing (Telegram Screenshot 3)", () => {
    recordSearchVisit(
      recentFromUser({
        id: "u1",
        public_id: 1,
        username: "durov_russia",
        display_name: "Павел Дуров",
      }),
    );

    const results: GlobalSearchResult = {
      users: [
        { id: "u2", public_id: 2, username: "durov", display_name: "Pavel Durov" },
      ],
      boards: [
        { id: "b1", slug: "durovs_code", name: "Durov's Code", is_gomosub: true },
      ],
      threads: [],
      posts: [],
      wall_posts: [],
    };

    const onNavigateHref = vi.fn();
    render(
      <MemoryRouter>
        <TelegramSearchPanel
          query="durov"
          loading={false}
          results={results}
          onNavigateHref={onNavigateHref}
          onShowAllResults={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Недавние")).toBeInTheDocument();
    expect(screen.getByText("Глобальный поиск")).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.textContent === "Durov's Code")).toBeInTheDocument();
  });

  it("filters global search results by switching capsule tabs and records visits on click", () => {
    const results: GlobalSearchResult = {
      users: [{ id: "u1", public_id: 7, username: "alice", display_name: "Alice" }],
      boards: [{ id: "b1", slug: "music", name: "Музыка", is_gomosub: true }],
      threads: [],
      posts: [],
      wall_posts: [],
    };

    const onNavigateHref = vi.fn();
    const onShowAllResults = vi.fn();

    render(
      <MemoryRouter>
        <TelegramSearchPanel
          query="mu"
          loading={false}
          results={results}
          onNavigateHref={onNavigateHref}
          onShowAllResults={onShowAllResults}
        />
      </MemoryRouter>,
    );

    // Switch to Boards tab
    fireEvent.click(screen.getByTestId("search-tab-boards"));
    expect(screen.queryByText("Alice")).not.toBeInTheDocument();
    const boardLink = screen.getByRole("link", { name: /Музыка/i });
    expect(boardLink).toBeInTheDocument();

    // Clicking the board records it in recent search history
    fireEvent.click(boardLink);
    expect(onNavigateHref).toHaveBeenCalledWith("/g/music", false);
    expect(getRecentSearchItems()[0]?.key).toBe("board:b1");

    // "Показать все результаты" forwards the active category
    fireEvent.click(screen.getByText("Показать все результаты"));
    expect(onShowAllResults).toHaveBeenCalledWith("boards");
  });
});
