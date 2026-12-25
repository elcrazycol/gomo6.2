import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSwipeBackToClose } from "./useSwipeBackToClose";

let closeRef: (() => void) | null = null;

function Harness({ open, onBack }: { open: boolean; onBack: () => void }) {
  const { panelRef, close, isBackDragging } = useSwipeBackToClose({ enabled: true, open, onBack });
  closeRef = close;
  return (
    <div className="messenger-shell">
      <aside className="sidebar-panel" />
      <div className="sidebar-depth-scrim" />
      <section
        ref={panelRef}
        className={`chat-panel${open ? " is-open" : ""}${isBackDragging ? " is-back-dragging" : ""}`}
      />
    </div>
  );
}

function mockReducedMotion(reduced: boolean) {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: reduced && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = original;
  };
}

describe("useSwipeBackToClose", () => {
  beforeEach(() => {
    closeRef = null;
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("animates the panel out with inline transforms and calls onBack after the transition", () => {
    vi.useFakeTimers();
    const restore = mockReducedMotion(false);
    try {
      const onBack = vi.fn();
      const { container } = render(<Harness open onBack={onBack} />);
      const panel = container.querySelector<HTMLElement>(".chat-panel")!;
      const sidebar = container.querySelector<HTMLElement>(".sidebar-panel")!;
      const scrim = container.querySelector<HTMLElement>(".sidebar-depth-scrim")!;

      act(() => closeRef?.());

      expect(panel.style.transform).toContain("translate3d(");
      expect(sidebar.style.transform).toBe("translate3d(0, 0, 0)");
      expect(scrim.style.opacity).toBe("0");
      expect(onBack).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(320);
      });
      expect(onBack).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("closes immediately under reduced motion", () => {
    const restore = mockReducedMotion(true);
    try {
      const onBack = vi.fn();
      render(<Harness open onBack={onBack} />);
      act(() => closeRef?.());
      expect(onBack).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("ignores swipes that start inside the user-info panel or selection mode", () => {
    const restore = mockReducedMotion(false);
    try {
      const onBack = vi.fn();
      const { container } = render(<Harness open onBack={onBack} />);
      const panel = container.querySelector<HTMLElement>(".chat-panel")!;
      const info = document.createElement("aside");
      info.className = "user-info-panel is-open";
      const infoBody = document.createElement("div");
      info.appendChild(infoBody);
      panel.appendChild(info);

      fireEvent.touchStart(infoBody, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchMove(infoBody, { touches: [{ clientX: 180, clientY: 10 }] });
      fireEvent.touchEnd(infoBody);
      expect(panel.style.transform).toBe("");

      // Swipe on the panel itself still works when no overlay owns it.
      info.remove();
      fireEvent.touchStart(panel, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchMove(panel, { touches: [{ clientX: 180, clientY: 10 }] });
      expect(panel.style.transform).not.toBe("");
      fireEvent.touchEnd(panel);
    } finally {
      restore();
    }
  });

  it("does not start a back-swipe while selection mode is active", () => {
    const restore = mockReducedMotion(false);
    try {
      const onBack = vi.fn();
      const { container } = render(<Harness open onBack={onBack} />);
      const panel = container.querySelector<HTMLElement>(".chat-panel")!;
      const root = document.createElement("div");
      root.className = "chat-view-dnd-root has-selection";
      panel.appendChild(root);

      fireEvent.touchStart(root, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchMove(root, { touches: [{ clientX: 180, clientY: 10 }] });
      fireEvent.touchEnd(root);
      expect(panel.style.transform).toBe("");
    } finally {
      restore();
    }
  });

  it("dismisses the soft keyboard (blurs the focused editor) when a back-swipe commits", () => {
    const restore = mockReducedMotion(false);
    try {
      const onBack = vi.fn();
      const { container } = render(<Harness open onBack={onBack} />);
      const panel = container.querySelector<HTMLElement>(".chat-panel")!;
      const input = document.createElement("textarea");
      panel.appendChild(input);
      input.focus();
      expect(document.activeElement).toBe(input);

      fireEvent.touchStart(input, { touches: [{ clientX: 10, clientY: 10 }] });
      // Below the arm dead zone: the finger has not committed to a swipe yet,
      // so typing focus must stay untouched.
      fireEvent.touchMove(input, { touches: [{ clientX: 20, clientY: 10 }] });
      expect(document.activeElement).toBe(input);

      fireEvent.touchMove(input, { touches: [{ clientX: 110, clientY: 10 }] });
      expect(document.activeElement).not.toBe(input);
      expect(panel.style.transform).toBe("translate3d(84px, 0, 0)");

      fireEvent.touchEnd(input);
    } finally {
      restore();
    }
  });

  it("follows the finger and snaps back by handing control to the stylesheet", () => {
    const restore = mockReducedMotion(false);
    try {
      const onBack = vi.fn();
      const { container } = render(<Harness open onBack={onBack} />);
      const panel = container.querySelector<HTMLElement>(".chat-panel")!;
      const scrim = container.querySelector<HTMLElement>(".sidebar-depth-scrim")!;

      fireEvent.touchStart(panel, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchMove(panel, { touches: [{ clientX: 110, clientY: 12 }] });
      expect(panel.style.transition).toBe("none");
      expect(panel.style.transform).toBe("translate3d(84px, 0, 0)");
      expect(Number(scrim.style.opacity)).toBeLessThan(1);

      fireEvent.touchEnd(panel);
      // Short drag → snap back: inline overrides are cleared so `.is-open` +
      // the CSS transition take the panel home.
      expect(panel.style.transform).toBe("");
      expect(panel.style.transition).toBe("");
      expect(scrim.style.opacity).toBe("");
      expect(onBack).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});
