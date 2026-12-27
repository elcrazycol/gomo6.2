import { describe, it, expect } from "vitest";
import {
  buildWrappedStoryStyle,
  buildWrappedStoryText,
  wrappedAchievementToTrophy,
  WRAPPED_STORY_MAX_TEXT,
  type WrappedStats,
} from "./wrapped";

const stats: WrappedStats = {
  year: 2026,
  generated_at: "2026-12-27T00:00:00Z",
  threads: 4,
  thread_replies: 12,
  wall_posts: 3,
  wall_comments: 5,
  posts: 7,
  comments: 17,
  likes_received: 20,
  likes_given: 8,
  friends_made: 2,
  gifts_received: 1,
  gifts_sent: 3,
  drops_earned: 150,
  drops_spent: 45,
  active_days: 40,
  best_streak: 6,
  top_board_name: "Технологии",
  top_board_slug: "tech",
  top_board_threads: 3,
  most_viewed_post: {
    kind: "thread",
    id: "thread-1",
    public_id: 315,
    title: "Как собрать ПК",
    excerpt: "Подробный гайд",
    href: "/g/tech/thread/315",
    views: 345,
    upvotes: 17,
  },
  most_upvoted_post: {
    kind: "wall_post",
    id: "wall-1",
    public_id: 77,
    title: "Мой сетап",
    excerpt: "Стол и полка",
    href: "/profile/42/wall/77",
    views: 90,
    upvotes: 42,
  },
  rarest_achievement: {
    group_key: "b_tenure",
    title: "achievements.b_tenure.title",
    name_key: "achievements.b_tenure.3.name",
    icon: "clock",
    kind: "milestone",
    level: 3,
    owner_share: 1.2,
    level_images: { "3": "/art.png" },
  },
  achievements_earned: 5,
};

const t = ((key: string, opts?: Record<string, unknown>) =>
  `${key}:${opts?.count ?? opts?.year ?? opts?.name ?? ""}`) as unknown as Parameters<
  typeof buildWrappedStoryText
>[1];

describe("wrapped utils", () => {
  it("builds a story text with every non-zero summary line", () => {
    const text = buildWrappedStoryText(stats, t);
    expect(text).toContain("wrapped.storyPosts:7");
    expect(text).toContain("wrapped.storyComments:17");
    expect(text).toContain("wrapped.storyLikes:20");
    expect(text).toContain("wrapped.storyFriends:2");
    expect(text).toContain("wrapped.storyGifts:4");
    expect(text).toContain("wrapped.storyDrops:150");
    expect(text).toContain("wrapped.storyDropsSpent:45");
    expect(text).toContain("wrapped.storyTopBoard:Технологии");
    expect(text).toContain("wrapped.storyStreak:6");
    expect(text).toContain("wrapped.storyAchievements:5");
    expect(Array.from(text).length).toBeLessThanOrEqual(WRAPPED_STORY_MAX_TEXT);
    // Private chat/E2E counts must never appear in the story payload.
    expect(text.toLowerCase()).not.toContain("message");
    expect(text.toLowerCase()).not.toContain("сообщени");
  });

  it("omits optional zero lines", () => {
    const sparse = {
      ...stats,
      likes_received: 0,
      friends_made: 0,
      gifts_received: 0,
      gifts_sent: 0,
      drops_earned: 0,
      drops_spent: 0,
      top_board_slug: "",
      best_streak: 0,
      achievements_earned: 0,
    };
    const text = buildWrappedStoryText(sparse, t);
    expect(text).not.toContain("storyLikes");
    expect(text).not.toContain("storyFriends");
    expect(text).not.toContain("storyGifts");
    expect(text).not.toContain("storyDrops");
    expect(text).not.toContain("storyTopBoard");
    expect(text).not.toContain("storyStreak");
    expect(text).not.toContain("storyAchievements");
  });

  it("returns the wrapped story style template", () => {
    expect(buildWrappedStoryStyle(2026)).toEqual({
      preset: "graphite",
      align: "left",
      template: "wrapped",
      year: 2026,
    });
  });
});

describe("wrappedAchievementToTrophy", () => {
  it("maps the rarest badge payload onto the shared trophy model", () => {
    const trophy = wrappedAchievementToTrophy(stats.rarest_achievement!);
    expect(trophy.kind).toBe("milestone");
    expect(trophy.groupKey).toBe("b_tenure");
    expect(trophy.level).toBe(3);
    expect(trophy.ownerShare).toBe(1.2);
    expect(trophy.tier).toBe("legendary");
    expect(trophy.nameKey).toBe("achievements.b_tenure.3.name");
    expect(trophy.customArtUrl).toBe("/art.png");
  });
});
