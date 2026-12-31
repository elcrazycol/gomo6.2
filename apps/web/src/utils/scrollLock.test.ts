import { afterEach, describe, expect, it } from "vitest";
import { lockPageScroll } from "./scrollLock";

describe("lockPageScroll", () => {
  afterEach(() => {
    document.documentElement.style.cssText = "";
    document.body.style.cssText = "";
  });

  it("locks html and body while held", () => {
    const release = lockPageScroll();
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.documentElement.style.overscrollBehavior).toBe("none");
    release();
    expect(document.documentElement.style.overflow).toBe("");
    expect(document.body.style.overflow).toBe("");
    expect(document.documentElement.style.overscrollBehavior).toBe("");
  });

  it("keeps the page locked until the last holder releases, in any order", () => {
    const releaseOuter = lockPageScroll();
    const releaseInner = lockPageScroll();
    // Outer closes/unmounts first (the nested-overlay case that used to leave
    // the page stuck at overflow: hidden).
    releaseOuter();
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(document.body.style.overflow).toBe("hidden");
    releaseInner();
    expect(document.documentElement.style.overflow).toBe("");
    expect(document.body.style.overflow).toBe("");
    expect(document.documentElement.style.overscrollBehavior).toBe("");
  });

  it("is idempotent per release function", () => {
    const releaseFirst = lockPageScroll();
    const releaseSecond = lockPageScroll();
    releaseFirst();
    releaseFirst();
    expect(document.body.style.overflow).toBe("hidden");
    releaseSecond();
    expect(document.body.style.overflow).toBe("");
  });
});
