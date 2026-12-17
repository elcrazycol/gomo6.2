/**
 * Stories rail visibility preference — Settings → Appearance → Interface
 * (show/hide) and the long-press «Скрыть панель» action on the rail itself.
 * Stored in localStorage and broadcast so an open feed hides/shows instantly.
 */

export const STORIES_RAIL_HIDDEN_KEY = "stories-rail-hidden";
export const STORIES_RAIL_HIDDEN_EVENT = "gomo6:stories-rail-hidden";

export const getStoriesRailHidden = (): boolean => {
  try {
    return localStorage.getItem(STORIES_RAIL_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
};

export const setStoriesRailHidden = (hidden: boolean): void => {
  try {
    if (hidden) localStorage.setItem(STORIES_RAIL_HIDDEN_KEY, "1");
    else localStorage.removeItem(STORIES_RAIL_HIDDEN_KEY);
  } catch {
    // localStorage may be unavailable (private mode / tests)
  }
  window.dispatchEvent(new CustomEvent(STORIES_RAIL_HIDDEN_EVENT, { detail: { hidden } }));
};
