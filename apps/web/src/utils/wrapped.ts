import type { TFunction } from "i18next";
import type { StoryTextStyle } from "@/types/stories";

/** Mirror of the backend `WrappedStats` payload (GET /api/v1/wrapped). */
export interface WrappedStats {
  year: number;
  generated_at: string;
  threads: number;
  thread_replies: number;
  wall_posts: number;
  wall_comments: number;
  posts: number;
  comments: number;
  likes_received: number;
  likes_given: number;
  friends_made: number;
  gifts_received: number;
  gifts_sent: number;
  drops_earned: number;
  drops_spent: number;
  active_days: number;
  best_streak: number;
  top_board_name?: string;
  top_board_slug?: string;
  top_board_threads: number;
}

export const WRAPPED_STORY_MAX_TEXT = 1024;

/**
 * Builds the story text for a Gomo Wrapped publication. Kept short enough for
 * the stories API's 1024-rune limit and deliberately contains only aggregate
 * numbers the owner chose to publish (never private message content).
 */
export function buildWrappedStoryText(stats: WrappedStats, t: TFunction): string {
  const lines: string[] = [
    t("wrapped.storyPosts", { count: stats.posts }),
    t("wrapped.storyComments", { count: stats.comments }),
  ];
  if (stats.likes_received > 0) {
    lines.push(t("wrapped.storyLikes", { count: stats.likes_received }));
  }
  if (stats.friends_made > 0) {
    lines.push(t("wrapped.storyFriends", { count: stats.friends_made }));
  }
  const gifts = stats.gifts_received + stats.gifts_sent;
  if (gifts > 0) {
    lines.push(t("wrapped.storyGifts", { count: gifts }));
  }
  if (stats.drops_earned > 0 || stats.drops_spent > 0) {
    lines.push(t("wrapped.storyDrops", { count: stats.drops_earned }));
    if (stats.drops_spent > 0) {
      lines.push(t("wrapped.storyDropsSpent", { count: stats.drops_spent }));
    }
  }
  if (stats.top_board_slug) {
    lines.push(
      t("wrapped.storyTopBoard", {
        name: stats.top_board_name || stats.top_board_slug,
      }),
    );
  }
  if (stats.best_streak > 1) {
    lines.push(t("wrapped.storyStreak", { count: stats.best_streak }));
  }
  lines.push("", t("wrapped.storyFooter"));
  const text = lines.join("\n").trim();
  if (text.length <= WRAPPED_STORY_MAX_TEXT) return text;
  return Array.from(text).slice(0, WRAPPED_STORY_MAX_TEXT).join("").trim();
}

export function buildWrappedStoryStyle(year: number): StoryTextStyle {
  return { preset: "graphite", align: "left", template: "wrapped", year };
}
