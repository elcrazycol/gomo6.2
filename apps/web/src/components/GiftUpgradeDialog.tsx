import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { apiClient } from "@/integrations/api/client";
import { giftImageUrl } from "@/utils/storage";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { GiftBackdropFill, type GiftBackdropData } from "@/components/GiftBackdrop";
import "./GiftUpgradeDialog.css";

interface UpgradeModelOption {
  id: string;
  name: string;
  image_url: string;
  drop_chance: number;
}

interface UpgradeOptions {
  is_upgradable: boolean;
  models: UpgradeModelOption[];
  backdrops: GiftBackdropData[];
}

export interface GiftUpgradeTarget {
  recordId: string;
  giftId: string;
  giftName?: string | null;
  imageUrl?: string | null;
  upgradeCost?: number | null;
}

export interface GiftUpgradeResult {
  gift_record_id: string;
  gift_layer_id: string;
  gift_layer_name?: string;
  gift_layer_chance?: number;
  gift_layer_image_url: string;
  backdrop?: GiftBackdropData | null;
  upgraded_at: string;
}

interface GiftUpgradeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gift: GiftUpgradeTarget | null;
  onUpgraded?: (result: GiftUpgradeResult) => void;
}

const MIN_FAST_SPIN_MS = 800;
const FINAL_HOLD_MS = 620;
// Swaps before the final result: fast at first, then long suspenseful pauses
// on the last three changes.
const DECEL_DELAYS_MS = [70, 90, 110, 140, 180, 240, 320, 430, 580, 820];

/**
 * Telegram-style upgrade flow, styled like the minimal gift card:
 * intro (possible models/backdrops + prices), a short roll, and the reveal.
 * The footer with actions is pinned; only the content in between scrolls.
 */
export function GiftUpgradeDialog({ open, onOpenChange, gift, onUpgraded }: GiftUpgradeDialogProps) {
  const [step, setStep] = useState<"intro" | "rolling" | "done">("intro");
  const [result, setResult] = useState<GiftUpgradeResult | null>(null);
  const [pendingResult, setPendingResult] = useState<GiftUpgradeResult | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [rollModelIdx, setRollModelIdx] = useState(0);
  const [rollBackdropIdx, setRollBackdropIdx] = useState(0);
  const startedAtRef = useRef(0);
  const minSpinTimerRef = useRef<number | null>(null);

  const { data: options, isLoading: optionsLoading } = useQuery({
    queryKey: ["gift-upgrade-options", gift?.giftId ?? ""],
    queryFn: async (): Promise<UpgradeOptions> => {
      const res = await apiClient.request<UpgradeOptions>(
        `/api/v1/gifts/${gift!.giftId}/upgrade-options`,
      );
      return (res.data as UpgradeOptions) ?? { is_upgradable: false, models: [], backdrops: [] };
    },
    enabled: open && Boolean(gift?.giftId),
    staleTime: 0,
  });

  useEffect(() => {
    if (open) {
      setStep("intro");
      setResult(null);
      setPendingResult(null);
      setFinishing(false);
      setRollModelIdx(0);
      setRollBackdropIdx(0);
    }
    return () => {
      if (minSpinTimerRef.current != null) {
        window.clearTimeout(minSpinTimerRef.current);
        minSpinTimerRef.current = null;
      }
    };
  }, [open, gift?.recordId]);

  const models = useMemo(
    () =>
      [...(options?.models ?? [])].sort(
        (a, b) => Math.max(0, b.drop_chance || 0) - Math.max(0, a.drop_chance || 0),
      ),
    [options?.models],
  );
  const backdrops = options?.backdrops ?? [];
  const totalModelChance = useMemo(
    () => models.reduce((sum, m) => sum + Math.max(0, m.drop_chance || 0), 0),
    [models],
  );
  const totalBackdropWeight = useMemo(
    () => backdrops.reduce((sum, b) => sum + Math.max(0, b.weight || 0), 0),
    [backdrops],
  );
  const modelChance = (model: UpgradeModelOption) => {
    if (totalModelChance > 0) return Math.round(((model.drop_chance || 0) / totalModelChance) * 100);
    return models.length ? Math.round(100 / models.length) : 0;
  };
  const backdropChance = (backdrop: GiftBackdropData) => {
    if (totalBackdropWeight > 0) return Math.round(((backdrop.weight || 0) / totalBackdropWeight) * 100);
    return backdrops.length ? Math.round(100 / backdrops.length) : 0;
  };

  // Fast spin while the server rolls the attributes. Stops the moment the
  // result arrives and the deceleration sequence takes over.
  useEffect(() => {
    if (step !== "rolling" || pendingResult || !models.length || !backdrops.length) return;
    const timer = window.setInterval(() => {
      setRollModelIdx((i) => (i + 1 + Math.floor(Math.random() * Math.max(1, models.length - 1))) % models.length);
      setRollBackdropIdx((i) => (i + 1 + Math.floor(Math.random() * Math.max(1, backdrops.length - 1))) % backdrops.length);
    }, 70);
    return () => window.clearInterval(timer);
  }, [step, pendingResult, models.length, backdrops.length]);

  // Deceleration: the swaps slow down, the last three are slow and the final
  // swap lands exactly on the server-rolled model + backdrop, holds for a
  // beat with a pulse, then reveals.
  useEffect(() => {
    if (step !== "rolling" || !pendingResult || !models.length || !backdrops.length) return;
    const finalModelIdx = Math.max(
      0,
      models.findIndex((m) => m.id === pendingResult.gift_layer_id),
    );
    const finalBackdropIdx = Math.max(
      0,
      backdrops.findIndex(
        (b) =>
          (pendingResult.backdrop?.id && b.id === pendingResult.backdrop.id) ||
          b.name === pendingResult.backdrop?.name,
      ),
    );

    const total = DECEL_DELAYS_MS.length;
    const pairs: Array<{ model: number; backdrop: number }> = [];
    for (let i = 0; i < total - 1; i += 1) {
      let m = Math.floor(Math.random() * models.length);
      let b = Math.floor(Math.random() * backdrops.length);
      // Don't reveal the actual result before the final swap.
      if (m === finalModelIdx) m = (m + 1) % models.length;
      if (b === finalBackdropIdx) b = (b + 1) % backdrops.length;
      pairs.push({ model: m, backdrop: b });
    }
    pairs.push({ model: finalModelIdx, backdrop: finalBackdropIdx });

    const timers: number[] = [];
    let elapsed = 0;
    pairs.forEach((pair, index) => {
      elapsed += DECEL_DELAYS_MS[index] ?? 900;
      timers.push(
        window.setTimeout(() => {
          setRollModelIdx(pair.model);
          setRollBackdropIdx(pair.backdrop);
          if (index === pairs.length - 1) {
            setFinishing(true);
            timers.push(
              window.setTimeout(() => {
                setFinishing(false);
                setResult(pendingResult);
                setStep("done");
                onUpgraded?.(pendingResult);
              }, FINAL_HOLD_MS),
            );
          }
        }, elapsed),
      );
    });

    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [step, pendingResult, models, backdrops, onUpgraded]);

  const upgrade = useMutation({
    mutationFn: async (): Promise<GiftUpgradeResult> => {
      if (!gift) throw new Error("Gift is missing");
      const res = await apiClient.request<GiftUpgradeResult>(
        `/api/v1/gifts/${gift.recordId}/upgrade`,
        { method: "POST" },
      );
      const data = res.data as GiftUpgradeResult | null;
      if (!data) throw new Error("Upgrade failed");
      return data;
    },
    onSuccess: (data) => {
      // Keep the fast spin going for a moment so the deceleration always has
      // its full suspense arc even on a very fast server/CDN response.
      const elapsed = Date.now() - startedAtRef.current;
      const wait = Math.max(0, MIN_FAST_SPIN_MS - elapsed);
      minSpinTimerRef.current = window.setTimeout(() => {
        minSpinTimerRef.current = null;
        setPendingResult(data);
      }, wait);
    },
    onError: (err: unknown) => {
      if (minSpinTimerRef.current != null) {
        window.clearTimeout(minSpinTimerRef.current);
        minSpinTimerRef.current = null;
      }
      const message = err instanceof Error && err.message ? err.message : "Не удалось улучшить подарок";
      toast.error(message);
      setPendingResult(null);
      setFinishing(false);
      setStep("intro");
    },
  });

  const startUpgrade = () => {
    if (upgrade.isPending || models.length === 0 || backdrops.length === 0) return;
    startedAtRef.current = Date.now();
    setPendingResult(null);
    setFinishing(false);
    setStep("rolling");
    upgrade.mutate();
  };

  const baseImage = giftImageUrl(gift?.imageUrl ?? null);
  const price = typeof gift?.upgradeCost === "number" && gift.upgradeCost > 0 ? gift.upgradeCost : null;
  const rollingModel = models[rollModelIdx % Math.max(1, models.length)];
  const rollingBackdrop = backdrops[rollBackdropIdx % Math.max(1, backdrops.length)];
  const resultModel = result
    ? models.find((m) => m.id === result.gift_layer_id)
    : null;
  const resultModelName = result?.gift_layer_name || resultModel?.name || "Модель";
  const resultModelChance = result?.gift_layer_chance ?? (resultModel ? modelChance(resultModel) : null);
  const resultBackdrop = result?.backdrop ?? null;
  const resultBackdropChance = resultBackdrop ? backdropChance(resultBackdrop) : null;
  const resultModelImage = giftImageUrl(result?.gift_layer_image_url ?? null);
  const canStart = Boolean(gift && models.length > 0 && backdrops.length > 0 && !optionsLoading);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (step === "rolling") return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        hideClose
        className="!w-[calc(100%-28px)] !max-w-[360px] rounded-2xl sm:rounded-2xl p-0 gap-0 overflow-hidden"
      >
        <DialogTitle className="sr-only">Улучшение подарка</DialogTitle>

        <div className="gift-upgrade-shell">
          <div className="gift-upgrade-scroll">
            {step === "intro" && (
              <>
                <div className="gift-upgrade-head">
                  <div className="gift-upgrade-head-art">
                    {baseImage ? (
                      <img src={baseImage} alt={gift?.giftName || "Подарок"} />
                    ) : (
                      <span>🎁</span>
                    )}
                  </div>
                  <h3 className="gift-upgrade-title">Улучшение подарка</h3>
                  <p className="gift-upgrade-subtitle">
                    Случайно выпадут одна из моделей и один из фонов
                  </p>
                </div>

                {optionsLoading ? (
                  <div className="gift-upgrade-note">Загружаем варианты…</div>
                ) : !canStart ? (
                  <div className="gift-upgrade-note">
                    У этого подарка пока не настроены модели улучшения.
                  </div>
                ) : (
                  <>
                    <div className="gift-upgrade-section">
                      <div className="gift-upgrade-section-head">
                        <span>Модель</span>
                        <span>{models.length}</span>
                      </div>
                      <div className="gift-upgrade-model-grid">
                        {models.map((model) => {
                          const img = giftImageUrl(model.image_url);
                          return (
                            <div key={model.id} className="gift-upgrade-option">
                              <div className="gift-upgrade-option-art">
                                {img ? <img src={img} alt={model.name} /> : <span>🎁</span>}
                              </div>
                              <span className="gift-upgrade-option-name" title={model.name}>
                                {model.name || "Модель"}
                              </span>
                              <span className="gift-upgrade-option-chance">{modelChance(model)}%</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="gift-upgrade-section">
                      <div className="gift-upgrade-section-head">
                        <span>Фон</span>
                        <span>{backdrops.length}</span>
                      </div>
                      <div className="gift-upgrade-backdrop-grid">
                        {backdrops.map((backdrop) => (
                          <div key={backdrop.id || backdrop.name} className="gift-upgrade-option">
                            <div className="gift-upgrade-option-art gift-upgrade-swatch">
                              <GiftBackdropFill backdrop={backdrop} />
                            </div>
                            <span className="gift-upgrade-option-name" title={backdrop.name}>
                              {backdrop.name}
                            </span>
                            <span className="gift-upgrade-option-chance">{backdropChance(backdrop)}%</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="gift-upgrade-note">
                      Результат случайный. Улучшенный подарок нельзя улучшить повторно или вернуть обратно.
                    </div>
                  </>
                )}
              </>
            )}

            {step === "rolling" && (
              <div className={`gift-upgrade-roll${finishing ? " is-finishing" : ""}`}>
                <div className={`gift-upgrade-roll-art${finishing ? " is-finishing" : ""}`}>
                  <div
                    key={`${rollingModel?.id || "m"}-${rollingBackdrop?.id || rollingBackdrop?.name || "b"}`}
                    className="gift-upgrade-roll-frame"
                  >
                    {rollingBackdrop && <GiftBackdropFill backdrop={rollingBackdrop} />}
                    {rollingModel && giftImageUrl(rollingModel.image_url) && (
                      <img
                        src={giftImageUrl(rollingModel.image_url) || ""}
                        alt=""
                        className="gift-upgrade-roll-model"
                      />
                    )}
                  </div>
                </div>
                <h3 className="gift-upgrade-title">{finishing ? "Почти…" : "Крутим модель и фон…"}</h3>
                <p className="gift-upgrade-subtitle">
                  {rollingModel?.name || "…"} · {rollingBackdrop?.name || "…"}
                </p>
                <div className="gift-upgrade-roll-bar" aria-hidden="true">
                  <span />
                </div>
              </div>
            )}

            {step === "done" && result && (
              <div className="gift-upgrade-reveal">
                <div className="gift-upgrade-reveal-art">
                  {resultBackdrop && <GiftBackdropFill backdrop={resultBackdrop} />}
                  {resultModelImage ? (
                    <img
                      src={resultModelImage}
                      alt={resultModelName}
                      className="gift-upgrade-reveal-model"
                    />
                  ) : baseImage ? (
                    <img src={baseImage} alt={gift?.giftName || "Подарок"} className="gift-upgrade-reveal-model" />
                  ) : null}
                </div>
                <h3 className="gift-upgrade-title">Подарок улучшен</h3>
                <div className="gift-upgrade-result-rows">
                  <div className="gift-upgrade-result-row">
                    <span>Модель</span>
                    <span>
                      <b>{resultModelName}</b>
                      {resultModelChance != null && <i> {resultModelChance}%</i>}
                    </span>
                  </div>
                  {resultBackdrop && (
                    <div className="gift-upgrade-result-row">
                      <span>Фон</span>
                      <span>
                        <b>{resultBackdrop.name}</b>
                        {resultBackdropChance != null && <i> {resultBackdropChance}%</i>}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {step === "intro" && (
            <div className="gift-upgrade-footer">
              <button
                type="button"
                className="gift-upgrade-btn is-secondary"
                onClick={() => onOpenChange(false)}
              >
                Отмена
              </button>
              <button
                type="button"
                className="gift-upgrade-btn is-primary"
                onClick={startUpgrade}
                disabled={!canStart || upgrade.isPending}
              >
                {price != null ? `Улучшить за ${price} ${formatDropsLabel(price)}` : "Улучшить"}
              </button>
            </div>
          )}

          {step === "done" && (
            <div className="gift-upgrade-footer">
              <button
                type="button"
                className="gift-upgrade-btn is-primary"
                onClick={() => onOpenChange(false)}
              >
                Готово
              </button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
