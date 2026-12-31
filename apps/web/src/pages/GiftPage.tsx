import { useState } from "react";
import { useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Gift } from "lucide-react";

import { GiftDetailPanel } from "@/components/GiftDetailPanel";
import { GiftUpgradeDialog } from "@/components/GiftUpgradeDialog";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { useAuth } from "@/hooks/useAuth";
import { useGiftDetailByRecord } from "@/hooks/useGiftDetailData";
import { giftImageUrl, storageUrl } from "@/utils/storage";

const avatarUrl = (url?: string | null) => {
  if (!url) return null;
  return storageUrl("post-images", url) || url;
};

/**
 * Standalone shared-gift page (`/gift/:giftRecordId`). Renders the exact same
 * GiftDetailPanel used in the profile dialog and the messenger, so a shared
 * link always opens the same gift card.
 */
export default function GiftPage() {
  const { giftId = "" } = useParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { data: gift, isLoading } = useGiftDetailByRecord(giftId || undefined, Boolean(giftId));
  const [upgradeOpen, setUpgradeOpen] = useState(false);

  const isOwner = Boolean(user?.id && gift && gift.recipient_id === user.id);

  if (isLoading) {
    return (
      <main className="mx-auto w-full max-w-[392px] p-4">
        <div className="h-[480px] animate-pulse rounded-2xl border border-border/60 bg-muted/40" />
      </main>
    );
  }

  if (!gift) {
    return (
      <main className="mx-auto w-full max-w-[392px] p-4">
        <div className="flex flex-col items-center justify-center rounded-2xl border border-border/60 bg-card px-6 py-14 text-center">
          <Gift className="mb-3 h-9 w-9 text-muted-foreground/60" />
          <h1 className="text-base font-semibold">Подарок не найден</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Ссылка устарела или подарок скрыт настройками приватности.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-[392px] p-4">
      <ContentEnter>
        <div className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-sm">
          <GiftDetailPanel
            giftRecordId={gift.id}
            isUpgraded={gift.is_upgraded}
            isUpgradable={gift.is_gift_upgradable}
            giftLayerName={gift.gift_layer_name}
            giftLayerImageUrl={gift.gift_layer_image_url}
            backgroundLayerImageUrl={gift.background_layer_image_url}
            backdrop={gift.backdrop}
            symbolLayerImageUrl={gift.symbol_layer_image_url}
            giftLayerRarity={gift.gift_layer_rarity}
            backgroundLayerRarity={gift.background_layer_rarity}
            symbolLayerRarity={gift.symbol_layer_rarity}
            giftImageUrl={giftImageUrl(gift.gift_image_url)}
            giftName={gift.gift_name}
            senderId={gift.sender_id}
            senderUsername={gift.sender_username}
            senderAvatarUrl={avatarUrl(gift.sender_avatar_url)}
            isAnonymous={gift.is_anonymous}
            price={gift.gift_price}
            message={gift.message}
            createdAt={gift.created_at}
            onUpgrade={isOwner ? () => setUpgradeOpen(true) : undefined}
            upgradeCost={gift.gift_upgrade_cost ?? undefined}
            isOwnProfile={isOwner}
          />
        </div>
      </ContentEnter>

      {isOwner && (
        <GiftUpgradeDialog
          open={upgradeOpen}
          onOpenChange={setUpgradeOpen}
          gift={{
            recordId: gift.id,
            giftId: gift.gift_id,
            giftName: gift.gift_name,
            imageUrl: gift.gift_image_url,
            upgradeCost: gift.gift_upgrade_cost ?? undefined,
          }}
          onUpgraded={() => {
            queryClient.invalidateQueries({ queryKey: ["gift-detail-by-record", gift.id] });
            queryClient.invalidateQueries({ queryKey: ["msg-gift-link", gift.id] });
            queryClient.invalidateQueries({ queryKey: ["msg-gift-detail"] });
            queryClient.invalidateQueries({ queryKey: ["messenger-gift-card"] });
          }}
        />
      )}
    </main>
  );
}
