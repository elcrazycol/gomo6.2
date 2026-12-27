import type { TFunction } from "i18next";
import type { StoryTextStyle } from "@/types/stories";
import {
  trophyArt,
  trophyTier,
  uploadedTrophyArt,
  type Trophy,
} from "@/utils/trophies";

/** A top owner-authored post (thread or profile-wall post) of the year. */
export interface WrappedPost {
  kind: "thread" | "wall_post" | string;
  id: string;
  public_id?: number | null;
  title: string;
  excerpt?: string;
  href: string;
  views: number;
  upvotes: number;
}

/** The rarest owned badge of the year (milestone level or hand-granted award). */
export interface WrappedAchievement {
  group_key: string;
  title?: string;
  name?: string;
  name_key?: string;
  icon: string;
  kind: "milestone" | "award" | string;
  level: number;
  owner_share?: number | null;
  image_url?: string;
  level_images?: Record<string, string>;
}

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
  most_viewed_post?: WrappedPost | null;
  most_upvoted_post?: WrappedPost | null;
  rarest_achievement?: WrappedAchievement | null;
  achievements_earned: number;
}

export const WRAPPED_STORY_MAX_TEXT = 1024;

/** Map the rarest badge payload onto the shared trophy model so the Wrapped
 *  slide renders the same hex face, icon and rarity glow as the profile wall. */
export function wrappedAchievementToTrophy(a: WrappedAchievement): Trophy {
  const ownerShare =
    typeof a.owner_share === "number" && Number.isFinite(a.owner_share)
      ? a.owner_share
      : null;
  const titleKey = a.title?.startsWith("achievements.") ? a.title : undefined;
  const nameKey = a.name_key?.startsWith("achievements.") ? a.name_key : undefined;
  const level = a.level > 0 ? a.level : 1;
  return {
    key: `wrapped:${a.group_key}:${level}`,
    kind: a.kind === "award" ? "award" : "milestone",
    groupKey: a.group_key,
    icon: a.icon || "sparkles",
    artUrl: trophyArt(a.group_key, level, a.level_images, a.image_url),
    customArtUrl: uploadedTrophyArt(level, a.level_images, a.image_url),
    level,
    maxLevel: 1,
    nameKey,
    titleKey,
    name: a.name || a.title || a.group_key,
    description: "",
    ownerShare,
    tier: trophyTier(ownerShare),
  };
}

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
  if (stats.achievements_earned > 0) {
    lines.push(t("wrapped.storyAchievements", { count: stats.achievements_earned }));
  }
  lines.push("", t("wrapped.storyFooter"));
  const text = lines.join("\n").trim();
  if (text.length <= WRAPPED_STORY_MAX_TEXT) return text;
  return Array.from(text).slice(0, WRAPPED_STORY_MAX_TEXT).join("").trim();
}

export function buildWrappedStoryStyle(year: number): StoryTextStyle {
  return { preset: "graphite", align: "left", template: "wrapped", year };
}
