/**
 * What a click/tap on a username (post author, @mention, header nickname)
 * does: navigate straight to the full profile, or open the mini-profile card
 * first (clicking the card then opens the profile). Stored in localStorage like
 * the other appearance preferences and broadcast so open surfaces react live.
 */
export type NicknameClickBehavior = "profile" | "mini";

export const NICKNAME_CLICK_BEHAVIOR_KEY = "nickname-click-behavior";

export const DEFAULT_NICKNAME_CLICK_BEHAVIOR: NicknameClickBehavior = "mini";

export const NICKNAME_CLICK_BEHAVIOR_EVENT = "gomo6:nickname-click-behavior";

export const getNicknameClickBehavior = (): NicknameClickBehavior => {
  try {
    const saved = localStorage.getItem(NICKNAME_CLICK_BEHAVIOR_KEY);
    return saved === "profile" || saved === "mini"
      ? saved
      : DEFAULT_NICKNAME_CLICK_BEHAVIOR;
  } catch {
    return DEFAULT_NICKNAME_CLICK_BEHAVIOR;
  }
};

export const setNicknameClickBehavior = (behavior: NicknameClickBehavior): void => {
  try {
    localStorage.setItem(NICKNAME_CLICK_BEHAVIOR_KEY, behavior);
  } catch {
    // localStorage may be unavailable (private mode / tests) — still broadcast.
  }
  window.dispatchEvent(
    new CustomEvent(NICKNAME_CLICK_BEHAVIOR_EVENT, { detail: { behavior } }),
  );
};
