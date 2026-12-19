import { apiClient } from "@/integrations/api/client";

export type ReactionChoice =
  | { emoji: string; custom_emoji_id?: never }
  | { emoji?: never; custom_emoji_id: string };

export interface ReactionSettings {
  base_emoji: string;
  base_custom_emoji_id?: string;
  quick_custom_emoji_ids: string[];
}

export interface ReactionGroup {
  emoji: string;
  custom_emoji_id?: string;
  count: number;
}

export interface ReactionUser {
  id: string;
  username: string;
  display_name?: string | null;
  public_id?: number | null;
  avatar_url?: string | null;
}

export interface ReactionSummary {
  reactions: ReactionGroup[];
  my_reaction: ReactionChoice | null;
  users?: ReactionUser[];
  count?: number;
  has_more?: boolean;
}

export type ReactionDetails = ReactionSummary;

/** The entity kind a reaction belongs to. Checkbox legacy: `boolean` target
 * (isThread) is still accepted by the API helpers below. */
export type ReactionKind = "post" | "thread" | "wall";

const resolveKind = (target: boolean | ReactionKind): ReactionKind =>
  typeof target === "boolean" ? (target ? "thread" : "post") : target;

const collectionFor = (kind: ReactionKind) =>
  kind === "wall" ? "wall-posts" : kind === "thread" ? "threads" : "posts";

const endpoint = (target: boolean | ReactionKind, id: string, suffix: string) =>
  `/api/v1/${collectionFor(resolveKind(target))}/${encodeURIComponent(id)}/${suffix}`;

const unwrap = <T>(response: { data: T | T[] | null }): T => {
  const data = response.data;
  return (Array.isArray(data) ? data[0] : data) as T;
};

const normalizeChoice = (raw: unknown): ReactionChoice | null => {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { emoji?: unknown; custom_emoji_id?: unknown };
  const custom = typeof value.custom_emoji_id === "string" ? value.custom_emoji_id : "";
  if (custom) return { custom_emoji_id: custom };
  const emoji = typeof value.emoji === "string" ? value.emoji : "";
  if (emoji) return { emoji };
  return null;
};

const normalizeSummary = (raw: unknown, fallback?: Partial<ReactionSummary>): ReactionSummary => {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const reactions = Array.isArray(value.reactions)
    ? (value.reactions as ReactionGroup[]).map((group) => ({
        emoji: typeof group.emoji === "string" ? group.emoji : "",
        ...(group.custom_emoji_id ? { custom_emoji_id: group.custom_emoji_id } : {}),
        count: Number(group.count ?? 0),
      }))
    : fallback?.reactions ?? [];
  return {
    reactions,
    my_reaction: "my_reaction" in value
      ? normalizeChoice(value.my_reaction)
      : fallback?.my_reaction ?? null,
    ...(Array.isArray(value.users) ? { users: value.users as ReactionUser[] } : {}),
    ...(typeof value.count === "number" ? { count: value.count } : {}),
    ...(typeof value.has_more === "boolean" ? { has_more: value.has_more } : {}),
  };
};

export const reactionsApi = {
  async set(target: boolean | ReactionKind, id: string, choice: ReactionChoice): Promise<ReactionSummary> {
    const response = await apiClient.rawRequest<unknown>(endpoint(target, id, "reaction"), {
      method: "PUT",
      body: JSON.stringify(choice),
    });
    return normalizeSummary(unwrap(response), { my_reaction: choice });
  },

  async remove(target: boolean | ReactionKind, id: string): Promise<ReactionSummary> {
    const response = await apiClient.rawRequest<unknown>(endpoint(target, id, "reaction"), {
      method: "DELETE",
    });
    return normalizeSummary(unwrap(response), { my_reaction: null });
  },

  /** Public aggregate chips + the viewer's own reaction (no audience list). */
  async list(target: boolean | ReactionKind, id: string): Promise<ReactionSummary> {
    const response = await apiClient.rawRequest<unknown>(endpoint(target, id, "reactions"));
    return normalizeSummary(unwrap(response));
  },

  /** Author-only audience details, optionally paginated for one reaction. */
  async details(
    target: boolean | ReactionKind,
    id: string,
    selected?: ReactionChoice,
    page?: { limit: number; offset: number },
  ): Promise<ReactionDetails> {
    const query = new URLSearchParams();
    if (selected && "custom_emoji_id" in selected && selected.custom_emoji_id) {
      query.set("custom_emoji_id", selected.custom_emoji_id);
    } else if (selected && "emoji" in selected && selected.emoji) {
      query.set("emoji", selected.emoji);
    }
    if (page) {
      query.set("limit", String(page.limit));
      query.set("offset", String(page.offset));
    }
    const suffix = query.size ? `?${query.toString()}` : "";
    const response = await apiClient.rawRequest<unknown>(
      `${endpoint(target, id, "reactions")}${suffix}`,
    );
    return normalizeSummary(unwrap(response));
  },

  async getSettings(): Promise<ReactionSettings> {
    const response = await apiClient.rawRequest<ReactionSettings>("/api/v1/user/reaction-settings");
    return unwrap(response) ?? {
      base_emoji: "❤️",
      quick_custom_emoji_ids: [],
    };
  },

  async updateSettings(settings: ReactionSettings): Promise<ReactionSettings> {
    const response = await apiClient.rawRequest<ReactionSettings>("/api/v1/user/reaction-settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    });
    return unwrap(response) ?? settings;
  },
};
