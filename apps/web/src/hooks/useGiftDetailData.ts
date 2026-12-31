import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/integrations/api/client";
import type { GiftBackdropData } from "@/components/GiftBackdrop";

/** Shared projection of one `user_gifts` record (public single-gift endpoint). */
export interface GiftDetailItem {
  id: string;
  gift_id: string;
  sender_id?: string;
  recipient_id: string;
  message?: string;
  is_anonymous: boolean;
  created_at: string;
  gift_name?: string;
  gift_image_url?: string;
  gift_price?: number;
  sender_username?: string;
  sender_avatar_url?: string;
  recipient_username?: string;
  recipient_display_name?: string;
  recipient_avatar_url?: string;
  is_upgraded: boolean;
  is_gift_upgradable?: boolean;
  gift_upgrade_cost?: number | null;
  gift_layer_name?: string;
  gift_layer_image_url?: string;
  background_layer_image_url?: string;
  symbol_layer_image_url?: string;
  backdrop?: GiftBackdropData | null;
  gift_layer_rarity?: number;
  background_layer_rarity?: number;
  symbol_layer_rarity?: number;
  is_pinned?: boolean;
  in_nickname?: boolean;
}

export async function fetchGiftDetailByRecord(recordId: string): Promise<GiftDetailItem | null> {
  // Deep-link/reload case: the page opens with only the HttpOnly refresh cookie
  // and the readable CSRF hint (no in-memory access token yet). Without this
  // the first read goes out as a guest, and a private gift answers 404 — which
  // the API client cannot tell apart from a genuinely missing gift. Restore
  // the session token first, exactly like the batched profile summary does.
  if (!apiClient.getToken() && apiClient.getCSRFToken()) {
    await apiClient.tryRefreshToken();
  }
  const res = await apiClient.request<GiftDetailItem>(
    `/api/v1/user_gifts/${encodeURIComponent(recordId)}`,
  );
  return (res.data as GiftDetailItem | null) ?? null;
}

export function useGiftDetailByRecord(
  recordId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: ["gift-detail-by-record", recordId ?? ""],
    queryFn: () => fetchGiftDetailByRecord(recordId as string),
    staleTime: 0,
    refetchOnWindowFocus: true,
    gcTime: 10 * 60 * 1000,
    retry: false,
    enabled: enabled && Boolean(recordId),
  });
}
