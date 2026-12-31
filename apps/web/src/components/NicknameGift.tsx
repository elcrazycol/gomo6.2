import { useState } from "react";
import { Gift } from "lucide-react";
import { GiftBackdropFill } from "./GiftBackdrop";
import { GiftDetailModal } from "./GiftDetailModal";
import { giftImageUrl } from "@/utils/storage";
import type { NicknameGiftSummary } from "@/utils/profileSummaryLoader";

interface NicknameGiftProps {
  gift: NicknameGiftSummary;
  className?: string;
  /** Match the surrounding inline badge size (e.g. h-[25px] w-[25px]). */
  sizeClassName?: string;
}

/**
 * The gift a user placed «В никнейм» — a tiny square tile rendered inline next
 * to the nickname emoji/badges. Clicking it opens the same GiftDetailPanel
 * modal used everywhere else (profile gifts tab / messenger / gift page).
 */
export function NicknameGift({ gift, className, sizeClassName }: NicknameGiftProps) {
  const [open, setOpen] = useState(false);
  const isUpgraded = Boolean(gift.is_upgraded);
  const modelUrl = isUpgraded ? giftImageUrl(gift.gift_layer_image_url) : null;
  const imageUrl = modelUrl ?? giftImageUrl(gift.gift_image_url);
  const backgroundUrl =
    isUpgraded && !gift.backdrop ? giftImageUrl(gift.background_layer_image_url) : null;
  const hasTileBackground = Boolean(gift.backdrop || backgroundUrl);
  const name = gift.gift_name || "Подарок";
  const title = gift.gift_layer_name ? `${name} · ${gift.gift_layer_name}` : name;

  return (
    <>
      <span
        role="button"
        tabIndex={0}
        title={title}
        aria-label={`${title} — открыть подарок`}
        data-testid="nickname-gift"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        className={`relative inline-flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[0.3em] align-middle select-none transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
          sizeClassName ?? "h-[1.25em] w-[1.25em]"
        } ${hasTileBackground ? "" : "bg-muted/50"} ${className ?? ""}`}
      >
        {gift.backdrop ? (
          <GiftBackdropFill backdrop={gift.backdrop} />
        ) : backgroundUrl ? (
          <img
            src={backgroundUrl}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover"
            draggable={false}
          />
        ) : null}
        {imageUrl ? (
          <img
            src={imageUrl}
            alt=""
            aria-hidden="true"
            className="relative z-[1] h-full w-full object-contain p-[8%]"
            draggable={false}
          />
        ) : (
          <Gift className="relative z-[1] h-[62%] w-[62%] text-muted-foreground" />
        )}
      </span>
      {open && (
        <GiftDetailModal giftId={gift.id} open={open} onOpenChange={setOpen} />
      )}
    </>
  );
}
