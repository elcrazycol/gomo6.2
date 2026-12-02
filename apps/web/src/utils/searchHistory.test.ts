import { beforeEach, describe, expect, it } from "vitest";
import {
  clearRecentSearchItems,
  filterRecentSearchItems,
  getQuickPeerItems,
  getRecentSearchItems,
  recentFromBoard,
  recentFromPost,
  recentFromThread,
  recentFromUser,
  recentFromWallPost,
  recordSearchVisit,
  removeRecentSearchItem,
} from "./searchHistory";

describe("searchHistory", () => {
  beforeEach(() => {
    clearRecentSearchItems();
  });

  it("records visits, deduplicates by kind+id, and moves re-visited items to the top", () => {
    const alice = recentFromUser({
      id: "u1",
      username: "alice",
      display_name: "Алиса",
    });
    const board = recentFromBoard({
      id: "b1",
      slug: "anime",
      name: "Аниме",
      is_gomosub: true,
    });

    recordSearchVisit(alice);
    recordSearchVisit(board);
    expect(getRecentSearchItems().map((i) => i.key)).toEqual(["board:b1", "user:u1"]);

    // Re-visiting Alice moves her back to position 0 without duplicating
    recordSearchVisit(alice);
    expect(getRecentSearchItems().map((i) => i.key)).toEqual(["user:u1", "board:b1"]);
  });

  it("removes a single item and clears all items", () => {
    recordSearchVisit(recentFromUser({ id: "u1", username: "alice" }));
    recordSearchVisit(recentFromUser({ id: "u2", username: "bob" }));

    removeRecentSearchItem("user:u1");
    expect(getRecentSearchItems().map((i) => i.id)).toEqual(["u2"]);

    clearRecentSearchItems();
    expect(getRecentSearchItems()).toEqual([]);
  });

  it("formats users with and without distinct display_name", () => {
    const withDisplay = recentFromUser({
      id: "u1",
      public_id: 10,
      username: "durov_russia",
      display_name: "Павел Дуров",
    });
    expect(withDisplay.title).toBe("Павел Дуров");
    expect(withDisplay.subtitle).toBe("@durov_russia");
    expect(withDisplay.href).toBe("/profile/10");

    const handleOnly = recentFromUser({
      id: "u2",
      username: "alice",
    });
    expect(handleOnly.title).toBe("@alice");
    expect(handleOnly.subtitle).toBe("");
  });

  it("normalises boards, threads, posts and wall posts", () => {
    const gomo = recentFromBoard({
      id: "b1",
      slug: "cinema",
      name: "Кино",
      description: "Фильмы и сериалы",
      is_gomosub: true,
    });
    expect(gomo.href).toBe("/g/cinema");
    expect(gomo.subtitle).toContain("g/cinema");

    const thread = recentFromThread({
      id: "t1",
      public_id: 42,
      title: "Лучший фильм года",
      content: "Обсуждаем новинки",
      created_at: "",
      updated_at: "",
      board_id: "b1",
      board_slug: "cinema",
      board_name: "Кино",
      board_is_gomosub: true,
    });
    expect(thread.href).toBe("/g/cinema/thread/42");
    expect(thread.subtitle).toContain("Кино");

    const post = recentFromPost({
      id: "p1",
      content: "Согласен на все сто",
      created_at: "",
      thread_id: "t1",
      thread_public_id: 42,
      thread_title: "Лучший фильм года",
      board_id: "b1",
      board_slug: "cinema",
      board_name: "Кино",
      board_is_gomosub: false,
      username: "neo",
    });
    expect(post.href).toBe("/thread/42");
    expect(post.subtitle).toContain("@neo");

    const wall = recentFromWallPost({
      id: "w1",
      public_id: 7,
      title: "Заметка",
      content: "Привет стена",
      created_at: "",
      updated_at: "",
      author_username: "morpheus",
      wall_user_id: "u9",
    });
    expect(wall.href).toBe("/profile/u9/wall/7");
  });

  it("filters recents instantaneously by query and category", () => {
    recordSearchVisit(
      recentFromUser({ id: "u1", username: "durov", display_name: "Pavel Durov" }),
    );
    recordSearchVisit(
      recentFromBoard({ id: "b1", slug: "durovs_code", name: "Durov's Code", is_gomosub: true }),
    );
    recordSearchVisit(
      recentFromUser({ id: "u2", username: "wumpus", display_name: "Wumpus" }),
    );

    const allDurov = filterRecentSearchItems(getRecentSearchItems(), "@durov", "all");
    expect(allDurov.map((i) => i.key)).toEqual(["board:b1", "user:u1"]);

    const onlyUsers = filterRecentSearchItems(getRecentSearchItems(), "durov", "users");
    expect(onlyUsers.map((i) => i.key)).toEqual(["user:u1"]);
  });

  it("extracts only users and boards for the quick peer circle strip", () => {
    recordSearchVisit(recentFromUser({ id: "u1", username: "alice" }));
    recordSearchVisit(
      recentFromThread({
        id: "t1",
        title: "Тред",
        content: "",
        created_at: "",
        updated_at: "",
        board_id: "b1",
        board_slug: "b",
        board_name: "B",
      }),
    );
    recordSearchVisit(recentFromBoard({ id: "b1", slug: "tech", name: "Tech" }));

    const peers = getQuickPeerItems(getRecentSearchItems());
    expect(peers.map((p) => p.key)).toEqual(["board:b1", "user:u1"]);
  });
});
