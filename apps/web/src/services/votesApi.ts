import { apiClient } from "@/integrations/api/client";

export type VoteKind = "thread" | "wall";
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

const collectionFor = (kind: VoteKind) => (kind === "wall" ? "wall-posts" : "threads");

const unwrap = <T>(response: { data: T | T[] | null }): T => {
  const data = response.data;
  return (Array.isArray(data) ? data[0] : data) as T;
};

const normalizeVote = (raw: unknown): VoteValue => {
  const n = Number(raw);
  return n === 1 ? 1 : n === -1 ? -1 : 0;
};

/** Up/down votes for threads and wall posts (Reddit-style). */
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

  async batch(kind: VoteKind, ids: string[], userId: string | null): Promise<VoteStateWithId[]> {
    if (ids.length === 0) return [];
    const functionName = kind === "wall" ? "get_wall_post_votes_batch" : "get_thread_votes_batch";
    const idKey = kind === "wall" ? "post_ids" : "thread_ids";
    // The authenticated viewer identity comes from the HttpOnly cookie; the
    // user_uuid param is kept for compatibility and ignored server-side.
    const query = new URLSearchParams({
      [idKey]: ids.join(","),
      ...(userId ? { user_uuid: userId } : {}),
    });
    const response = await apiClient.rawRequest<Array<Record<string, unknown>>>(
      `/api/rpc/${functionName}?${query.toString()}`,
    );
    const rows = Array.isArray(response.data)
      ? response.data
      : response.data
        ? [response.data as unknown as Record<string, unknown>]
        : [];
    return rows.map((row) => {
      const id = String(kind === "wall" ? row.post_id ?? "" : row.thread_id ?? "");
      return {
        id,
        vote_score: Number(row.vote_score ?? 0),
        my_vote: normalizeVote(row.my_vote ?? 0),
        upvotes_count: Number(row.upvotes_count ?? 0),
        downvotes_count: Number(row.downvotes_count ?? 0),
      };
    });
  },
};
