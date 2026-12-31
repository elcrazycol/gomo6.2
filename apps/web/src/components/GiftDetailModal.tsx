import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { GiftDetailPanel } from "@/components/GiftDetailPanel";
import { GiftUpgradeDialog } from "@/components/GiftUpgradeDialog";
import { useAuth } from "@/hooks/useAuth";
import { useGiftDetailByRecord } from "@/hooks/useGiftDetailData";
import { giftImageUrl, storageUrl } from "@/utils/storage";

interface GiftDetailModalProps {
  giftId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const avatarUrl = (url?: string | null) => {
  if (!url) return null;
  return storageUrl("post-images", url) || url;
};

/**
 * The standard gift-detail dialog (same GiftDetailPanel as the profile gifts
 * tab / messenger / shared gift page), opened from the nickname gift.
 */
export function GiftDetailModal({ giftId, open, onOpenChange }: GiftDetailModalProps) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { data: gift, isLoading } = useGiftDetailByRecord(giftId, open);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const isOwner = Boolean(user?.id && gift && gift.recipient_id === user.id);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          hideClose
          className="!w-[calc(100%-28px)] !max-w-[360px] rounded-2xl sm:rounded-2xl p-0 gap-0 overflow-hidden"
        >
          {gift ? (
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
          ) : isLoading ? (
            <div className="h-[420px] animate-pulse bg-muted/30" />
          ) : (
            <div className="px-6 py-10 text-center text-sm text-muted-foreground">
              Подарок не найден
            </div>
          )}
        </DialogContent>
      </Dialog>

      {gift && isOwner && (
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
    </>
  );
}
