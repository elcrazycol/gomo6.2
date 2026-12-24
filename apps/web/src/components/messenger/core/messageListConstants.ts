// ── Behaviour constants ────────────────────────────────────────────────────

/**
 * Distance from the newest message that still counts as "the reader is following
 * the conversation": arrivals keep gliding in, the unread badge stays hidden.
 */
export const FOLLOW_SLACK = 100;
/**
 * How many commits the open placement may wait for the window to become
 * scrollable (a warm cache or an in-flight page mounts fewer rows than the
 * viewport). Past this, the placement settles where it is.
 */
export const INITIAL_PLACEMENT_ATTEMPTS = 5;
/**
 * The band around the bottom trigger in which native scroll snapping is armed
 * (Telegram's `BOTTOM_SNAP_THRESHOLD`). Outside it the reader is exploring
 * history and snapping must not pull them back.
 */
export const BOTTOM_SNAP_THRESHOLD = 7;
/** How close to the mounted top/bottom a new page is mounted (Telegram: 750). */
export const HISTORY_TRIGGER_MARGIN = 750;
/**
 * Where the *request* for the next page starts. Much earlier than the mount
 * trigger: a request touches no DOM, so it is safe mid-fling and it takes the
 * network out of the wait when the reader reaches the mounted top. A phone row
 * is ~50-90px, so this keeps several pages ahead of a fast fling (the store
 * buffers two, the rest are cheap no-ops).
 */
export const PREFETCH_PX = 12000;
/** Minimum gap between two older-history requests (burst guard). */
export const LOAD_COOLDOWN_MS = 400;
/**
 * How long the scroller must be quiet before the work that needs a verified
 * rest: reading the read line, and — on an engine without native scroll
 * anchoring — mounting rows above the viewport. A quiet event stream is not
 * proof of a rest on iOS, so the rest is verified from the position itself: the
 * position must be unchanged since the last observation, whatever the timer says.
 *
 * This is the delay between "the reader stopped" and "the page is mounted" on
 * WebKit, so it is kept at Telegram Web's debounce scale (~100ms) rather than
 * generous: the verification, not the timer, is what makes the rest safe.
 */
export const REST_MS = 80;
/**
 * The gap a focused message keeps from the viewport edge (Telegram Web's
 * `FOCUS_MARGIN` / `BOTTOM_FOCUS_MARGIN`, both in rem there).
 */
export const FOCUS_MARGIN = 20;
/**
 * How much of a jump to the bottom is *animated*. The rest is covered at once:
 * gliding through thousands of pixels reads as a hang. Telegram Web's
 * `BOTTOM_FOCUS_OFFSET`, used when the viewport was replaced under the glide
 * (which is exactly a jump-to-bottom or a jump-to-message here).
 */
export const BOTTOM_FOCUS_DISTANCE = 500;
/**
 * Telegram's `body.is-scrolling-messages`: set while the reader is scrolling and
 * removed a beat after they stop. The floating date is gated on it in CSS, so at
 * rest the date steps aside instead of hanging over the list (their rule, their
 * delay — 1s of `runDebounced`).
 */
export const SCROLLING_CLASS = "is-scrolling-messages";
export const SCROLLING_FLAG_MS = 900;
/** Distance the unread divider keeps from the top when a chat opens on it. */
export const UNREAD_DIVIDER_TOP = 12;
/**
 * How long an arrival keeps the "the reader is following" state pinned
 * (Telegram Web's `TOOLS_FREEZE_TIMEOUT`): while a tall incoming message is being
 * brought in, the position is momentarily further from the bottom than the slack,
 * and without the freeze the "to the newest message" button would flash on and off.
 */
export const FOLLOWING_FREEZE_MS = 350;
/** Redisplays a jumped-to message for this long. */
export const FLASH_MS = 1400;
/** How many pages `scrollToMessage` may fetch while looking for its target. */
export const MAX_JUMP_PAGES = 20;

// ── Public API ─────────────────────────────────────────────────────────────


