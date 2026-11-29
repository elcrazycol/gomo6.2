import { useCallback, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { hapticTick } from "@/lib/haptics";
import { SPRING, springFor } from "@/lib/motion";
import type { ReactionSummary } from "./types";
import { QUICK_REACTIONS, REACTION_SET, describeChip } from "./reactions";

// ─── The reaction bar of the long-press panel ──────────────────────────────
// Telegram's model: the bar floats over the message's top edge while the action
// panel is open. The quick set is one row (the first entry is what a double-tap
// applies); "+" unfolds the rest of the set in place, so the whole gesture stays
// in the same overlay — no second sheet, no navigation, no lost position.
//
// The bar is real UI inside the floated layer (the message itself is a
// non-interactive clone there), which is why it can be pressed while the chat
// behind it is blurred.

/** Same spring language as the action panel: it pops in and is let go the same
 *  way, with the fade kept to the tail of the exit. */
const BAR_ENTER = { opacity: 0, y: 4, scale: 0.86 } as const;
const BAR_REST = { opacity: 1, y: 0, scale: 1 } as const;
const BAR_EXIT = { opacity: 0, y: 10, scale: 0.9 } as const;
const BAR_EXIT_TRANSITION = {
  ...SPRING.snappy,
  opacity: { duration: 0.07, delay: 0.09, ease: "linear" },
} as const;

interface Props {
  chips: ReactionSummary[];
  viewerId: string;
  onPick: (emoji: string) => void;
  /** The panel is playing its exit: the bar leaves with it instead of hanging
   *  over the message while it glides back to its slot. */
  closing?: boolean;
}

export function ReactionBar({ chips, viewerId, onPick, closing }: Props) {
  const [expanded, setExpanded] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  const reduceMotion = useReducedMotion();

  // A press inside the bar must never reach the overlay's outside-tap handler,
  // and Escape folds the grid back before it closes the panel.
  const stop = useCallback((event: React.SyntheticEvent) => event.stopPropagation(), []);

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setExpanded(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [expanded]);

  const mine = new Set(chips.filter((chip) => chip.mine).map((chip) => chip.emoji));

  return (
    <motion.div
      ref={barRef}
      className={`msg-reaction-bar${expanded ? " is-expanded" : ""}${closing ? " is-closing" : ""}`}
      role="group"
      aria-label="Быстрые реакции"
      initial={BAR_ENTER}
      animate={closing ? BAR_EXIT : BAR_REST}
      transition={reduceMotion
        ? { duration: 0 }
        : closing ? BAR_EXIT_TRANSITION : springFor("snappy", reduceMotion)}
      onPointerDown={stop}
      onPointerUp={stop}
      onTouchStart={stop}
      onTouchEnd={stop}
      onContextMenu={(event) => event.preventDefault()}
    >
      {expanded ? (
        <div className="msg-reaction-grid">
          {REACTION_SET.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className={`msg-reaction-pick${mine.has(emoji) ? " is-mine" : ""}`}
              onClick={() => {
                hapticTick(6);
                onPick(emoji);
              }}
              aria-pressed={mine.has(emoji)}
              aria-label={emoji}
            >
              {emoji}
            </button>
          ))}
        </div>
      ) : (
        <div className="msg-reaction-row">
          {QUICK_REACTIONS.map((emoji) => {
            const chip = chips.find((entry) => entry.emoji === emoji);
            return (
              <button
                key={emoji}
                type="button"
                className={`msg-reaction-pick${mine.has(emoji) ? " is-mine" : ""}`}
                onClick={() => {
                  hapticTick(6);
                  onPick(emoji);
                }}
                aria-pressed={mine.has(emoji)}
                aria-label={emoji}
                title={chip ? describeChip(chip, viewerId) : undefined}
              >
                {emoji}
              </button>
            );
          })}
          <button
            type="button"
            className="msg-reaction-pick msg-reaction-more"
            onClick={() => {
              hapticTick(4);
              setExpanded(true);
            }}
            aria-label="Ещё реакции"
            title="Ещё реакции"
          >
            +
          </button>
        </div>
      )}
    </motion.div>
  );
}
