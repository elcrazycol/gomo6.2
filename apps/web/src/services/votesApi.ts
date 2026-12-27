import { apiClient } from "@/integrations/api/client";

export type VoteKind = "thread" | "wall" | "comment" | "wall_comment";
export type VoteValue = -1 | 0 | 1;

export interface VoteState {
  vote_score: number;
  my_vote: VoteValue;
  upvotes_count?: number;
  downvotes_count?: number;
}

export interface VoteStateWithId extends VoteState {
  id: string;
}

export interface VoteUser {
  id: string;
  username: string;
  display_name?: string | null;
  public_id?: number | null;
  avatar_url?: string | null;
  nickname_emoji_id?: string | null;
}

export interface VoteSide {
  users: VoteUser[];
  count: number;
  has_more: boolean;
}

export interface VoteDetails {
  content_id: string;
  kind: string;
  vote_score: number;
  my_vote: VoteValue;
  upvotes_count: number;
  downvotes_count: number;
  upvoters?: VoteSide;
  downvoters?: VoteSide;
}

export interface VoteDetailsOptions {
  value?: 1 | -1;
  limit?: number;
  offset?: number;
}

const normalizeSide = (raw: unknown): VoteSide | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as { users?: VoteUser[]; count?: number; has_more?: boolean };
  return {
    users: Array.isArray(value.users) ? value.users : [],
    count: Number(value.count ?? 0),
    has_more: Boolean(value.has_more),
  };
};

const collectionFor = (kind: VoteKind) => {
  switch (kind) {
    case "wall":
      return "wall-posts";
    case "wall_comment":
      return "wall-comments";
    case "comment":
      return "posts";
    default:
      return "threads";
  }
};

const batchConfigFor = (kind: VoteKind) => {
  switch (kind) {
    case "wall":
      return { fn: "get_wall_post_votes_batch", key: "post_ids", idField: "post_id" };
    case "wall_comment":
      return { fn: "get_wall_comment_votes_batch", key: "comment_ids", idField: "comment_id" };
    case "comment":
      return { fn: "get_post_votes_batch", key: "post_ids", idField: "post_id" };
    default:
      return { fn: "get_thread_votes_batch", key: "thread_ids", idField: "thread_id" };
  }
};

const unwrap = <T>(response: { data: T | T[] | null }): T => {
  const data = response.data;
  return (Array.isArray(data) ? data[0] : data) as T;
};

const normalizeVote = (raw: unknown): VoteValue => {
  const n = Number(raw);
  return n === 1 ? 1 : n === -1 ? -1 : 0;
};

/** Up/down votes for threads, wall posts, thread comments and wall comments. */
export const votesApi = {
  async set(kind: VoteKind, id: string, value: VoteValue): Promise<VoteState> {
    const response = await apiClient.rawRequest<VoteState>(
      `/api/v1/${collectionFor(kind)}/${encodeURIComponent(id)}/vote`,
      {
        method: "PUT",
        body: JSON.stringify({ value }),
      },
    );
    const data = unwrap<VoteState | null>(response);
    return {
      vote_score: Number(data?.vote_score ?? 0),
      my_vote: normalizeVote(data?.my_vote ?? value),
      upvotes_count: data?.upvotes_count,
      downvotes_count: data?.downvotes_count,
    };
  },

  async details(kind: VoteKind, id: string, options: VoteDetailsOptions = {}): Promise<VoteDetails> {
    const query = new URLSearchParams();
    if (options.value === 1 || options.value === -1) query.set("value", String(options.value));
    if (options.limit) query.set("limit", String(options.limit));
    if (options.offset) query.set("offset", String(options.offset));
    const suffix = query.size ? `?${query.toString()}` : "";
    const response = await apiClient.rawRequest<Record<string, unknown>>(
      `/api/v1/${collectionFor(kind)}/${encodeURIComponent(id)}/votes${suffix}`,
    );
    const data = (response.data ?? {}) as Record<string, unknown>;
    return {
      content_id: String(data.content_id ?? id),
      kind: String(data.kind ?? kind),
      vote_score: Number(data.vote_score ?? 0),
      my_vote: normalizeVote(data.my_vote ?? 0),
      upvotes_count: Number(data.upvotes_count ?? 0),
      downvotes_count: Number(data.downvotes_count ?? 0),
      upvoters: normalizeSide(data.upvoters),
      downvoters: normalizeSide(data.downvoters),
    };
  },

  async batch(kind: VoteKind, ids: string[], userId: string | null): Promise<VoteStateWithId[]> {
    if (ids.length === 0) return [];
    // Optional-auth RPCs answer 200 with guest-shaped my_vote=0 when no
    // credential is presented. After a reload the in-memory token is empty
    // while the session lives in HttpOnly cookies — restore it first so a
    // logged-in viewer's own vote is never cached as 0.
    if (!apiClient.getToken() && apiClient.getCSRFToken()) {
      await apiClient.tryRefreshToken();
    }
    const cfg = batchConfigFor(kind);
    // The authenticated viewer identity comes from the HttpOnly cookie; the
    // user_uuid param is kept for compatibility and ignored server-side.
    const query = new URLSearchParams({
      [cfg.key]: ids.join(","),
      ...(userId ? { user_uuid: userId } : {}),
    });
    const response = await apiClient.rawRequest<Array<Record<string, unknown>>>(
      `/api/rpc/${cfg.fn}?${query.toString()}`,
    );
    const rows = Array.isArray(response.data)
      ? response.data
      : response.data
        ? [response.data as unknown as Record<string, unknown>]
        : [];
    return rows.map((row) => ({
      id: String(row[cfg.idField] ?? ""),
      vote_score: Number(row.vote_score ?? 0),
      my_vote: normalizeVote(row.my_vote ?? 0),
      upvotes_count: Number(row.upvotes_count ?? 0),
      downvotes_count: Number(row.downvotes_count ?? 0),
    }));
  },
};
