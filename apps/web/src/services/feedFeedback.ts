import { apiClient } from "@/integrations/api/client";

/** Records «не интересно» for a feed item. Returns true on success. */
export const submitNotInterested = async (
  itemType: "thread" | "wall_post",
  itemId: string,
): Promise<boolean> => {
  try {
    await apiClient.rawRequest("/api/v1/feed/feedback", {
      method: "POST",
      body: JSON.stringify({ item_type: itemType, item_id: itemId }),
    });
    return true;
  } catch {
    return false;
  }
};
