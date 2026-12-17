import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  NAVIGATION_STYLES,
  NAVIGATION_STYLE_EVENT,
  NAVIGATION_STYLE_KEY,
  DEFAULT_NAVIGATION_STYLE,
  getNavigationStyle,
  setNavigationStyle,
} from "./navigationStyle";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("navigation style preference", () => {
  it("defaults to the new side-menu navigation when nothing is stored", () => {
    expect(DEFAULT_NAVIGATION_STYLE).toBe("modern");
    expect(getNavigationStyle()).toBe("modern");
  });

  it("returns a stored valid value", () => {
    localStorage.setItem(NAVIGATION_STYLE_KEY, "classic");
    expect(getNavigationStyle()).toBe("classic");
  });

  it("falls back to the default on an unknown value", () => {
    localStorage.setItem(NAVIGATION_STYLE_KEY, "pager");
    expect(getNavigationStyle()).toBe("modern");
  });

  it("persists the choice and broadcasts it", () => {
    const listener = vi.fn();
    window.addEventListener(NAVIGATION_STYLE_EVENT, listener);

    setNavigationStyle("classic");

    expect(localStorage.getItem(NAVIGATION_STYLE_KEY)).toBe("classic");
    expect(getNavigationStyle()).toBe("classic");
    expect(listener).toHaveBeenCalledTimes(1);

    window.removeEventListener(NAVIGATION_STYLE_EVENT, listener);
  });

  it("exposes both options, with the new navigation first", () => {
    expect(NAVIGATION_STYLES.map((style) => style.id)).toEqual(["modern", "classic"]);
  });
});
