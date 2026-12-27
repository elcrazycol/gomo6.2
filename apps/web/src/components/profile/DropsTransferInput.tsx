import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  type AnimationPlaybackControls,
} from "motion/react";
import { ArrowUp } from "lucide-react";

import { CurrencyIcon } from "@/components/CurrencyIcon";
import { apiClient } from "@/integrations/api/client";
import { hapticSelect, hapticSuccess } from "@/lib/haptics";
import { SPRING } from "@/lib/motion";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import "./DropsTransferInput.css";

const SWIPE_SEND_DISTANCE = 62;

interface WalletInfo {
  address: string;
  balance: number;
  drops: number;
}

interface TransferResult {
  transaction_id: string;
  amount: number;
  recipient_username: string;
  balance_after: number;
}

interface PillDrag {
  pointerId: number;
  startX: number;
  startY: number;
  lastY: number;
  lastAt: number;
  velocityY: number;
  active: boolean;
}

export interface DropsTransferInputProps {
  recipientUsername: string;
  viewerUserId: string;
  /** The viewer's own card: transfers need another recipient. */
  isOwnProfile: boolean;
  /** Card balance element the flown number lands on. */
  balanceTargetRef: RefObject<HTMLElement | null>;
  /** Called once the transfer succeeded and the flown number has landed. */
  onTransferSuccess: (amount: number) => void;
  /** The swipe sent the amount — snapshot the pre-transfer server balance. */
  onTransferStart?: () => void;
  /** The server rejected the transfer; clear the pending snapshot. */
  onTransferFailed?: () => void;
}

const nowMs = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

function transferErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : "";
  if (/insufficient/i.test(raw)) return "Недостаточно дропсов";
  if (/yourself/i.test(raw)) return "Нельзя перевести самому себе";
  if (/limit reached/i.test(raw)) return "Слишком часто — попробуйте позже";
  if (/user not found/i.test(raw)) return "Пользователь не найден";
  if (/unauth|token|session/i.test(raw)) return "Войдите, чтобы переводить дропсы";
  return raw && raw.length < 90 ? raw : "Не удалось перевести дропсы";
}

/**
 * Minimal amount field pinned to the bottom of the open card: type a sum and
 * swipe the pill up. The pill flies away, the amount flies into the card and
 * the parent updates + pulses the card balance on landing.
 */
export function DropsTransferInput({
  recipientUsername,
  viewerUserId,
  isOwnProfile,
  balanceTargetRef,
  onTransferSuccess,
  onTransferStart,
  onTransferFailed,
}: DropsTransferInputProps) {
  const reduceMotion = useReducedMotion();
  const [amountText, setAmountText] = useState("");
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [sending, setSendingState] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const pillControlsRef = useRef<AnimationPlaybackControls[]>([]);
  const dragRef = useRef<PillDrag | null>(null);
  const suppressClickRef = useRef(false);

  const pillX = useMotionValue(0);
  const pillY = useMotionValue(0);
  const pillOpacity = useMotionValue(1);

  const amount = Number.parseInt(amountText || "0", 10) || 0;

  const setSending = useCallback((next: boolean) => {
    sendingRef.current = next;
    setSendingState(next);
  }, []);

  const stopPillAnimations = useCallback(() => {
    for (const controls of pillControlsRef.current) controls.stop();
    pillControlsRef.current = [];
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPillAnimations();
    };
  }, [stopPillAnimations]);

  useEffect(() => {
    let alive = true;
    void apiClient
      .request<WalletInfo>("/api/v1/drops/wallet", { cache: "no-store" })
      .then((response) => {
        const data = response.data as unknown as WalletInfo | null;
        if (alive && data && typeof data.drops === "number") {
          setWalletBalance(data.drops);
        }
      })
      .catch(() => {
        /* the transfer endpoint is the final authority on the balance */
      });
    return () => {
      alive = false;
    };
  }, [viewerUserId]);

  const validateAmount = (): string | null => {
    if (isOwnProfile) return "Нельзя перевести самому себе";
    if (amount < 1) return "Введите сумму";
    if (walletBalance !== null && amount > walletBalance) return "Недостаточно дропсов";
    return null;
  };

  const handleAmountChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const digits = event.target.value
      .replace(/\D+/g, "")
      .replace(/^0+(?=\d)/, "")
      .slice(0, 9);
    setAmountText(digits);
    if (error) setError(null);
  };

  const springPillBack = () => {
    stopPillAnimations();
    pillControlsRef.current = [
      animate(pillY, 0, SPRING.standard),
      animate(pillX, 0, SPRING.standard),
    ];
  };

  const resetPill = (clearAmount: boolean) => {
    stopPillAnimations();
    dragRef.current = null;
    setDragging(false);
    pillX.set(0);
    if (clearAmount) setAmountText("");
    pillY.set(14);
    pillOpacity.set(0);
    setSending(false);
    pillControlsRef.current = [
      animate(pillY, 0, { ...SPRING.standard, velocity: 0 }),
      animate(pillOpacity, 1, { duration: 0.22, ease: [0.4, 0, 0.2, 1] }),
    ];
  };

  const flyPillAway = (): Promise<void> => {
    stopPillAnimations();
    // Send the whole pill off the top of the screen and resolve the moment its
    // last pixel clears the viewport, so the card pulse starts without delay.
    const targetY = -(window.innerHeight + 140);
    const pillRect = pillRef.current?.getBoundingClientRect();
    const exitThreshold = pillRect && pillRect.height > 0
      ? -(pillRect.bottom + 8)
      : -(window.innerHeight + 80);
    let resolveExit!: () => void;
    let settled = false;
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    const finishExit = () => {
      if (settled) return;
      settled = true;
      resolveExit();
    };
    pillControlsRef.current = [
      animate(pillY, targetY, {
        ...SPRING.flight,
        onUpdate: (latest) => {
          if (latest <= exitThreshold) finishExit();
        },
        onComplete: finishExit,
      }),
      animate(pillX, pillX.get() + 22, SPRING.standard),
      animate(pillOpacity, 0, { duration: 0.22, delay: 0.12, ease: [0.4, 0, 0.2, 1] }),
    ];
    return exited;
  };

  const submitAmount = async () => {
    if (sendingRef.current) return;
    const problem = validateAmount();
    if (problem) {
      setError(problem);
      if (amount < 1) inputRef.current?.focus();
      if (dragging) {
        setDragging(false);
        springPillBack();
      }
      return;
    }

    const sendAmount = amount;
    inputRef.current?.blur();
    stopPillAnimations();
    dragRef.current = null;
    setDragging(false);

    onTransferStart?.();
    setSending(true);
    setError(null);
    hapticSelect();
    const pillExit = reduceMotion
      ? (pillOpacity.set(0), Promise.resolve())
      : flyPillAway();

    const transferPromise = apiClient
      .request<TransferResult>("/api/v1/drops/transfer", {
        method: "POST",
        body: JSON.stringify({
          recipient_username: recipientUsername,
          amount: sendAmount,
        }),
      })
      .then((response) => ({
        ok: true as const,
        data: response.data as unknown as TransferResult,
      }))
      .catch((err: unknown) => ({ ok: false as const, error: err }));

    const [outcome] = await Promise.all([transferPromise, pillExit]);
    if (!mountedRef.current) return;

    if ("error" in outcome) {
      onTransferFailed?.();
      setError(transferErrorMessage(outcome.error));
      resetPill(false);
      return;
    }

    const nextWallet = outcome.data?.balance_after;
    if (typeof nextWallet === "number") setWalletBalance(nextWallet);
    hapticSuccess();
    onTransferSuccess(sendAmount);
    resetPill(true);
  };

  const handlePillPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (sendingRef.current) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    stopPillAnimations();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastY: event.clientY,
      lastAt: nowMs(),
      velocityY: 0,
      active: false,
    };
  };

  const handlePillPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (!drag.active) {
      if (dy > -10 || Math.abs(dy) < Math.abs(dx) * 1.15) return;
      drag.active = true;
      suppressClickRef.current = true;
      inputRef.current?.blur();
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        /* dragging still works without pointer capture */
      }
      setDragging(true);
    }

    const nextY = dy < 0 ? dy : Math.min(22, dy * 0.22);
    pillY.set(nextY);
    pillX.set(Math.max(-26, Math.min(26, dx * 0.28)));

    const at = nowMs();
    const dt = Math.max(1, at - drag.lastAt);
    drag.velocityY = (event.clientY - drag.lastY) / dt;
    drag.lastY = event.clientY;
    drag.lastAt = at;
  };

  const releaseClickSuppression = () => {
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const handlePillPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.active) return;
    releaseClickSuppression();
    setDragging(false);
    const climbed = -pillY.get();
    const flingUp = drag.velocityY < -0.55;
    if (climbed >= SWIPE_SEND_DISTANCE || (flingUp && climbed > 18)) {
      void submitAmount();
    } else {
      springPillBack();
    }
  };

  const handlePillPointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.active) {
      releaseClickSuppression();
      setDragging(false);
      springPillBack();
    }
  };

  const handlePillClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (sendingRef.current) return;
    const target = event.target as Element | null;
    if (target?.closest("input, button")) return;
    inputRef.current?.focus();
  };

  const handleSendClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (sendingRef.current) return;
    void submitAmount();
  };

  return (
    <motion.div
      className="drops-transfer-wrap"
      data-testid="drops-transfer-wrap"
      initial={reduceMotion ? false : { y: 132, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={reduceMotion ? { opacity: 0 } : { y: 96, opacity: 0 }}
      transition={
        reduceMotion
          ? { duration: 0 }
          : {
              ...SPRING.standard,
              delay: 0.02,
              opacity: { duration: 0.22, ease: [0.4, 0, 0.2, 1], delay: 0.02 },
            }
      }
    >
      <div className="drops-transfer-box">
        <div className="drops-transfer-balance" data-testid="drops-transfer-balance">
          {walletBalance !== null
            ? `У вас: ${walletBalance.toLocaleString("ru-RU")} ${formatDropsLabel(walletBalance)}`
            : "У вас: …"}
        </div>

        <motion.div
          ref={pillRef}
          className={`drops-transfer-pill${dragging ? " is-dragging" : ""}`}
          data-testid="drops-transfer-pill"
          data-phase={sending ? "sending" : "idle"}
          style={{ x: pillX, y: pillY, opacity: pillOpacity }}
          onClick={handlePillClick}
          onPointerDown={handlePillPointerDown}
          onPointerMove={handlePillPointerMove}
          onPointerUp={handlePillPointerUp}
          onPointerCancel={handlePillPointerCancel}
          onLostPointerCapture={(event) => {
            if (dragRef.current) handlePillPointerCancel(event);
          }}
        >
          <CurrencyIcon kind="drops" className="drops-transfer-icon" />
          <input
            ref={inputRef}
            className="drops-transfer-input"
            data-testid="drops-transfer-input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            placeholder="Сумма"
            aria-label={`Сумма перевода @${recipientUsername}`}
            aria-invalid={error ? true : undefined}
            value={amountText}
            disabled={sending}
            onChange={handleAmountChange}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void submitAmount();
              }
            }}
            onFocus={() => {
              if (error) setError(null);
            }}
          />
          <span className="drops-transfer-unit">{formatDropsLabel(amount || 0)}</span>
          <button
            type="button"
            className="drops-transfer-swipe"
            aria-label={`Отправить дропсы @${recipientUsername}`}
            disabled={sending}
            onClick={handleSendClick}
          >
            <ArrowUp strokeWidth={2.6} aria-hidden="true" />
          </button>
        </motion.div>

        {error && (
          <motion.div
            className="drops-transfer-error"
            data-testid="drops-transfer-error"
            role="alert"
            initial={reduceMotion ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.16, ease: [0.4, 0, 0.2, 1] }}
          >
            {error}
          </motion.div>
        )}
      </div>
    </motion.div>
  );
}
