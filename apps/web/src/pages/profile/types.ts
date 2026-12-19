import { useFileDrop } from "@/hooks/useFileDrop";

/** Raw row returned by /profiles. */
export interface Profile {
  id: string;
  public_id?: number | null;
  username: string;
  display_name?: string | null;
  nickname_emoji_id?: string | null;
  bio: string | null;
  bio_json?: unknown;
  bio_attachments?: unknown;
  flair?: string | null;
  pronouns?: string | null;
  is_anonymous: boolean;
  /** Official notification account: no DMs, read-only thread. */
  is_service?: boolean;
  thread_count: number;
  post_count: number;
  wall_post_count: number;
  comment_count: number;
  likes_received_count: number;
  views_received_count: number;
  garma: number;
  drops: number;
  created_at: string;
  avatar_url?: string | null;
  /** True when the avatar is an animated (video) clip. */
  avatar_animated?: boolean;
  background_url?: string | null;
  background_variant?: string;
  theme_enabled?: boolean;
  theme_tokens?: Record<string, string> | null;
  account_number?: number | null;
  is_online?: boolean;
  last_seen?: string | null;
  /** Presence hidden by privacy (owner sees own dot; others get nothing). */
  presence_hidden?: boolean;
  /** Raw API column name for the row returned by /profiles. */
  last_seen_at?: string | null;
  /** The owner blocked the viewer: the row is an identity-only shell and the
   * page must not render any content (server already stripped it). */
  content_hidden?: boolean;
  /** The viewer blocked this profile — drives «Разблокировать». */
  blocked_by_me?: boolean;
}

/** Raw user_achievements join row type is re-exported from `@/utils/trophies`. */

export interface AvatarHistoryItem {
  id: string;
  avatar_url: string;
  is_current: boolean;
  is_animated?: boolean;
}

/** Visibility flags returned by the owner's privacy endpoint. Field names match
 * the API; values may be absent for rows created before the columns existed. */
export interface ProfilePrivacyData {
  show_last_seen?: boolean;
  show_online_status?: boolean;
  show_profile_wall?: boolean;
  allow_wall_posts_from_others?: boolean;
  wall_posts_policy?: "everyone" | "friends" | "nobody";
  show_threads_tab?: boolean;
  show_profile_stats?: boolean;
  show_detailed_stats?: boolean;
  stats_visibility?: Record<string, boolean>;
  private_profile?: boolean;
  private_hide_avatar?: boolean;
  private_hide_wall?: boolean;
  private_hide_threads?: boolean;
  private_hide_stats?: boolean;
  private_hide_friends?: boolean;
  private_hide_gifts?: boolean;
  private_hide_achievements?: boolean;
}

/** Drag & drop handlers for the avatar upload zone — derived from the shared
 * useFileDrop hook so the contract lives in exactly one place. */
export type AvatarDragHandlers = ReturnType<typeof useFileDrop>["dragHandlers"];