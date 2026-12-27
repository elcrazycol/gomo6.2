import { useEffect, useRef, useState } from "react";
import {
  animate,
  motion,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type AnimationPlaybackControls,
  type MotionStyle,
} from "motion/react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";

import { CurrencyIcon } from "@/components/CurrencyIcon";
import { UserAvatar } from "@/components/UserAvatar";
import { SPRING, springFor } from "@/lib/motion";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import "../profile/ProfileDropsCard.css";
import "./WalletCard.css";

export interface WalletCardUser {
  id?: string | null;
  username?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
}

export interface WalletCardProps {
  balance: number;
  address: string;
  user?: WalletCardUser | null;
  loading?: boolean;
}

const MAX_TILT_X = 10;
const MAX_TILT_Y = 12;
const TILT_X_PER_PX = 0.11;
const TILT_Y_PER_PX = 0.13;

interface CardDrag {
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
}

/**
 * The wallet's gpay card. Drag it around freely — it springs back on release.
 * A simple tap (without dragging) flips it to the back with the wallet code.
 */
export function WalletCard({ balance, address, user, loading = false }: WalletCardProps) {
  const reduceMotion = useReducedMotion();
  const [flipped, setFlipped] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dragging, setDragging] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const dragRef = useRef<CardDrag | null>(null);
  const suppressClickRef = useRef(false);
  const dragControlsRef = useRef<AnimationPlaybackControls[]>([]);

  const rotateX = useMotionValue(0);
  const rotateY = useMotionValue(0);

  const stopDragAnimations = () => {
    for (const controls of dragControlsRef.current) controls.stop();
    dragControlsRef.current = [];
  };

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      stopDragAnimations();
    },
    [],
  );

  const username = user?.username?.trim() || "user";
  const avatarUrl = user?.avatar_url ?? null;

  const toggle = () => setFlipped((value) => !value);

  // Same light/holo response as the profile drops card: card glare and the
  // avatar sticker's foil follow the tilt while the card is turned.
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

  const sceneStyle = {
    rotateX,
    rotateY,
    transformPerspective: 1000,
    "--glare-x": useMotionTemplate`${glareX}%`,
    "--glare-y": useMotionTemplate`${glareY}%`,
  } as unknown as MotionStyle;

  const copyAddress = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!address || suppressClickRef.current) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      toast.success("Код кошелька скопирован");
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Не удалось скопировать код");
    }
  };

  const releaseClickSuppression = () => {
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    stopDragAnimations();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.active) {
      if (Math.hypot(dx, dy) < 4) return;
      drag.active = true;
      suppressClickRef.current = true;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        /* dragging still works without pointer capture */
      }
      setDragging(true);
    }
    // Same physics/limits as the profile card's tilt.
    rotateY.set(Math.max(-MAX_TILT_Y, Math.min(MAX_TILT_Y, dx * TILT_Y_PER_PX)));
    rotateX.set(Math.max(-MAX_TILT_X, Math.min(MAX_TILT_X, -dy * TILT_X_PER_PX)));
  };

  const springCardBack = () => {
    if (reduceMotion) {
      rotateX.set(0);
      rotateY.set(0);
      return;
    }
    dragControlsRef.current = [
      animate(rotateX, 0, SPRING.standard),
      animate(rotateY, 0, SPRING.standard),
    ];
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.active) return;
    releaseClickSuppression();
    setDragging(false);
    springCardBack();
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.active) {
      releaseClickSuppression();
      setDragging(false);
      springCardBack();
    }
  };

  const handleSceneClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if ((event.target as Element | null)?.closest("button")) return;
    toggle();
  };

  return (
    <motion.div
      className="wallet-card-stage"
      initial={reduceMotion ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={springFor("standard", reduceMotion)}
    >
      <motion.div
        className={`wallet-card-scene${dragging ? " is-dragging" : ""}`}
        style={sceneStyle}
        role="button"
        tabIndex={0}
        aria-label={flipped ? "Показать лицевую сторону карты" : "Показать код кошелька"}
        aria-pressed={flipped}
        data-testid="wallet-card"
        data-flipped={flipped ? "true" : "false"}
        onClick={handleSceneClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={(event) => {
          if (dragRef.current) handlePointerCancel(event);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        }}
      >
        <motion.div
          className="wallet-card-rotor"
          animate={{ rotateY: flipped ? 180 : 0 }}
          transition={springFor("standard", reduceMotion)}
        >
          {/* Front — the same gpay card as the profile balance card. */}
          <div className="drops-card wallet-card-face wallet-card-front">
            <span className="drops-card-glare" aria-hidden="true" />

            <div className="drops-card-content">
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
                    <linearGradient id="wallet-chip-sheen" x1="0" y1="0" x2="1" y2="1">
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
                    fill="url(#wallet-chip-sheen)"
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

              <div className="drops-card-holder wallet-card-holder">
                <span className="drops-card-username">@{username}</span>
                <div className="drops-card-balance wallet-card-balance" data-testid="wallet-card-balance">
                  <CurrencyIcon kind="drops" className="drops-card-balance-icon" />
                  <span className="drops-card-balance-value">
                    {loading ? "…" : balance.toLocaleString("ru-RU")}
                  </span>
                  <span className="drops-card-balance-label">{formatDropsLabel(balance)}</span>
                </div>
              </div>
            </div>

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
                    userId={user?.id}
                    alt={user?.display_name?.trim() || username}
                    className="h-full w-full"
                  />
                  <span className="drops-card-sticker-foil" aria-hidden="true" />
                  <span className="drops-card-sticker-gloss" aria-hidden="true" />
                  <span className="drops-card-sticker-grain" aria-hidden="true" />
                  <span className="drops-card-sticker-wear" aria-hidden="true" />
                </div>
              </motion.div>
            </div>
          </div>

          {/* Back — the wallet code lives directly on the card's own surface. */}
          <div className="drops-card wallet-card-face wallet-card-back">
            <span className="drops-card-glare" aria-hidden="true" />
            <div className="wallet-card-back-content">
              <div className="wallet-card-back-top">
                <span className="drops-card-brand" aria-label="gpay">
                  gpay
                </span>
              </div>

              <div className="wallet-card-code">
                <span className="wallet-card-code-label">Код кошелька</span>
                <div className="wallet-card-code-row">
                  <button
                    type="button"
                    className="wallet-card-address"
                    data-testid="wallet-card-address"
                    aria-label={address ? `Скопировать код кошелька ${address}` : "Код кошелька загружается"}
                    disabled={!address}
                    onClick={copyAddress}
                  >
                    {address || "…"}
                  </button>
                  <button
                    type="button"
                    className="wallet-card-copy"
                    aria-label="Скопировать код кошелька"
                    disabled={!address}
                    onClick={copyAddress}
                  >
                    {copied ? <Check /> : <Copy />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </motion.div>
    </motion.div>
  );
}
