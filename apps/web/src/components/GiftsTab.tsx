import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Gift, Pin } from "lucide-react";
import { storageUrl, giftImageUrl } from "@/utils/storage";
import { apiClient } from "@/integrations/api/client";
import { dispatchProfileCacheInvalidate } from "@/utils/profileCustomization";
import type { GiftCatalogItem } from "@/components/GiftCard";
import { GiftDetailPanel } from "@/components/GiftDetailPanel";
import { GiftUpgradeDialog, type GiftUpgradeTarget } from "@/components/GiftUpgradeDialog";
import { GiftCatalogPickerDialog, GiftSendDialog } from "@/components/GiftSendFlow";
import { GiftBackdropFill, type GiftBackdropData } from "@/components/GiftBackdrop";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { ContentEnter } from "@/components/motion/ContentEnter";
import { toast } from "sonner";

const MAX_PINNED_GIFTS = 6;

const sortGiftList = (list: UserGiftItem[]): UserGiftItem[] =>
  [...list].sort((a, b) => {
    const aPinned = Boolean(a.is_pinned);
    const bPinned = Boolean(b.is_pinned);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (aPinned && bPinned) {
      const aTime = a.pinned_at ? Date.parse(a.pinned_at) : 0;
      const bTime = b.pinned_at ? Date.parse(b.pinned_at) : 0;
      if (bTime !== aTime) return bTime - aTime;
    }
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });

interface UserGiftItem {
  id: string;
  gift_id: string;
  sender_id?: string;
  recipient_id: string;
  message?: string;
  is_anonymous: boolean;
  created_at: string;
  is_pinned?: boolean;
  pinned_at?: string | null;
  in_nickname?: boolean;
  is_upgraded: boolean;
  gift_layer_id?: string;
  background_layer_id?: string;
  symbol_layer_id?: string;
  upgraded_at?: string;
  gift_layer_name?: string;
  gift_layer_image_url?: string;
  background_layer_image_url?: string;
  symbol_layer_image_url?: string;
  backdrop?: GiftBackdropData | null;
  gift_layer_rarity?: number;
  background_layer_rarity?: number;
  symbol_layer_rarity?: number;
  gift_name?: string;
  gift_image_url?: string;
  gift_price?: number;
  is_gift_upgradable?: boolean;
  gift_upgrade_cost?: number;
  sender_username?: string;
  sender_avatar_url?: string;
}

interface GiftsTabProps {
  userId: string;
  isOwnProfile: boolean;
  giftCatalog: GiftCatalogItem[];
  recipientUsername: string;
  senderUsername?: string;
  onGiftSent?: () => void;
  /** Embedded in the chat profile panel: that surface already has its own
      «Подарить» button, so hide the sticky one here. */
  hideSendButton?: boolean;
}

export function GiftsTab({ userId, isOwnProfile, giftCatalog, recipientUsername, senderUsername, onGiftSent, hideSendButton = false }: GiftsTabProps) {
  const [gifts, setGifts] = useState<UserGiftItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [showCatalog, setShowCatalog] = useState(false);
  const [selectedCatalogGift, setSelectedCatalogGift] = useState<GiftCatalogItem | null>(null);
  const [showSendDialog, setShowSendDialog] = useState(false);
  const [sending, setSending] = useState(false);
  const [upgradeTarget, setUpgradeTarget] = useState<GiftUpgradeTarget | null>(null);
  const [upgradeFinished, setUpgradeFinished] = useState(false);
  const [message, setMessage] = useState("");
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [detailGift, setDetailGift] = useState<UserGiftItem | null>(null);
  const [busyGiftId, setBusyGiftId] = useState<string | null>(null);
  const pageSize = 50;

  useEffect(() => {
    setGifts([]);
    setOffset(0);
    setHasMore(true);
    loadGifts(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const loadGifts = async (currentOffset: number) => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/v1/user_gifts?recipient_id=eq.${userId}&limit=${pageSize}&offset=${currentOffset}`
      );
      const result = await res.json();
      const data = result.data || [];

      if (currentOffset === 0) {
        setGifts(sortGiftList(data));
      } else {
        setGifts((prev) => sortGiftList([...prev, ...data]));
      }
      setHasMore(data.length === pageSize);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  const loadMore = () => {
    const nextOffset = offset + pageSize;
    setOffset(nextOffset);
    loadGifts(nextOffset);
  };

  const handleSendGift = async () => {
    if (!selectedCatalogGift || sending) return;
    setSending(true);
    try {
      const { api } = await import("@/integrations/api/compat");
      const session = await api.auth.getSession();
      const token = session.data.session?.access_token;
      if (!token) return;

      const res = await fetch("/api/v1/gifts/send", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          gift_id: selectedCatalogGift.id,
          recipient_id: userId,
          message: message.trim() || undefined,
          is_anonymous: isAnonymous,
        }),
      });

      const result = await res.json();
      if (!res.ok || !result.success) {
        toast.error(result.error || "Не удалось отправить подарок");
        return;
      }

      toast.success(`Подарок «${selectedCatalogGift.name}» отправлен!`);
      setMessage("");
      setIsAnonymous(false);
      setShowSendDialog(false);
      setSelectedCatalogGift(null);
      loadGifts(0);
      onGiftSent?.();
    } catch {
      toast.error("Ошибка отправки подарка");
    } finally {
      setSending(false);
    }
  };

  const handleTogglePin = async (gift: UserGiftItem) => {
    if (busyGiftId) return;
    const nextPinned = !gift.is_pinned;
    if (nextPinned && gifts.filter((g) => g.is_pinned).length >= MAX_PINNED_GIFTS) {
      toast.error(`Можно закрепить не больше ${MAX_PINNED_GIFTS} подарков`);
      return;
    }
    setBusyGiftId(gift.id);
    try {
      await apiClient.request(`/api/v1/gifts/${gift.id}/pin`, {
        method: "PUT",
        body: JSON.stringify({ pinned: nextPinned }),
      });
      const pinnedAt = nextPinned ? new Date().toISOString() : null;
      setGifts((prev) =>
        sortGiftList(
          prev.map((item) =>
            item.id === gift.id
              ? { ...item, is_pinned: nextPinned, pinned_at: pinnedAt }
              : item,
          ),
        ),
      );
      setDetailGift((prev) =>
        prev && prev.id === gift.id
          ? { ...prev, is_pinned: nextPinned, pinned_at: pinnedAt }
          : prev,
      );
      toast.success(nextPinned ? "Подарок закреплён" : "Подарок откреплён");
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : "Не удалось изменить закрепление";
      toast.error(msg);
    } finally {
      setBusyGiftId(null);
    }
  };

  const handleToggleNickname = async (gift: UserGiftItem) => {
    if (busyGiftId) return;
    const nextEnabled = !gift.in_nickname;
    setBusyGiftId(gift.id);
    try {
      await apiClient.request(`/api/v1/gifts/${gift.id}/nickname`, {
        method: "PUT",
        body: JSON.stringify({ in_nickname: nextEnabled }),
      });
      setGifts((prev) =>
        prev.map((item) => {
          if (nextEnabled) return { ...item, in_nickname: item.id === gift.id };
          return item.id === gift.id ? { ...item, in_nickname: false } : item;
        }),
      );
      setDetailGift((prev) => {
        if (!prev) return prev;
        if (nextEnabled) return { ...prev, in_nickname: prev.id === gift.id };
        return prev.id === gift.id ? { ...prev, in_nickname: false } : prev;
      });
      // The nickname gift lives in the shared profile summary — refresh it so
      // the badge next to the nickname updates immediately for this viewer.
      dispatchProfileCacheInvalidate(userId);
      toast.success(
        nextEnabled ? "Подарок теперь в никнейме" : "Подарок убран из никнейма",
      );
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : "Не удалось изменить подарок в никнейме";
      toast.error(msg);
    } finally {
      setBusyGiftId(null);
    }
  };

  // Sender avatars live in the public post-images bucket — NOT the gift-layers
  // bucket that gift images/upgrade layers use.
  const avatarUrl = (url?: string) => {
    if (!url) return null;
    return storageUrl("post-images", url) || url;
  };

  // Nothing (not a spinner) until the first load settles — the header loading
  // bar is the indicator, and the grid then fades in.
  if (loading && gifts.length === 0) return null;

  return (
    <ContentEnter className="relative pt-3">
      {gifts.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
          <Gift className="w-10 h-10 mb-3 opacity-50" />
          <p>Подарков пока нет</p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Telegram-style collection grid: plain square tiles with the gift
              artwork; upgraded gifts compose their background/symbol/gift
              layers inside the same square. */}
          <div className="grid grid-cols-3 md:grid-cols-4 gap-2">
            {gifts.map((gift) => {
              const baseImg = giftImageUrl(gift.gift_image_url);
              const resolveLayer = (url?: string | null) => {
                if (!url) return null;
                return url.startsWith("http") ? url : storageUrl("gift-layers", url);
              };
              const isUpgraded = Boolean(gift.is_upgraded);
              const bgImg = isUpgraded ? resolveLayer(gift.background_layer_image_url) : null;
              const symImg = isUpgraded ? resolveLayer(gift.symbol_layer_image_url) : null;
              const layerImg = isUpgraded ? resolveLayer(gift.gift_layer_image_url) : null;
              const mainImg = layerImg ?? baseImg;
              return (
                <div key={gift.id} className="relative aspect-square">
                  <button
                    type="button"
                    onClick={() => setDetailGift(gift)}
                    aria-label={gift.gift_name || "Подарок"}
                    className="absolute inset-0 h-full w-full overflow-hidden rounded-xl border border-border/60 bg-muted/40 transition-colors hover:border-primary/35 hover:bg-muted/60"
                  >
                    {gift.backdrop ? (
                      <GiftBackdropFill backdrop={gift.backdrop} />
                    ) : bgImg ? (
                      <img
                        src={bgImg}
                        alt=""
                        aria-hidden="true"
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                    ) : null}
                    {symImg && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 opacity-35"
                        style={{
                          backgroundImage: `url(${symImg})`,
                          backgroundRepeat: "repeat",
                          backgroundSize: "46px 46px",
                          backgroundPosition: "center",
                        }}
                      />
                    )}
                    {mainImg ? (
                      <img
                        src={mainImg}
                        alt={gift.gift_name || "Подарок"}
                        className="relative z-[1] h-full w-full object-contain p-2"
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className="relative z-[1] flex h-full w-full items-center justify-center">
                        <Gift className="h-7 w-7 text-muted-foreground" />
                      </div>
                    )}
                  </button>
                  {gift.is_pinned && (
                    <span
                      aria-label="Закреплённый подарок"
                      style={
                        gift.backdrop?.text_color
                          ? { color: gift.backdrop.text_color }
                          : undefined
                      }
                      className="pointer-events-none absolute left-2.5 top-2.5 z-10 inline-flex text-muted-foreground opacity-50"
                    >
                      <Pin className="h-3.5 w-3.5 fill-current" strokeWidth={2} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                onClick={loadMore}
                disabled={loading}
                className="text-sm text-muted-foreground hover:text-primary transition-colors"
              >
                {loading ? "Загрузка..." : "Показать ещё"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Sticky "Подарить" button — on your own profile it buys the gift for
          yourself (it lands on this profile and in «Заметки»). */}
      {!hideSendButton && giftCatalog.length > 0 && (
        <div className="sticky bottom-4 left-0 right-0 z-40 pt-4 pointer-events-none">
          <div className="flex justify-center pointer-events-auto">
            <Button onClick={() => setShowCatalog(true)} className="shadow-lg">
              Подарить
            </Button>
          </div>
        </div>
      )}

      {/* Gift detail dialog */}
      <Dialog open={!!detailGift} onOpenChange={(open) => { if (!open) setDetailGift(null); }}>
        <DialogContent
          hideClose
          className="!w-[calc(100%-28px)] !max-w-[360px] rounded-2xl sm:rounded-2xl p-0 gap-0 overflow-hidden"
        >
          {detailGift && (
            <GiftDetailPanel
              giftRecordId={detailGift.id}
              isUpgraded={detailGift.is_upgraded}
              isUpgradable={detailGift.is_gift_upgradable}
              giftLayerName={detailGift.gift_layer_name}
              giftLayerImageUrl={detailGift.gift_layer_image_url}
              backgroundLayerImageUrl={detailGift.background_layer_image_url}
              backdrop={detailGift.backdrop}
              symbolLayerImageUrl={detailGift.symbol_layer_image_url}
              giftLayerRarity={detailGift.gift_layer_rarity}
              backgroundLayerRarity={detailGift.background_layer_rarity}
              symbolLayerRarity={detailGift.symbol_layer_rarity}
              giftImageUrl={giftImageUrl(detailGift.gift_image_url)}
              giftName={detailGift.gift_name}
              senderId={detailGift.sender_id}
              senderUsername={detailGift.sender_username}
              senderAvatarUrl={avatarUrl(detailGift.sender_avatar_url)}
              isAnonymous={detailGift.is_anonymous}
              price={detailGift.gift_price}
              message={detailGift.message}
              createdAt={detailGift.created_at}
              onUpgrade={isOwnProfile ? () => {
                setUpgradeFinished(false);
                setUpgradeTarget({
                  recordId: detailGift.id,
                  giftId: detailGift.gift_id,
                  giftName: detailGift.gift_name,
                  imageUrl: detailGift.gift_image_url,
                  upgradeCost: detailGift.gift_upgrade_cost,
                });
              } : undefined}
              upgradeCost={detailGift.gift_upgrade_cost}
              isOwnProfile={isOwnProfile}
              isPinned={Boolean(detailGift.is_pinned)}
              inNickname={Boolean(detailGift.in_nickname)}
              preferencesBusy={busyGiftId === detailGift.id}
              onTogglePin={
                isOwnProfile ? () => void handleTogglePin(detailGift) : undefined
              }
              onToggleNickname={
                isOwnProfile ? () => void handleToggleNickname(detailGift) : undefined
              }
            />
          )}
        </DialogContent>
      </Dialog>

      {upgradeTarget && (
        <GiftUpgradeDialog
          open
          gift={upgradeTarget}
          onOpenChange={(open) => {
            if (open) return;
            setUpgradeTarget(null);
            if (upgradeFinished) {
              setUpgradeFinished(false);
              setDetailGift(null);
            }
          }}
          onUpgraded={() => {
            setUpgradeFinished(true);
            loadGifts(0);
            dispatchProfileCacheInvalidate(userId);
          }}
        />
      )}

      <GiftCatalogPickerDialog
        open={showCatalog}
        onOpenChange={setShowCatalog}
        gifts={giftCatalog}
        onPick={(gift) => {
          setSelectedCatalogGift(gift);
          setShowCatalog(false);
          setShowSendDialog(true);
        }}
      />

      <GiftSendDialog
        open={showSendDialog}
        onOpenChange={setShowSendDialog}
        gift={selectedCatalogGift}
        recipientUsername={recipientUsername}
        senderUsername={senderUsername}
        isSelf={isOwnProfile}
        message={message}
        onMessageChange={setMessage}
        isAnonymous={isAnonymous}
        onAnonymousChange={setIsAnonymous}
        sending={sending}
        onConfirm={() => void handleSendGift()}
      />
    </ContentEnter>
  );
}
