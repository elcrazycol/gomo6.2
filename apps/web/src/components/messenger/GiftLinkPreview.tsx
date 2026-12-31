import { useState } from "react";
import { Gift } from "lucide-react";
import { GiftBackdropFill, giftBackdropCssVars } from "@/components/GiftBackdrop";
import { GiftDetailModal } from "@/components/GiftDetailModal";
import { useGiftDetailByRecord } from "@/hooks/useGiftDetailData";
import { giftImageUrl } from "@/utils/storage";
import "./GiftLinkPreview.css";

const resolveLayer = (url?: string | null): string | null => {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  return giftImageUrl(url);
};

const displayGiftName = (name?: string | null) => {
  const trimmed = (name ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "podarok") return "Подарок";
  return trimmed;
};

/**
 * Telegram-style rich link preview for `/gift/:id` — the full message-width
 * card with the gift backdrop, large collectible artwork and a «Посмотреть»
 * action that opens the shared GiftDetailPanel overlay.
 */
export function GiftLinkPreview({ giftId }: { giftId: string }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useGiftDetailByRecord(giftId);
  if (isLoading) return <span className="msg-gift-link-skeleton" aria-hidden="true" />;
  if (!data) return null;

  const isUpgraded = Boolean(data.is_upgraded);
  const baseImage = giftImageUrl(data.gift_image_url);
  const modelImage = isUpgraded ? resolveLayer(data.gift_layer_image_url) : null;
  const artImage = modelImage ?? baseImage;
  const legacyBackground =
    isUpgraded && !data.backdrop ? resolveLayer(data.background_layer_image_url) : null;
  const title = displayGiftName(data.gift_name);
  const model = isUpgraded ? data.gift_layer_name : null;
  const backdrop = data.backdrop ?? null;

  return (
    <div
      className={`msg-gift-link-preview${backdrop ? " has-backdrop" : legacyBackground ? " has-image-bg" : ""}`}
      style={backdrop ? giftBackdropCssVars(backdrop) : undefined}
    >
      {backdrop ? (
        <GiftBackdropFill backdrop={backdrop} />
      ) : legacyBackground ? (
        <img className="msg-gift-link-bg" src={legacyBackground} alt="" aria-hidden="true" />
      ) : null}

      <div className="msg-gift-link-inner">
        <div className="msg-gift-link-head">
          <span className="msg-gift-link-site">gomo6</span>
          <span className="msg-gift-link-name">{title}</span>
          {model && <span className="msg-gift-link-model">{model}</span>}
        </div>

        <div className="msg-gift-link-art">
          {artImage ? (
            <img
              className="msg-gift-link-art-img"
              src={artImage}
              alt={title}
              loading="lazy"
              decoding="async"
            />
          ) : (
            <Gift className="msg-gift-link-art-fallback" aria-hidden="true" />
          )}
        </div>

        <button
          type="button"
          className="msg-gift-link-view"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }}
        >
          Посмотреть
        </button>
      </div>

      {open && (
        <GiftDetailModal giftId={giftId} open={open} onOpenChange={setOpen} />
      )}
    </div>
  );
}
