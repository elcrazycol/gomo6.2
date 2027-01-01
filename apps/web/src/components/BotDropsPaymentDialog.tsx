import { useCallback, useEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowRight, Bot, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/integrations/api/client";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { storageUrl } from "@/utils/storage";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import {
  BOT_DROPS_PAYMENT_EVENT,
  notifyBotDropsPaymentResult,
  type BotDropsPaymentOutcome,
} from "@/utils/botDropsPayment";

interface BotPayment {
  id: string;
  chat_id: string;
  amount: number;
  currency: string;
  description: string;
  status: "pending" | "paid" | "declined" | "expired" | "cancelled" | string;
  expires_at: string;
  created_at: string;
  resolved_at?: string | null;
  bot_username?: string;
  bot_display_name?: string;
  bot_avatar_url?: string;
}

interface BotPaymentResult {
  payment: BotPayment;
  balance: number;
}

const STATUS_TEXT: Record<string, string> = {
  paid: "Запрос уже оплачен.",
  declined: "Запрос отклонён.",
  expired: "Срок запроса истёк.",
  cancelled: "Бот отменил запрос.",
};

const THUMB_SIZE = 46;
const THUMB_GAP = 6;

/** Swipe-to-pay control: release at the right edge to confirm. */
function SwipeToPay({
  amount,
  currencyLabel,
  busy,
  disabled,
  onConfirm,
}: {
  amount: number;
  currencyLabel: string;
  busy: boolean;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const progressRef = useRef(0);
  const startXRef = useRef(0);
  const maxRef = useRef(0);

  const setP = (value: number) => {
    progressRef.current = value;
    setProgress(value);
  };

  useEffect(() => {
    if (busy) setP(1);
  }, [busy]);

  useEffect(() => {
    if (!busy && !dragging && progressRef.current >= 0.95) setP(0);
  }, [busy, dragging]);

  const handleDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || busy) return;
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    maxRef.current = Math.max(1, rect.width - THUMB_SIZE - THUMB_GAP * 2);
    startXRef.current = event.clientX;
    setDragging(true);
    setP(0);
  };

  const handleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled || busy) return;
    const dx = Math.max(0, Math.min(maxRef.current, event.clientX - startXRef.current));
    setP(maxRef.current > 0 ? dx / maxRef.current : 0);
  };

  const finish = (shouldPay: boolean) => {
    if (!dragging) return;
    setDragging(false);
    if (shouldPay && !disabled && !busy && progressRef.current >= 0.95) {
      setP(1);
      onConfirm();
      return;
    }
    setP(0);
  };

  const atEnd = progressRef.current >= 0.95;
  const thumbX = Math.max(0, progress * Math.max(maxRef.current, 0));

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label="Свайп вправо, чтобы оплатить"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      tabIndex={disabled || busy ? -1 : 0}
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
      onKeyDown={(event) => {
        if ((event.key === "Enter" || event.key === " ") && !disabled && !busy) {
          event.preventDefault();
          setP(1);
          onConfirm();
        }
      }}
      className={`relative h-[58px] w-full touch-none select-none overflow-hidden rounded-[18px] border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
        atEnd ? "border-emerald-500/45 bg-emerald-500/[0.08]" : "border-border bg-muted/45"
      } ${disabled || busy ? "cursor-default" : "cursor-grab active:cursor-grabbing"}`}
      style={{ WebkitTapHighlightColor: "transparent" }}
    >
      <div
        className="pointer-events-none absolute inset-y-0 left-0 rounded-[17px] bg-gradient-to-r from-primary/10 via-primary/20 to-emerald-500/25"
        style={{
          width: `${Math.max(progress * 100, 0)}%`,
          transition: dragging ? "none" : "width .3s cubic-bezier(.16,1,.3,1)",
        }}
      />
      <div
        className="pointer-events-none absolute inset-0 flex items-center justify-center pl-8 pr-3 text-[12.5px] font-medium tracking-wide text-muted-foreground"
        style={{ opacity: Math.max(0.2, 1 - progress * 0.92) }}
      >
        {busy
          ? "Проводим оплату…"
          : atEnd
            ? "Отпусти, чтобы оплатить"
            : `Свайп вправо · ${amount} ${currencyLabel}`}
      </div>
      <div
        className="absolute left-[6px] top-1/2 flex h-[46px] w-[46px] items-center justify-center rounded-[12px] bg-primary text-primary-foreground shadow-sm"
        style={{
          transform: `translateY(-50%) translateX(${thumbX}px)`,
          transition: dragging ? "none" : "transform .32s cubic-bezier(.16,1,.3,1)",
        }}
      >
        {busy ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : atEnd ? (
          <Check className="h-5 w-5" strokeWidth={3} />
        ) : (
          <ArrowRight className="h-5 w-5" strokeWidth={2.4} />
        )}
      </div>
    </div>
  );
}

/**
 * Global bot drops payment sheet. On phones it rises from the bottom; drag the
 * top handle down to dismiss. The money moves only after the swipe reaches the
 * right edge and the finger is lifted.
 */
export function BotDropsPaymentDialog() {
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [payment, setPayment] = useState<BotPayment | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"confirm" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Bottom-sheet vertical drag (handle).
  const [sheetDrag, setSheetDrag] = useState(0);
  const [sheetDragging, setSheetDragging] = useState(false);
  const dragStartYRef = useRef(0);
  const dragLastYRef = useRef(0);
  const dragStartTsRef = useRef(0);
  const dragDeltaRef = useRef(0);

  const loadWallet = useCallback(async () => {
    try {
      const res = await apiClient.request<{ drops?: number }>("/api/v1/drops/wallet");
      const data = res.data as { drops?: number } | undefined;
      if (typeof data?.drops === "number") setBalance(data.drops);
    } catch {
      /* balance is decorative */
    }
  }, []);

  const load = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    setPayment(null);
    try {
      const res = await apiClient.request<BotPayment>(
        `/api/v1/drops/bot-payments/${encodeURIComponent(id)}`,
      );
      setPayment((res.data as BotPayment) ?? null);
    } catch (err) {
      const msg = (err as { message?: string } | undefined)?.message;
      setError(msg || "Не удалось загрузить запрос оплаты");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const id = (event as CustomEvent<{ paymentId?: string }>).detail?.paymentId;
      if (!id) return;
      setPaymentId(id);
      setSheetDrag(0);
      void load(id);
      void loadWallet();
    };
    window.addEventListener(BOT_DROPS_PAYMENT_EVENT, handler);
    return () => window.removeEventListener(BOT_DROPS_PAYMENT_EVENT, handler);
  }, [load, loadWallet]);

  const close = useCallback((explicitOutcome?: BotDropsPaymentOutcome) => {
    if (busy) return;
    const id = paymentId;
    const paymentStatus = payment?.status;
    setPaymentId(null);
    setPayment(null);
    setError(null);
    setSheetDrag(0);
    if (!id) return;
    let outcome: BotDropsPaymentOutcome = explicitOutcome ?? "cancelled";
    if (!explicitOutcome) {
      if (paymentStatus === "paid") outcome = "paid";
      else if (paymentStatus === "expired") outcome = "failed";
    }
    notifyBotDropsPaymentResult({ paymentId: id, status: outcome, paymentStatus });
  }, [busy, paymentId, payment?.status]);

  useEffect(() => {
    if (paymentId) return;
    setSheetDrag(0);
  }, [paymentId]);

  const confirm = async () => {
    if (!paymentId || busy) return;
    setBusy("confirm");
    try {
      const res = await apiClient.request<BotPaymentResult>(
        `/api/v1/drops/bot-payments/${encodeURIComponent(paymentId)}/confirm`,
        { method: "POST" },
      );
      const result = res.data as BotPaymentResult | undefined;
      if (result?.payment) {
        toast.success(
          `Списано ${result.payment.amount} ${formatDropsLabel(result.payment.amount)}`,
        );
      }
      close("paid");
    } catch (err) {
      const msg = (err as { message?: string } | undefined)?.message;
      toast.error(msg || "Не удалось списать дропсы");
      void load(paymentId);
      void loadWallet();
    } finally {
      setBusy(null);
    }
  };

  const decline = async () => {
    if (!paymentId || busy) return;
    setBusy("decline");
    try {
      await apiClient.request(
        `/api/v1/drops/bot-payments/${encodeURIComponent(paymentId)}/decline`,
        { method: "POST" },
      );
      toast.message("Запрос отклонён");
      close("cancelled");
    } catch (err) {
      const msg = (err as { message?: string } | undefined)?.message;
      toast.error(msg || "Не удалось отклонить запрос");
    } finally {
      setBusy(null);
    }
  };

  const handleDragDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (busy) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartYRef.current = event.clientY;
    dragLastYRef.current = event.clientY;
    dragStartTsRef.current = performance.now();
    dragDeltaRef.current = 0;
    setSheetDragging(true);
  };

  const handleDragMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!sheetDragging) return;
    const delta = event.clientY - dragStartYRef.current;
    dragLastYRef.current = event.clientY;
    dragDeltaRef.current = delta;
    // Follow the finger downward; allow a small rubber-band pull upward.
    setSheetDrag(delta >= 0 ? Math.min(delta, 320) : Math.max(-26, delta * 0.22));
  };

  const handleDragEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!sheetDragging) return;
    setSheetDragging(false);
    const delta = dragDeltaRef.current;
    const elapsed = Math.max(1, performance.now() - dragStartTsRef.current);
    const velocity = (event.clientY - dragStartYRef.current) / elapsed;
    if (delta > 88 || (delta > 24 && velocity > 0.55)) {
      close();
      return;
    }
    setSheetDrag(0);
  };

  const open = Boolean(paymentId);
  const botName = payment?.bot_display_name || (payment?.bot_username ? `@${payment.bot_username}` : "Бот");
  const botHandle = payment?.bot_username ? `@${payment.bot_username}` : "";
  const avatar = payment?.bot_avatar_url
    ? storageUrl("post-images", payment.bot_avatar_url) || payment.bot_avatar_url
    : null;
  const isPending = payment?.status === "pending";
  const amount = payment?.amount ?? 0;
  const currencyLabel = formatDropsLabel(amount);
  const notEnough = isPending && balance !== null && balance < amount;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[1200] bg-black/70 backdrop-blur-[3px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <div className="pointer-events-none fixed inset-0 z-[1200] flex items-end justify-center sm:items-center sm:p-4">
          <DialogPrimitive.Content
            className="surface-panel pointer-events-auto relative flex w-full max-w-lg flex-col overflow-hidden rounded-t-[20px] border border-b-0 border-border text-foreground shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:duration-200 data-[state=closed]:slide-out-to-bottom data-[state=open]:duration-300 data-[state=open]:slide-in-from-bottom sm:max-w-[420px] sm:rounded-[18px] sm:border"
            style={{
              transform: `translateY(${sheetDrag}px)`,
              transition: sheetDragging ? "none" : "transform .28s cubic-bezier(.16,1,.3,1)",
            }}
          >
            <div className="relative px-5 pb-5 sm:px-6 sm:pb-5">
              {/* Draggable handle: pull down to dismiss, rubber-band up. */}
              <div
                role="presentation"
                onPointerDown={handleDragDown}
                onPointerMove={handleDragMove}
                onPointerUp={handleDragEnd}
                onPointerCancel={handleDragEnd}
                className={`-mx-5 flex touch-none select-none justify-center pb-2 pt-3 sm:-mx-6 ${
                  busy ? "" : "cursor-grab active:cursor-grabbing"
                }`}
                style={{ WebkitTapHighlightColor: "transparent" }}
              >
                <div
                  className={`h-1 w-10 rounded-full transition-colors ${
                    sheetDragging ? "bg-foreground/45" : "bg-muted-foreground/30"
                  }`}
                />
              </div>

              <DialogPrimitive.Title className="sr-only">Оплата боту</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">
                Подтверждение перевода дропсов боту. Свайп вправо до конца подтверждает оплату.
              </DialogPrimitive.Description>

              {loading ? (
                <div className="flex min-h-[260px] items-center justify-center text-muted-foreground">
                  <Loader2 className="h-6 w-6 animate-spin" />
                </div>
              ) : error ? (
                <div className="flex min-h-[220px] flex-col items-center justify-center gap-4 text-center">
                  <p className="text-sm text-destructive">{error}</p>
                  <button
                    type="button"
                    onClick={() => close("failed")}
                    className="rounded-lg border border-border bg-muted/50 px-4 py-2 text-sm font-medium text-foreground/80"
                  >
                    Закрыть
                  </button>
                </div>
              ) : payment ? (
                <>
                  {/* Recipient + viewer balance */}
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted ring-1 ring-border">
                        {avatar ? (
                          <img src={avatar} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <Bot className="h-5 w-5 text-muted-foreground" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-semibold leading-tight text-foreground">
                          {botName}
                        </p>
                        {botHandle && botHandle !== botName && (
                          <p className="truncate text-xs text-muted-foreground">{botHandle}</p>
                        )}
                      </div>
                    </div>
                    <div
                      className={`shrink-0 rounded-xl border px-2.5 py-1.5 text-right ${
                        notEnough
                          ? "border-destructive/35 bg-destructive/[0.06]"
                          : "border-border bg-muted/40"
                      }`}
                    >
                      <p className="text-[9.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                        Твой баланс
                      </p>
                      <p className="mt-0.5 flex items-center justify-end gap-1 text-sm font-semibold tabular-nums text-foreground">
                        <CurrencyIcon kind="drops" className="h-3.5 w-3.5" />
                        {balance === null ? "…" : balance.toLocaleString("ru-RU")}
                      </p>
                    </div>
                  </div>

                  {/* Amount + comment */}
                  <div className="my-5 flex flex-col items-center text-center">
                    <div className="flex items-center gap-2.5">
                      <CurrencyIcon kind="drops" className="h-8 w-8" />
                      <span className="text-[52px] font-bold leading-none tracking-[-0.04em] tabular-nums text-foreground">
                        {amount}
                      </span>
                    </div>
                    <p className="mt-2 text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
                      {currencyLabel}
                    </p>
                    {payment.description && (
                      <p className="mt-3 max-w-[300px] rounded-xl border border-border bg-muted/30 px-3 py-1.5 text-[13px] leading-snug text-foreground/75">
                        {payment.description}
                      </p>
                    )}
                    {notEnough && (
                      <p className="mt-2.5 text-xs text-destructive">
                        Не хватает {amount - (balance ?? 0)} {formatDropsLabel(amount - (balance ?? 0))}
                      </p>
                    )}
                  </div>

                  {isPending ? (
                    <div className="space-y-3">
                      <SwipeToPay
                        amount={amount}
                        currencyLabel={currencyLabel}
                        busy={busy === "confirm"}
                        disabled={busy !== null || notEnough}
                        onConfirm={() => void confirm()}
                      />
                      <div className="flex items-center justify-between px-1">
                        <span className="text-[11px] text-muted-foreground">
                          Оплата мгновенная · без комиссии
                        </span>
                        <button
                          type="button"
                          onClick={() => void decline()}
                          disabled={busy !== null}
                          className="text-[11px] font-medium text-muted-foreground underline-offset-2 transition-colors hover:text-destructive hover:underline disabled:opacity-40"
                        >
                          {busy === "decline" ? "Отклоняем…" : "Отклонить"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-center text-sm text-muted-foreground">
                        {STATUS_TEXT[payment.status] || `Статус запроса: ${payment.status}`}
                      </p>
                      <button
                        type="button"
                        onClick={() => close()}
                        className="w-full rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm font-medium text-foreground transition-colors hover:bg-muted"
                      >
                        Закрыть
                      </button>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
