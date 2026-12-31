import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/integrations/api/client";
import { giftImageUrl, storageUrl } from "@/utils/storage";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { UserAvatar } from "@/components/UserAvatar";
import { GiftBackdropFill, type GiftBackdropData } from "@/components/GiftBackdrop";
import type { GiftMessageData } from "./MessageContent";
import "./GiftMessage.css";

export interface GiftMessageGiftDetail {
  id: string;
  gift_id: string;
  sender_id?: string | null;
  recipient_id: string;
  message?: string | null;
  gift_name?: string | null;
  gift_image_url?: string | null;
  gift_price?: number | null;
  recipient_username?: string | null;
  recipient_display_name?: string | null;
  recipient_avatar_url?: string | null;
  is_upgraded: boolean;
  gift_layer_image_url?: string | null;
  background_layer_image_url?: string | null;
  symbol_layer_image_url?: string | null;
  backdrop?: GiftBackdropData | null;
}

export interface GiftMessageRecipient {
  id?: string | null;
  username?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
}

interface GiftMessageCardProps {
  data: GiftMessageData;
  isMine: boolean;
  peer?: GiftMessageRecipient;
  me: { id: string; username?: string };
  sentAt: string;
  formatTime: (value: string) => string;
  onOpen: (target: { giftId: string; recordId?: string; recipientId?: string }) => void;
}

const resolveLayerUrl = (value?: string | null): string | null => {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  return storageUrl("gift-layers", value) || value;
};

/**
 * Telegram-style standalone gift message: a slim system pill ("Вы отправили
 * подарок за N дропсов") above a large card with the gift artwork, the
 * recipient line and a "Посмотреть" button that opens the detail dialog.
 *
 * The chat payload snapshots name/price/recipient so the card paints instantly;
 * the single-gift endpoint then keeps the live record (upgraded layers, avatar
 * and recipient privacy) in sync.
 */
export function GiftMessageCard({
  data,
  isMine,
  peer,
  me,
  sentAt,
  formatTime,
  onOpen,
}: GiftMessageCardProps) {
  const { data: detail } = useQuery({
    queryKey: ["messenger-gift-card", data.recordId ?? ""],
    queryFn: async (): Promise<GiftMessageGiftDetail | null> => {
      if (!data.recordId) return null;
      const res = await apiClient.request<GiftMessageGiftDetail>(
        `/api/v1/user_gifts/${data.recordId}`,
      );
      return (res.data as GiftMessageGiftDetail | null) ?? null;
    },
    enabled: Boolean(data.recordId),
    staleTime: 0,
    refetchOnWindowFocus: true,
    gcTime: 10 * 60 * 1000,
  });

  const giftName = detail?.gift_name || data.giftName || "Подарок";
  const price = detail?.gift_price ?? data.price;
  const isUpgraded = Boolean(detail?.is_upgraded);
  const baseImage = giftImageUrl(detail?.gift_image_url ?? data.imageUrl);
  const giftLayer = isUpgraded ? resolveLayerUrl(detail?.gift_layer_image_url) : null;
  const backgroundLayer = isUpgraded ? resolveLayerUrl(detail?.background_layer_image_url) : null;
  const symbolLayer = isUpgraded ? resolveLayerUrl(detail?.symbol_layer_image_url) : null;

  const recipientId = detail?.recipient_id ?? data.recipientId ?? (isMine ? peer?.id : me.id);
  const isRecipientMe = Boolean(recipientId && recipientId === me.id);
  const isRecipientPeer = Boolean(recipientId && recipientId === peer?.id);
  const recipientUsername =
    detail?.recipient_username
    ?? data.recipientUsername
    ?? (isRecipientMe ? me.username : isRecipientPeer ? peer?.username : null);
  const recipientDisplayName =
    detail?.recipient_display_name
    ?? data.recipientDisplayName
    ?? (isRecipientPeer ? peer?.displayName : null);
  const recipientAvatar =
    detail?.recipient_avatar_url
    ?? (isRecipientPeer ? peer?.avatarUrl : null);
  const recipientLabel = recipientUsername
    ? `@${recipientUsername}`
    : recipientDisplayName || (isRecipientMe ? me.username : "получателя");
  const caption = (data.message ?? detail?.message ?? "").trim();

  const priceLabel = typeof price === "number" && price > 0
    ? ` за ${price} ${formatDropsLabel(price)}`
    : "";
  const label = isMine
    ? (isRecipientMe
        ? `Вы купили подарок себе${priceLabel}`
        : `Вы отправили подарок${priceLabel}`)
    : `Вам подарили подарок${priceLabel}`;

  const handleOpen = () => {
    onOpen({ giftId: data.giftId, recordId: data.recordId, recipientId: recipientId ?? undefined });
  };

  return (
    <div className="msg-gift-system">
      <span className="msg-gift-pill">{label}</span>
      <button
        type="button"
        className="msg-gift-card-v2"
        onClick={handleOpen}
        aria-label={`${giftName} — подарок для ${recipientLabel}. Посмотреть детали`}
      >
        <span className={`msg-gift-art${isUpgraded ? " is-upgraded" : ""}`}>
          {isUpgraded && detail?.backdrop && <GiftBackdropFill backdrop={detail.backdrop} />}
          {isUpgraded && !detail?.backdrop && backgroundLayer && (
            <img className="msg-gift-art-bg" src={backgroundLayer} alt="" aria-hidden="true" />
          )}
          {isUpgraded && symbolLayer && (
            <span
              className="msg-gift-art-symbol"
              style={{ backgroundImage: `url(${symbolLayer})` }}
              aria-hidden="true"
            />
          )}
          {giftLayer || baseImage ? (
            <img
              className="msg-gift-art-gift"
              src={(giftLayer ?? baseImage) || ""}
              alt={giftName}
              decoding="async"
            />
          ) : (
            <span className="msg-gift-art-fallback" aria-hidden="true">🎁</span>
          )}
        </span>

        <span className="msg-gift-recipient">
          <span className="msg-gift-recipient-label">Подарок для</span>
          <UserAvatar
            src={recipientAvatar}
            userId={recipientId ?? undefined}
            alt={recipientUsername ?? ""}
            className="msg-gift-recipient-avatar"
          />
          <span className="msg-gift-recipient-name">{recipientLabel}</span>
        </span>

        {caption && <span className="msg-gift-caption">{caption}</span>}

        <span className="msg-gift-view-btn">Посмотреть</span>

        <span className="message-meta msg-gift-meta">
          <span className="message-time">{formatTime(sentAt)}</span>
        </span>
      </button>
    </div>
  );
}
