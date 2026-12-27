import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  type AnimationPlaybackControls,
} from "motion/react";
import { toast } from "sonner";

import { CurrencyIcon } from "@/components/CurrencyIcon";
import { apiClient } from "@/integrations/api/client";
import { hapticSelect, hapticSuccess } from "@/lib/haptics";
import { SPRING } from "@/lib/motion";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import "./DropsCheckbook.css";

const TEAR_REST_Y = -22;
const TEAR_REST_ROTATE = -2.2;
const SWIPE_SEND_DISTANCE = 68;
const FLIGHT_MS = 660;

type ChequePhase = "attached" | "torn" | "sending";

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

interface LeafDrag {
  pointerId: number;
  startX: number;
  startY: number;
  baseX: number;
  baseY: number;
  lastY: number;
  lastAt: number;
  velocityY: number;
}

interface Flight {
  id: number;
  amount: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

export interface DropsCheckbookProps {
  recipientUsername: string;
  viewerUserId: string;
  /** The viewer's own card: transfers need another recipient. */
  isOwnProfile: boolean;
  /** Card balance element the flown number lands on. */
  balanceTargetRef: RefObject<HTMLElement | null>;
  /** Called once the transfer succeeded and the flown number has landed. */
  onTransferSuccess: (amount: number) => void;
  /** The swipe sent the cheque — snapshot the pre-transfer server balance. */
  onTransferStart?: () => void;
  /** The server rejected the cheque; clear the pending snapshot. */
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
 * The little checkbook at the bottom of the open card.
 *
 * Write an amount → tap the paper to tear the cheque off its perforated edge →
 * drag the cheque up. Swiping past the threshold sends it flying and launches
 * the amount into the card (the parent updates + pulses the card on landing).
 */
export function DropsCheckbook({
  recipientUsername,
  viewerUserId,
  isOwnProfile,
  balanceTargetRef,
  onTransferSuccess,
  onTransferStart,
  onTransferFailed,
}: DropsCheckbookProps) {
  const reduceMotion = useReducedMotion();
  const [amountText, setAmountText] = useState("");
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [phase, setPhaseState] = useState<ChequePhase>("attached");
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [flight, setFlight] = useState<Flight | null>(null);

  const phaseRef = useRef<ChequePhase>("attached");
  const inputRef = useRef<HTMLInputElement>(null);
  const leafRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const leafControlsRef = useRef<AnimationPlaybackControls[]>([]);
  const dragRef = useRef<LeafDrag | null>(null);

  const leafX = useMotionValue(0);
  const leafY = useMotionValue(0);
  const leafRotate = useMotionValue(0);
  const leafOpacity = useMotionValue(1);

  const amount = Number.parseInt(amountText || "0", 10) || 0;

  const setPhase = useCallback((next: ChequePhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const stopLeafAnimations = useCallback(() => {
    for (const controls of leafControlsRef.current) controls.stop();
    leafControlsRef.current = [];
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      stopLeafAnimations();
    };
  }, [stopLeafAnimations]);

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
    if (isOwnProfile) {
      return "Нельзя перевести самому себе";
    }
    if (amount < 1) return "Введите сумму";
    if (walletBalance !== null && amount > walletBalance) return "Недостаточно дропсов";
    return null;
  };

  const reject = (message: string) => {
    setError(message);
    toast.error(message);
    if (amount < 1) inputRef.current?.focus();
  };

  const handleAmountChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const digits = event.target.value
      .replace(/\D+/g, "")
      .replace(/^0+(?=\d)/, "")
      .slice(0, 9);
    setAmountText(digits);
    if (error) setError(null);
  };

  const tearCheque = () => {
    if (phaseRef.current !== "attached") return;
    const problem = validateAmount();
    if (problem) {
      reject(problem);
      return;
    }
    setError(null);
    inputRef.current?.blur();
    hapticSelect();
    stopLeafAnimations();
    leafX.set(0);
    leafRotate.set(0);
    leafOpacity.set(1);
    // A tiny downward tug before the spring lifts it off the perforation.
    leafY.set(4);
    setPhase("torn");
    leafControlsRef.current = [
      animate(leafY, TEAR_REST_Y, SPRING.eject),
      animate(leafRotate, TEAR_REST_ROTATE, SPRING.standard),
    ];
  };

  const handleLeafClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (phaseRef.current !== "attached") return;
    const target = event.target as Element | null;
    if (target?.closest("input, label, button")) return;
    tearCheque();
  };

  const handleLeafPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (phaseRef.current !== "torn") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    stopLeafAnimations();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* dragging still works without pointer capture */
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: leafX.get(),
      baseY: leafY.get(),
      lastY: event.clientY,
      lastAt: nowMs(),
      velocityY: 0,
    };
    setDragging(true);
  };

  const handleLeafPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const nextY = Math.min(48, drag.baseY + dy);
    leafX.set(Math.max(-44, Math.min(44, drag.baseX + dx * 0.55)));
    leafY.set(nextY);
    leafRotate.set(Math.max(-9, Math.min(7, TEAR_REST_ROTATE + dx * 0.02)));
    const at = nowMs();
    const dt = Math.max(1, at - drag.lastAt);
    drag.velocityY = (event.clientY - drag.lastY) / dt;
    drag.lastY = event.clientY;
    drag.lastAt = at;
  };

  const springToTornRest = () => {
    stopLeafAnimations();
    leafControlsRef.current = [
      animate(leafY, TEAR_REST_Y, SPRING.standard),
      animate(leafX, 0, SPRING.standard),
      animate(leafRotate, TEAR_REST_ROTATE, SPRING.standard),
    ];
  };

  const resetCheque = (clearAmount: boolean, animateIn: boolean) => {
    stopLeafAnimations();
    dragRef.current = null;
    setDragging(false);
    leafX.set(0);
    leafRotate.set(0);
    if (clearAmount) setAmountText("");
    if (animateIn) {
      leafY.set(10);
      leafOpacity.set(0);
      setPhase("attached");
      leafControlsRef.current = [
        animate(leafY, 0, SPRING.standard),
        animate(leafOpacity, 1, { duration: 0.22, ease: [0.4, 0, 0.2, 1] }),
      ];
    } else {
      leafY.set(0);
      leafOpacity.set(1);
      setPhase("attached");
    }
  };

  const flyLeafAway = () => {
    stopLeafAnimations();
    const targetY = -Math.max(window.innerHeight * 0.78, 560);
    leafControlsRef.current = [
      animate(leafY, targetY, SPRING.flight),
      animate(leafX, leafX.get() + 34, SPRING.standard),
      animate(leafRotate, leafRotate.get() + 17, SPRING.standard),
      animate(leafOpacity, 0, { duration: 0.28, delay: 0.16, ease: [0.4, 0, 0.2, 1] }),
    ];
  };

  const submitCheque = async () => {
    if (phaseRef.current !== "torn") return;
    const problem = validateAmount();
    if (problem) {
      setError(problem);
      resetCheque(false, true);
      return;
    }
    const sendAmount = amount;
    const leafRect = leafRef.current?.getBoundingClientRect();
    const targetRect = balanceTargetRef.current?.getBoundingClientRect();
    const fromX =
      leafRect && leafRect.width > 0 ? leafRect.left + leafRect.width / 2 : window.innerWidth / 2;
    const fromY =
      leafRect && leafRect.height > 0 ? leafRect.top + leafRect.height / 2 : window.innerHeight - 160;
    const toX =
      targetRect && targetRect.width > 0
        ? targetRect.left + targetRect.width / 2
        : window.innerWidth / 2;
    const toY =
      targetRect && targetRect.height > 0
        ? targetRect.top + targetRect.height / 2
        : Math.max(140, window.innerHeight * 0.22);

    onTransferStart?.();
    setPhase("sending");
    setError(null);
    hapticSelect();
    flyLeafAway();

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
      const message = transferErrorMessage(outcome.error);
      setError(message);
      toast.error(message);
      resetCheque(false, true);
      return;
    }

    const nextWallet = outcome.data?.balance_after;
    if (typeof nextWallet === "number") setWalletBalance(nextWallet);
    hapticSuccess();
    onTransferSuccess(sendAmount);
    resetCheque(true, true);
  };

  const finishLeafDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    const currentY = leafY.get();
    const climbed = TEAR_REST_Y - currentY;
    const flingUp = drag.velocityY < -0.6;
    if (climbed >= SWIPE_SEND_DISTANCE || (flingUp && climbed > 18)) {
      void submitCheque();
    } else {
      springToTornRest();
    }
  };

  const cancelLeafDrag = (event?: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (event && drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    springToTornRest();
  };

  const hint =
    error ??
    (isOwnProfile && phase === "attached"
      ? "Это ваша карта — переводы недоступны"
      : phase === "attached"
        ? "Нажмите на чек, чтобы оторвать"
        : phase === "torn"
          ? "Свайпните чек вверх ↑"
          : "Отправляем…");
  const isError = Boolean(error);

  return (
    <div className="drops-checkbook-wrap">
      <div className="drops-checkbook" data-testid="drops-checkbook">
        <div className="drops-checkbook-spine" aria-hidden="true">
          <span className="drops-checkbook-spine-brand">gpay</span>
          <span className="drops-checkbook-spine-title">чековая книжка</span>
          <span className="drops-checkbook-spine-serial">№ 000129</span>
        </div>

        <div className="drops-checkbook-pad">
          <div className="drops-checkbook-under" aria-hidden="true">
            <span className="drops-checkbook-perf" />
            <span className="drops-checkbook-under-line" />
            <span className="drops-checkbook-under-line" />
            <span className="drops-checkbook-under-line is-short" />
            {phase === "sending" && (
              <span className="drops-checkbook-under-status">Отправляем…</span>
            )}
          </div>

          <motion.div
            ref={leafRef}
            className={`drops-cheque${dragging ? " is-dragging" : ""}`}
            data-phase={phase}
            data-testid="drops-cheque"
            style={{
              x: leafX,
              y: leafY,
              rotate: leafRotate,
              opacity: leafOpacity,
            }}
            onClick={handleLeafClick}
            onPointerDown={handleLeafPointerDown}
            onPointerMove={handleLeafPointerMove}
            onPointerUp={finishLeafDrag}
            onPointerCancel={cancelLeafDrag}
            onLostPointerCapture={(event) => {
              if (dragRef.current) cancelLeafDrag(event);
            }}
          >
            <span className="drops-cheque-perf" aria-hidden="true" />
            <div className="drops-cheque-head">
              <span className="drops-cheque-title">ЧЕК</span>
              <span className="drops-cheque-recipient">
                Кому: @{recipientUsername}
                {isOwnProfile ? " (это вы)" : ""}
              </span>
            </div>

            <div className="drops-cheque-amount">
              <span className="drops-cheque-amount-label">Сумма</span>
              <CurrencyIcon kind="drops" className="drops-cheque-currency" />
              <input
                ref={inputRef}
                id="drops-cheque-amount-input"
                className="drops-cheque-input"
                data-testid="drops-cheque-input"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                placeholder="0"
                aria-label="Сумма перевода"
                aria-invalid={isError && amount < 1 ? true : undefined}
                value={amountText}
                disabled={phase !== "attached"}
                onChange={handleAmountChange}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    tearCheque();
                  }
                }}
                onFocus={() => {
                  if (error) setError(null);
                }}
              />
              <span className="drops-cheque-unit">{formatDropsLabel(amount || 0)}</span>
            </div>

            <div className="drops-cheque-foot">
              <span
                className={`drops-cheque-hint${isError ? " is-error" : ""}`}
                data-testid="drops-cheque-hint"
                role={isError ? "alert" : undefined}
              >
                {hint}
              </span>
              <span className="drops-cheque-available" title="Ваш баланс дропсов">
                {walletBalance !== null
                  ? `У вас: ${walletBalance.toLocaleString("ru-RU")} ${formatDropsLabel(walletBalance)}`
                  : "У вас: …"}
              </span>
            </div>
          </motion.div>
        </div>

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
              y: [
                flight.fromY,
                (flight.fromY + flight.toY) / 2 - 34,
                flight.toY,
              ],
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
