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
const FLIGHT_MS = 660;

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

interface Flight {
  id: number;
  amount: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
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
  const [flight, setFlight] = useState<Flight | null>(null);

  const sendingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const timerRef = useRef<number | null>(null);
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
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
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
      animate(pillY, 0, SPRING.standard),
      animate(pillOpacity, 1, { duration: 0.22, ease: [0.4, 0, 0.2, 1] }),
    ];
  };

  const flyPillAway = () => {
    stopPillAnimations();
    const targetY = -Math.max(window.innerHeight * 0.78, 560);
    pillControlsRef.current = [
      animate(pillY, targetY, SPRING.flight),
      animate(pillX, pillX.get() + 26, SPRING.standard),
      animate(pillOpacity, 0, { duration: 0.26, delay: 0.14, ease: [0.4, 0, 0.2, 1] }),
    ];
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

    const pillRect = pillRef.current?.getBoundingClientRect();
    const targetRect = balanceTargetRef.current?.getBoundingClientRect();
    const fromX =
      pillRect && pillRect.width > 0 ? pillRect.left + pillRect.width / 2 : window.innerWidth / 2;
    const fromY =
      pillRect && pillRect.height > 0 ? pillRect.top + pillRect.height / 2 : window.innerHeight - 60;
    const toX =
      targetRect && targetRect.width > 0
        ? targetRect.left + targetRect.width / 2
        : window.innerWidth / 2;
    const toY =
      targetRect && targetRect.height > 0
        ? targetRect.top + targetRect.height / 2
        : Math.max(140, window.innerHeight * 0.22);

    onTransferStart?.();
    setSending(true);
    setError(null);
    hapticSelect();
    flyPillAway();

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

    if (!reduceMotion) {
      setFlight({
        id: Date.now(),
        amount: sendAmount,
        fromX,
        fromY,
        toX,
        toY,
      });
    }

    const waitForLanding = new Promise<void>((resolve) => {
      if (reduceMotion) {
        resolve();
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        resolve();
      }, FLIGHT_MS);
    });

    const [outcome] = await Promise.all([transferPromise, waitForLanding]);
    if (!mountedRef.current) return;
    setFlight(null);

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

  const handlePillPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.active) return;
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
    if (target?.closest("input")) return;
    inputRef.current?.focus();
  };

  return (
    <div className="drops-transfer-wrap">
      <div className="drops-transfer-box">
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
          <span className="drops-transfer-swipe" aria-hidden="true">
            <ArrowUp strokeWidth={2.6} />
          </span>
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

        {flight && !reduceMotion && (
          <motion.div
            key={flight.id}
            className="drops-flying-anchor"
            aria-hidden="true"
            initial={{ x: flight.fromX, y: flight.fromY }}
            animate={{
              x: [
                flight.fromX,
                (flight.fromX + flight.toX) / 2 + (flight.toX >= flight.fromX ? 26 : -26),
                flight.toX,
              ],
              y: [flight.fromY, (flight.fromY + flight.toY) / 2 - 34, flight.toY],
            }}
            transition={{
              duration: (FLIGHT_MS - 30) / 1000,
              times: [0, 0.46, 1],
              ease: [0.22, 1, 0.36, 1],
            }}
          >
            <motion.div
              className="drops-flying-amount"
              initial={{ scale: 0.82, opacity: 0 }}
              animate={{
                scale: [0.82, 1.12, 1.04, 0.55],
                opacity: [0, 1, 1, 0],
              }}
              transition={{
                duration: (FLIGHT_MS - 30) / 1000,
                times: [0, 0.18, 0.74, 1],
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              <CurrencyIcon kind="drops" className="drops-flying-amount-icon" />
              <span>+{flight.amount.toLocaleString("ru-RU")}</span>
            </motion.div>
          </motion.div>
        )}
      </div>
    </div>
  );
}
