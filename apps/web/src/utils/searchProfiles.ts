import { apiClient } from "@/integrations/api/client";

export interface ProfileSearchResult {
  id: string;
  username: string;
  public_id?: number | null;
  display_name?: string | null;
  avatar_url?: string | null;
}

/**
 * User lookup for the @-mention autocomplete (and ShareSheet's recipient
 * search). Goes through the dedicated mention-search endpoint, which already
 * applies privacy (search flags, mention policy, blocks, anonymous mode) and
 * resolves avatars through the server-side AvatarFor rule.
 *
 * No client-side cache: the result carries privacy-resolved avatars/visibility
 * and must not outlive a profile or privacy edit while the user is typing.
 */
export const searchProfiles = async (
  query: string,
  signal?: AbortSignal,
): Promise<ProfileSearchResult[]> => {
  const q = query.trim().replace(/^@+/, "");
  try {
    const response = await apiClient.request<ProfileSearchResult[]>(
      `/api/v1/profiles/search?q=${encodeURIComponent(q)}&limit=8`,
      { signal },
    );
    const data: unknown = response.data;
    return Array.isArray(data) ? (data as ProfileSearchResult[]) : [];
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") return [];
    console.error("Error searching users:", error);
    return [];
  }
};
