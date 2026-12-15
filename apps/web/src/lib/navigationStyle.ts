/**
 * Navigation style — new side-menu navigation (default) vs the classic mobile
 * bottom tab bar + old side menu. Stored in localStorage like the other
 * appearance preferences (theme, header behaviour, profile view mode) and
 * broadcast so an already-open AppLayout switches without a reload.
 */

export type NavigationStyle = "modern" | "classic";

export const NAVIGATION_STYLE_KEY = "navigation-style";

export const DEFAULT_NAVIGATION_STYLE: NavigationStyle = "modern";

export const NAVIGATION_STYLES: readonly {
  id: NavigationStyle;
  labelKey: string;
  descriptionKey: string;
}[] = [
  {
    id: "modern",
    labelKey: "settings2.navModern",
    descriptionKey: "settings2.navModernDesc",
  },
  {
    id: "classic",
    labelKey: "settings2.navClassic",
    descriptionKey: "settings2.navClassicDesc",
  },
];

/** Broadcast so AppLayout hears a change made in Settings → Appearance. */
export const NAVIGATION_STYLE_EVENT = "gomo6:navigation-style";

export const getNavigationStyle = (): NavigationStyle => {
  try {
    const saved = localStorage.getItem(NAVIGATION_STYLE_KEY);
    return NAVIGATION_STYLES.some((style) => style.id === saved)
      ? (saved as NavigationStyle)
      : DEFAULT_NAVIGATION_STYLE;
  } catch {
    return DEFAULT_NAVIGATION_STYLE;
  }
};

export const setNavigationStyle = (style: NavigationStyle): void => {
  try {
    localStorage.setItem(NAVIGATION_STYLE_KEY, style);
  } catch {
    // localStorage can be unavailable (private mode / tests)
  }
  window.dispatchEvent(new CustomEvent(NAVIGATION_STYLE_EVENT, { detail: { style } }));
};
