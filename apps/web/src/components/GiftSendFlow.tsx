import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { X } from "lucide-react";
import { DropsBalance } from "@/components/DropsBalance";
import { giftImageUrl } from "@/utils/storage";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import type { GiftCatalogItem } from "@/components/GiftCard";
import { GiftMessageCard } from "@/components/messenger/GiftMessage";
import { formatTime } from "@/components/messenger/utils";
import type { GiftMessageData } from "@/components/messenger/MessageContent";
import "./GiftSendFlow.css";

interface GiftCatalogPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gifts: GiftCatalogItem[];
  onPick: (gift: GiftCatalogItem) => void;
}

/** Minimal Telegram-style gift catalog picker. */
export function GiftCatalogPickerDialog({
  open,
  onOpenChange,
  gifts,
  onPick,
}: GiftCatalogPickerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="!w-[calc(100%-28px)] !max-w-[380px] rounded-2xl sm:rounded-2xl p-0 gap-0 overflow-hidden"
      >
        <DialogTitle className="sr-only">Выберите подарок</DialogTitle>
        <div className="gift-picker">
          <div className="gift-picker-head">
            <h3 className="gift-picker-title">Выберите подарок</h3>
            <DropsBalance className="pointer-events-none" />
          </div>
          <div className="gift-picker-scroll">
            {gifts.length === 0 ? (
              <div className="gift-picker-empty">Каталог подарков пуст</div>
            ) : (
              <div className="gift-picker-grid">
                {gifts.map((gift) => {
                  const img = giftImageUrl(gift.image_url);
                  return (
                    <button
                      key={gift.id}
                      type="button"
                      className="gift-picker-item"
                      onClick={() => onPick(gift)}
                    >
                      <span className="gift-picker-art">
                        {img ? (
                          <img src={img} alt={gift.name} loading="lazy" decoding="async" />
                        ) : (
                          <span className="gift-picker-art-fallback">🎁</span>
                        )}
                      </span>
                      <span className="gift-picker-name">{gift.name}</span>
                      <span className="gift-picker-price">
                        {gift.price} {formatDropsLabel(gift.price)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface GiftSendDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gift: GiftCatalogItem | null;
  recipientUsername: string;
  /** Current user's username shown in the message preview pill. */
  senderUsername?: string;
  /** Buying a gift for yourself (no anonymity toggle). */
  isSelf: boolean;
  message: string;
  onMessageChange: (value: string) => void;
  isAnonymous: boolean;
  onAnonymousChange: (value: boolean) => void;
  sending: boolean;
  onConfirm: () => void;
}

/** Telegram-style send screen: live chat preview, message, hide-name and pinned submit. */
export function GiftSendDialog({
  open,
  onOpenChange,
  gift,
  recipientUsername,
  senderUsername,
  isSelf,
  message,
  onMessageChange,
  isAnonymous,
  onAnonymousChange,
  sending,
  onConfirm,
}: GiftSendDialogProps) {
  const priceLabel = gift ? `${gift.price} ${formatDropsLabel(gift.price)}` : "";
  const caption = message.trim();
  // The preview renders the exact same component and props shape as the real
  // chat bubble, so what you see here is 1:1 what appears in the messenger.
  const previewData: GiftMessageData | null = gift
    ? {
        giftId: gift.id,
        giftName: gift.name,
        imageUrl: gift.image_url,
        price: gift.price,
        recipientId: isSelf ? "__me__" : "__recipient__",
        recipientUsername,
        message: caption || undefined,
      }
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="!w-[calc(100%-28px)] !max-w-[380px] rounded-2xl sm:rounded-2xl p-0 gap-0 overflow-hidden"
      >
        <DialogTitle className="sr-only">
          {isSelf ? "Купить подарок себе" : "Отправить подарок"}
        </DialogTitle>
        <div className="gift-send-shell">
          <div className="gift-send-header">
            <h3 className="gift-send-title">
              {isSelf ? "Купить подарок" : "Подарить подарок"}
            </h3>
            <button
              type="button"
              className="gift-send-close"
              onClick={() => onOpenChange(false)}
              aria-label="Закрыть"
            >
              <X size={18} />
            </button>
          </div>

          <div className="gift-send-scroll">
            {previewData && (
              <div className="gift-send-preview pointer-events-none select-none">
                <GiftMessageCard
                  data={previewData}
                  isMine
                  peer={{
                    id: "__recipient__",
                    username: recipientUsername,
                    displayName: null,
                    avatarUrl: null,
                  }}
                  me={{ id: "__me__", username: senderUsername || recipientUsername || "" }}
                  sentAt={new Date().toISOString()}
                  formatTime={formatTime}
                  onOpen={() => {}}
                />
              </div>
            )}

            <div className="gift-send-message-row">
              <input
                value={message}
                onChange={(e) => onMessageChange(e.target.value)}
                placeholder="Сообщение"
                maxLength={500}
                aria-label="Сообщение"
                className="gift-send-message-input"
              />
            </div>

            {!isSelf && (
              <div className="gift-send-anon-section">
                <div className="gift-send-anon-row">
                  <span>Скрыть имя</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isAnonymous}
                    aria-label="Скрыть имя"
                    onClick={() => onAnonymousChange(!isAnonymous)}
                    className={`gift-send-switch${isAnonymous ? " is-on" : ""}`}
                  >
                    <span />
                  </button>
                </div>
                <p className="gift-send-anon-desc">
                  Получатель не увидит, от кого подарок. Подарок всё равно появится в твоём профиле.
                </p>
              </div>
            )}
          </div>

          <div className="gift-send-footer">
            <button
              type="button"
              className="gift-send-submit"
              onClick={onConfirm}
              disabled={sending || !gift}
            >
              {sending
                ? "Отправка…"
                : gift
                  ? `${isSelf ? "Купить" : "Подарить"} за ${priceLabel}`
                  : "Подарить"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
