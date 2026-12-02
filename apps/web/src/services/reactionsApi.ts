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

export interface ReactionDetails {
  reactions: ReactionGroup[];
  users: ReactionUser[];
  count: number;
  has_more?: boolean;
}

const endpoint = (isThread: boolean, id: string, suffix: string) =>
  `/api/v1/${isThread ? "threads" : "posts"}/${encodeURIComponent(id)}/${suffix}`;

const unwrap = <T>(response: { data: T | T[] | null }): T => {
  const data = response.data;
  return (Array.isArray(data) ? data[0] : data) as T;
};

export const reactionsApi = {
  async set(isThread: boolean, id: string, choice: ReactionChoice): Promise<void> {
    await apiClient.rawRequest(endpoint(isThread, id, "reaction"), {
      method: "PUT",
      body: JSON.stringify(choice),
    });
  },

  async remove(isThread: boolean, id: string): Promise<void> {
    await apiClient.rawRequest(endpoint(isThread, id, "reaction"), { method: "DELETE" });
  },

  async details(
    isThread: boolean,
    id: string,
    selected?: ReactionChoice,
    page?: { limit: number; offset: number },
  ): Promise<ReactionDetails> {
    const query = new URLSearchParams();
    if (selected && "custom_emoji_id" in selected) {
      query.set("custom_emoji_id", selected.custom_emoji_id);
    } else if (selected && "emoji" in selected) {
      query.set("emoji", selected.emoji);
    }
    if (page) {
      query.set("limit", String(page.limit));
      query.set("offset", String(page.offset));
    }
    const suffix = query.size ? `?${query.toString()}` : "";
    const response = await apiClient.rawRequest<ReactionDetails>(
      `${endpoint(isThread, id, "reactions")}${suffix}`,
    );
    return unwrap(response) ?? { reactions: [], users: [], count: 0 };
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
