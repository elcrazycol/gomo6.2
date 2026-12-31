import { useState } from "react";
import { storageUrl } from "@/utils/storage";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { ProfileHoverCard } from "@/components/ProfileHoverCard";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AtSign, Gift, MoreHorizontal, Pin, PinOff, Share2, User } from "lucide-react";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { GiftBackdropFill, type GiftBackdropData } from "@/components/GiftBackdrop";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { ShareSheet } from "@/components/share/ShareSheet";
import { giftShareTitle, giftShareUrl } from "@/utils/giftShare";
import "./GiftDetailPanel.css";

interface GiftDetailPanelProps {
  isUpgraded: boolean;
  isUpgradable?: boolean;
  backdrop?: GiftBackdropData | null;
  giftLayerName?: string | null;
  giftLayerImageUrl?: string | null;
  backgroundLayerImageUrl?: string | null;
  symbolLayerImageUrl?: string | null;
  giftLayerRarity?: number | null;
  backgroundLayerRarity?: number | null;
  symbolLayerRarity?: number | null;
  giftImageUrl?: string | null;
  giftName?: string;
  senderId?: string;
  senderUsername?: string;
  senderAvatarUrl?: string | null;
  isAnonymous: boolean;
  price?: number;
  message?: string;
  createdAt: string;
  onUpgrade?: () => void;
  upgradeCost?: number;
  upgrading?: boolean;
  isOwnProfile?: boolean;
  isPinned?: boolean;
  inNickname?: boolean;
  preferencesBusy?: boolean;
  onTogglePin?: () => void;
  onToggleNickname?: () => void;
  /** `user_gifts.id` — enables the share link + «Поделиться» menu item. */
  giftRecordId?: string;
}

const resolveUrl = (url?: string | null) => {
  if (!url) return null;
  if (url.startsWith("http")) return url;
  return storageUrl("gift-layers", url);
};

export function GiftDetailPanel({
  isUpgraded,
  isUpgradable,
  backdrop,
  giftLayerName,
  giftLayerImageUrl,
  backgroundLayerImageUrl,
  symbolLayerImageUrl,
  giftLayerRarity,
  backgroundLayerRarity,
  symbolLayerRarity,
  giftImageUrl,
  giftName,
  senderId,
  senderUsername,
  senderAvatarUrl,
  isAnonymous,
  price,
  message,
  createdAt,
  onUpgrade,
  upgradeCost,
  upgrading,
  isOwnProfile,
  isPinned = false,
  inNickname = false,
  preferencesBusy = false,
  onTogglePin,
  onToggleNickname,
  giftRecordId,
}: GiftDetailPanelProps) {
  const [shareOpen, setShareOpen] = useState(false);
  const bgUrl = resolveUrl(backgroundLayerImageUrl);
  const symUrl = resolveUrl(symbolLayerImageUrl);
  const giftUrl = isUpgraded ? resolveUrl(giftLayerImageUrl) : giftImageUrl;
  const showUpgrade = !isUpgraded && isUpgradable && isOwnProfile && onUpgrade;
  const showModelRow = isUpgraded && (giftLayerName != null || giftLayerRarity != null);
  const showBackdropRow = isUpgraded && (backdrop != null || bgUrl != null || backgroundLayerRarity != null);

  return (
    <div className="gift-detail-panel">
      <div className="gift-detail-hero">
        {(giftRecordId || (isOwnProfile && (onTogglePin || onToggleNickname))) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={preferencesBusy}
                aria-label="Действия с подарком"
                style={backdrop ? { color: backdrop.text_color } : undefined}
                className="absolute right-1.5 top-1.5 z-20 inline-flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent opacity-55 shadow-none outline-none transition-opacity hover:opacity-100 focus-visible:opacity-100 disabled:opacity-30"
              >
                <MoreHorizontal className="h-[18px] w-[18px]" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[172px]">
              {onTogglePin && (
                <DropdownMenuItem onSelect={onTogglePin}>
                  {isPinned ? (
                    <PinOff className="h-4 w-4" />
                  ) : (
                    <Pin className="h-4 w-4" />
                  )}
                  {isPinned ? "Открепить" : "Закрепить"}
                </DropdownMenuItem>
              )}
              {onToggleNickname && (
                <DropdownMenuItem onSelect={onToggleNickname}>
                  <AtSign className="h-4 w-4" />
                  {inNickname ? "Убрать из никнейма" : "В никнейм"}
                </DropdownMenuItem>
              )}
              {giftRecordId && (
                <DropdownMenuItem onSelect={() => setShareOpen(true)}>
                  <Share2 className="h-4 w-4" />
                  Поделиться
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {backdrop ? (
          <GiftBackdropFill backdrop={backdrop} />
        ) : bgUrl ? (
          <img src={bgUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="absolute inset-0 bg-muted" />
        )}

        {symUrl && (
          <div
            className="absolute inset-0 z-[1]"
            style={{
              backgroundImage: `url(${symUrl})`,
              backgroundRepeat: "repeat",
              backgroundSize: "80px 80px",
              backgroundPosition: "center",
              opacity: 0.3,
            }}
          />
        )}

        <div className="gift-detail-hero-art">
          {giftUrl ? (
            <img src={giftUrl} alt={giftName || "Подарок"} />
          ) : (
            <Gift className="h-16 w-16 text-muted-foreground" />
          )}
        </div>
      </div>

      <div className="gift-detail-info">
        <div>
          <h3 className="gift-detail-title">{giftName || "Подарок"}</h3>
          <p className="gift-detail-subtitle">
            <span>{formatShortRelativeTime(new Date(createdAt))}</span>
            {price != null && !isUpgraded && (
              <>
                <span className="gift-detail-dot">·</span>
                <span className="gift-detail-price-inline">
                  <CurrencyIcon kind="drops" className="h-3 w-3" />
                  {price} {formatDropsLabel(price)}
                </span>
              </>
            )}
          </p>
        </div>

        {(showModelRow || showBackdropRow) && (
          <div className="gift-detail-rows">
            {showModelRow && (
              <div className="gift-detail-row">
                <span className="gift-detail-row-key">Модель</span>
                <span className="gift-detail-row-value">
                  <b>{giftLayerName || "Модель"}</b>
                  {giftLayerRarity != null && (
                    <span className="gift-detail-row-chance">{giftLayerRarity}%</span>
                  )}
                </span>
              </div>
            )}
            {showBackdropRow && (
              <div className="gift-detail-row">
                <span className="gift-detail-row-key">Фон</span>
                <span className="gift-detail-row-value">
                  <span className="gift-detail-swatch">
                    {backdrop ? (
                      <GiftBackdropFill backdrop={backdrop} />
                    ) : bgUrl ? (
                      <img src={bgUrl} alt="" className="h-full w-full object-cover" />
                    ) : null}
                  </span>
                  <b>{backdrop?.name || "Фон"}</b>
                  {(backdrop?.weight != null || backgroundLayerRarity != null) && (
                    <span className="gift-detail-row-chance">
                      {backdrop?.weight ?? backgroundLayerRarity}%
                    </span>
                  )}
                </span>
              </div>
            )}
          </div>
        )}

        {senderId && !isAnonymous ? (
          <ProfileHoverCard userId={senderId}>
            <a
              href={`/profile/${senderId}`}
              onClick={(e) => e.preventDefault()}
              className="gift-detail-sender"
            >
              <span className="gift-detail-sender-avatar">
                {senderAvatarUrl ? (
                  <img src={senderAvatarUrl} alt="" />
                ) : (
                  <User className="h-3.5 w-3.5 text-muted-foreground" />
                )}
              </span>
              <span className="gift-detail-sender-name">
                {senderUsername || "Пользователь"}
              </span>
            </a>
          </ProfileHoverCard>
        ) : (
          <div className="gift-detail-sender">
            <span className="gift-detail-sender-avatar">
              <User className="h-3.5 w-3.5 text-muted-foreground" />
            </span>
            <span className="gift-detail-sender-name text-muted-foreground">Анонимно</span>
          </div>
        )}

        {message && <p className="gift-detail-message">{message}</p>}

        {showUpgrade && (
          <button
            onClick={onUpgrade}
            disabled={upgrading}
            className="gift-detail-upgrade"
          >
            {upgrading
              ? "Улучшение..."
              : upgradeCost != null
                ? `Улучшить за ${upgradeCost} ${formatDropsLabel(upgradeCost)}`
                : "Улучшить"}
          </button>
        )}
      </div>
      {giftRecordId && (
        <ShareSheet
          open={shareOpen}
          onOpenChange={setShareOpen}
          sendText={giftShareUrl(giftRecordId)}
          url={giftShareUrl(giftRecordId)}
          title={giftShareTitle(giftName)}
        />
      )}
    </div>
  );
}
