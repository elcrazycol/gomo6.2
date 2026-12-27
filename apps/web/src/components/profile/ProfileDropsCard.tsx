import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type AnimationPlaybackControls,
  type MotionStyle,
} from "motion/react";

import { CurrencyIcon } from "@/components/CurrencyIcon";
import { UserAvatar } from "@/components/UserAvatar";
import { SPRING, springFor } from "@/lib/motion";
import { toViewportRect, type ViewportRect } from "@/utils/domRect";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { dispatchProfileCacheInvalidate } from "@/utils/profileCustomization";
import { DropsTransferInput } from "./DropsTransferInput";
import "./ProfileDropsCard.css";

const CARD_ASPECT = 1.6;
const CARD_MAX_WIDTH = 400;
const CARD_MIN_TOP = 64;
const CARD_MAX_TOP = 96;
const CARD_TOP_RATIO = 0.09;

const MAX_TILT_X = 10;
const MAX_TILT_Y = 12;
const TILT_X_PER_PX = 0.11;
const TILT_Y_PER_PX = 0.13;

interface CardGeometry {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Final card box — fixed in the upper part of the viewport, centred. */
function computeCardGeometry(): CardGeometry {
  const vw = typeof window !== "undefined" ? window.innerWidth : 390;
  const vh = typeof window !== "undefined" ? window.innerHeight : 844;
  const top = Math.max(
    CARD_MIN_TOP,
    Math.min(CARD_MAX_TOP, Math.round(vh * CARD_TOP_RATIO)),
  );
  const maxWidth = Math.min(CARD_MAX_WIDTH, Math.max(0, vw - 32));
  const maxHeight = Math.max(140, vh - top - 48);
  let width = maxWidth;
  let height = width / CARD_ASPECT;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * CARD_ASPECT;
  }
  return { left: (vw - width) / 2, top, width, height };
}

export interface ProfileDropsCardProps {
  balance: number;
  username: string;
  avatarUrl?: string | null;
  userId: string;
  isOwnProfile?: boolean;
  /** Signed-in viewer; null/undefined hides the transfer checkbook. */
  viewerUserId?: string | null;
}

/**
 * The profile drops-balance pill + the bank card it unfolds into.
 *
 * Triggering it expands the pill into a payment-card-sized card near the top
 * of the viewport (portalled to <body>, because the profile header lives in
 * transformed/overflow-hidden banner stacks). The card can be held and tilted
 * a little; on release it springs back upright, while the avatar sticker's
 * foil texture shifts with the tilt.
 */
export function ProfileDropsCard({
  balance,
  username,
  avatarUrl,
  userId,
  isOwnProfile = false,
  viewerUserId = null,
}: ProfileDropsCardProps) {
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<ViewportRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);

  const openCard = () => {
    const rect = toViewportRect(triggerRef.current?.getBoundingClientRect());
    if (!rect) return;
    restoreFocusRef.current = false;
    setOrigin(rect);
    setOpen(true);
  };

  const closeCard = useCallback(() => {
    restoreFocusRef.current = true;
    setOpen(false);
  }, []);

  const handleExitComplete = () => {
    setOrigin(null);
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  };

  const label = formatDropsLabel(balance);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openCard}
        title="Баланс дропсов"
        aria-label={`Баланс: ${balance} ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="mt-1 inline-flex cursor-pointer select-none items-center gap-1.5 rounded-full border border-border/60 bg-surface/60 px-2.5 py-0.5 text-[12px] text-muted-foreground transition-[transform,background-color,border-color,color] duration-150 hover:border-primary/45 hover:bg-surface hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <CurrencyIcon kind="drops" className="h-3.5 w-3.5" />
        <span className="font-semibold tabular-nums text-foreground">
          {balance.toLocaleString("ru-RU")}
        </span>
        <span>{label}</span>
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence onExitComplete={handleExitComplete}>
            {open && origin && (
              <DropsBankCardDialog
                key="drops-bank-card"
                balance={balance}
                username={username}
                avatarUrl={avatarUrl}
                userId={userId}
                isOwnProfile={isOwnProfile}
                viewerUserId={viewerUserId}
                origin={origin}
                onClose={closeCard}
              />
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}

interface DropsBankCardDialogProps {
  balance: number;
  username: string;
  avatarUrl?: string | null;
  userId: string;
  isOwnProfile: boolean;
  viewerUserId: string | null;
  origin: ViewportRect;
  onClose: () => void;
}

function DropsBankCardDialog({
  balance,
  username,
  avatarUrl,
  userId,
  isOwnProfile,
  viewerUserId,
  origin,
  onClose,
}: DropsBankCardDialogProps) {
  const reduceMotion = useReducedMotion();
  const geometry = useMemo(computeCardGeometry, []);
  const cardRadius = Math.max(18, Math.min(26, geometry.width * 0.065));
  const shellRef = useRef<HTMLDivElement>(null);
  const balanceRef = useRef<HTMLDivElement>(null);
  const [cardBalance, setCardBalance] = useState(balance);
  const cardBalanceRef = useRef(balance);
  const latestBalancePropRef = useRef(balance);
  latestBalancePropRef.current = balance;
  const pendingBaseRef = useRef<number | null>(null);
  const balanceAnimatingRef = useRef(false);
  const balanceCountRef = useRef<AnimationPlaybackControls | null>(null);
  const cardPulseRef = useRef<AnimationPlaybackControls[]>([]);
  const cardScale = useMotionValue(1);
  const pulseGlow = useMotionValue(0);
  const balanceScale = useMotionValue(1);

  useEffect(() => {
    // A realtime balance push can arrive at the recipient before the flown
    // number lands. Keep the pending transfer's base snapshot and let the
    // landing handler apply the credit exactly once.
    if (pendingBaseRef.current !== null || balanceAnimatingRef.current) return;
    cardBalanceRef.current = balance;
    setCardBalance(balance);
  }, [balance]);

  const handleTransferStart = useCallback(() => {
    pendingBaseRef.current = Math.max(latestBalancePropRef.current, cardBalanceRef.current);
  }, []);

  const handleTransferFailed = useCallback(() => {
    pendingBaseRef.current = null;
  }, []);

  const stopCardPulse = useCallback(() => {
    for (const controls of cardPulseRef.current) controls.stop();
    cardPulseRef.current = [];
  }, []);

  useEffect(
    () => () => {
      balanceCountRef.current?.stop();
      stopCardPulse();
    },
    [stopCardPulse],
  );

  // A successful transfer lands on the card: the balance counts up, the digits
  // pop, the card pulses and a soft flash washes over it.
  const handleTransferSuccess = useCallback(
    (amount: number) => {
      const base = pendingBaseRef.current ?? cardBalanceRef.current;
      pendingBaseRef.current = null;
      const previous = cardBalanceRef.current;
      const next = Math.max(base + amount, latestBalancePropRef.current);
      cardBalanceRef.current = next;
      if (reduceMotion) {
        setCardBalance(next);
      } else {
        balanceAnimatingRef.current = true;
        balanceCountRef.current?.stop();
        balanceCountRef.current = animate(previous, next, {
          ...SPRING.reveal,
          onUpdate: (value) => setCardBalance(Math.round(value)),
          onComplete: () => {
            setCardBalance(next);
            cardBalanceRef.current = next;
            balanceAnimatingRef.current = false;
            balanceCountRef.current = null;
          },
        });
        stopCardPulse();
        cardScale.set(1.075);
        balanceScale.set(1.3);
        pulseGlow.set(0.85);
        cardPulseRef.current = [
          animate(cardScale, 1, SPRING.bouncy),
          animate(balanceScale, 1, SPRING.bouncy),
          animate(pulseGlow, 0, { duration: 0.55, ease: [0.4, 0, 0.2, 1] }),
        ];
      }
      dispatchProfileCacheInvalidate(userId);
      if (viewerUserId) dispatchProfileCacheInvalidate(viewerUserId);
    },
    [balanceScale, cardScale, pulseGlow, reduceMotion, stopCardPulse, userId, viewerUserId],
  );

  // Tilt is direct manipulation: rotation follows the pointer, then springs
  // back to the upright position on release.
  const rotateX = useMotionValue(0);
  const rotateY = useMotionValue(0);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null);
  const settleRef = useRef<AnimationPlaybackControls[]>([]);
  const [dragging, setDragging] = useState(false);

  const stopSettle = useCallback(() => {
    for (const controls of settleRef.current) controls.stop();
    settleRef.current = [];
  }, []);

  useEffect(() => stopSettle, [stopSettle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    shellRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [onClose]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    stopSettle();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* pointer capture is a nicety; dragging still works without it */
    }
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    rotateY.set(Math.max(-MAX_TILT_Y, Math.min(MAX_TILT_Y, dx * TILT_Y_PER_PX)));
    rotateX.set(Math.max(-MAX_TILT_X, Math.min(MAX_TILT_X, -dy * TILT_X_PER_PX)));
  };

  const releaseTilt = (event?: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (event && drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (reduceMotion) {
      rotateX.set(0);
      rotateY.set(0);
      return;
    }
    stopSettle();
    settleRef.current = [
      animate(rotateX, 0, SPRING.standard),
      animate(rotateY, 0, SPRING.standard),
    ];
  };

  // The sticker is a holographic foil: gradient position, sweep angle and hue
  // all follow the card's tilt, so its texture visibly changes as it turns.
  const holoX = useTransform([rotateX, rotateY], ([x, y]: number[]) => 50 + y * 4.2 + x * 1.4);
  const holoY = useTransform([rotateX, rotateY], ([x, y]: number[]) => 50 - x * 4.2 + y * 1.4);
  const holoAngle = useTransform([rotateX, rotateY], ([x, y]: number[]) => 112 + y * 4.4 - x * 1.8);
  const holoHue = useTransform([rotateX, rotateY], ([x, y]: number[]) => y * 14 - x * 9);
  const glareX = useTransform(rotateY, [-MAX_TILT_Y, MAX_TILT_Y], [18, 82]);
  const glareY = useTransform(rotateX, [-MAX_TILT_X, MAX_TILT_X], [18, 82]);

  const stickerVars = {
    "--holo-x": useMotionTemplate`${holoX}%`,
    "--holo-y": useMotionTemplate`${holoY}%`,
    "--holo-angle": useMotionTemplate`${holoAngle}deg`,
    "--holo-hue": useMotionTemplate`${holoHue}deg`,
  } as unknown as MotionStyle;

  const cardStyle = {
    rotateX,
    rotateY,
    scale: cardScale,
    transformPerspective: 1000,
    "--glare-x": useMotionTemplate`${glareX}%`,
    "--glare-y": useMotionTemplate`${glareY}%`,
  } as unknown as MotionStyle;

  const collapsed = {
    x: origin.x + origin.width / 2 - (geometry.left + geometry.width / 2),
    y: origin.y + origin.height / 2 - (geometry.top + geometry.height / 2),
    scaleX: Math.max(0.05, origin.width / geometry.width),
    scaleY: Math.max(0.05, origin.height / geometry.height),
  };

  const expansionTransition = reduceMotion
    ? { duration: 0 }
    : {
        ...springFor("flight", reduceMotion),
        opacity: { duration: 0.18, ease: [0.4, 0, 0.2, 1] },
      };

  return (
    <motion.div
      className="drops-card-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Карта gpay @${username}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.18, ease: [0.4, 0, 0.2, 1] }}
    >
      <div className="drops-card-backdrop" aria-hidden="true" onClick={onClose} />

      <motion.div
        ref={shellRef}
        className="drops-card-shell"
        data-testid="drops-bank-card"
        tabIndex={-1}
        style={{
          left: geometry.left,
          top: geometry.top,
          width: geometry.width,
          height: geometry.height,
        }}
        initial={reduceMotion ? { opacity: 0 } : { ...collapsed, opacity: 1 }}
        animate={reduceMotion ? { opacity: 1 } : { x: 0, y: 0, scaleX: 1, scaleY: 1, opacity: 1 }}
        exit={
          reduceMotion
            ? { opacity: 0 }
            : {
                ...collapsed,
                opacity: 0,
                transition: {
                  ...springFor("flight", reduceMotion),
                  opacity: { duration: 0.16, ease: [0.4, 0, 0.2, 1] },
                },
              }
        }
        transition={expansionTransition}
      >
        <motion.div
          className={`drops-card${dragging ? " is-dragging" : ""}`}
          style={cardStyle}
          initial={reduceMotion ? false : { borderRadius: 999 }}
          animate={{ borderRadius: cardRadius }}
          exit={reduceMotion ? undefined : { borderRadius: 999 }}
          transition={{ borderRadius: springFor("shape", reduceMotion) }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={releaseTilt}
          onPointerCancel={releaseTilt}
          onLostPointerCapture={releaseTilt}
        >
          <span className="drops-card-glare" aria-hidden="true" />
          <motion.span
            className="drops-card-pulse"
            style={{ opacity: pulseGlow }}
            aria-hidden="true"
          />

          <motion.div
            className="drops-card-content"
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{
              delay: reduceMotion ? 0 : 0.1,
              duration: reduceMotion ? 0 : 0.2,
              ease: [0.4, 0, 0.2, 1],
            }}
          >
            <div className="drops-card-top">
              <span className="drops-card-brand" aria-label="gpay">
                gpay
              </span>
              <svg
                className="drops-card-chip"
                viewBox="0 0 40 30"
                aria-hidden="true"
                focusable="false"
              >
                <defs>
                  <linearGradient id="drops-chip-sheen" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#ffffff" stopOpacity="0.78" />
                    <stop offset="0.48" stopColor="#ffffff" stopOpacity="0.34" />
                    <stop offset="1" stopColor="#ffffff" stopOpacity="0.6" />
                  </linearGradient>
                </defs>
                <rect
                  x="1"
                  y="1"
                  width="38"
                  height="28"
                  rx="6"
                  fill="url(#drops-chip-sheen)"
                  stroke="rgba(255,255,255,0.4)"
                  strokeWidth="1"
                />
                <path
                  d="M1 11h13M1 19h13M26 11h13M26 19h13M14 1v28M26 1v28M14 15h12"
                  fill="none"
                  stroke="rgba(0,0,0,0.28)"
                  strokeWidth="1.2"
                />
              </svg>
            </div>

            <div className="drops-card-holder">
              <span className="drops-card-username">@{username}</span>
              <div className="drops-card-balance" ref={balanceRef}>
                <CurrencyIcon kind="drops" className="drops-card-balance-icon" />
                <motion.span className="drops-card-balance-value" style={{ scale: balanceScale }}>
                  {cardBalance.toLocaleString("ru-RU")}
                </motion.span>
                <span className="drops-card-balance-label">{formatDropsLabel(cardBalance)}</span>
              </div>
            </div>
          </motion.div>

          <div className="drops-card-sticker-anchor">
            <motion.div
              className="drops-card-sticker"
              style={stickerVars}
              initial={reduceMotion ? false : { opacity: 0, scale: 0.72, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{
                ...springFor("pop", reduceMotion),
                delay: reduceMotion ? 0 : 0.14,
              }}
            >
              <div className="drops-card-sticker-face">
                <UserAvatar
                  src={avatarUrl}
                  userId={userId}
                  alt={`Аватар @${username}`}
                  className="h-full w-full"
                />
                <span className="drops-card-sticker-foil" aria-hidden="true" />
                <span className="drops-card-sticker-gloss" aria-hidden="true" />
                <span className="drops-card-sticker-grain" aria-hidden="true" />
                <span className="drops-card-sticker-wear" aria-hidden="true" />
              </div>
            </motion.div>
          </div>
        </motion.div>
      </motion.div>

      {viewerUserId && (
        <DropsTransferInput
          recipientUsername={username}
          viewerUserId={viewerUserId}
          isOwnProfile={isOwnProfile}
          balanceTargetRef={balanceRef}
          onTransferSuccess={handleTransferSuccess}
          onTransferStart={handleTransferStart}
          onTransferFailed={handleTransferFailed}
        />
      )}
    </motion.div>
  );
}
