import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor, act } from "@testing-library/react";
import { Lightbox, type LightboxItem } from "./Lightbox";

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => keyOrUrl || null,
}));

// Deterministic embla stub: scrollTo updates the selected snap and synchronously
// fires the "select" listeners, so keyboard/thumbnail navigation is testable
// without real animation timing.
vi.mock("embla-carousel-react", () => {
  type EmblaApi = {
    on: (event: string, cb: () => void) => EmblaApi;
    off: (event: string, cb: () => void) => EmblaApi;
    scrollTo: (index: number) => EmblaApi;
    selectedScrollSnap: () => number;
  };
  return {
    __esModule: true,
    default: () => {
      let currentIndex = 0;
      const listeners: Record<string, Array<() => void>> = {};
      const api: EmblaApi = {
        on(event, cb) {
          (listeners[event] ??= []).push(cb);
          return api;
        },
        off(event, cb) {
          listeners[event] = (listeners[event] ?? []).filter((f) => f !== cb);
          return api;
        },
        scrollTo(index) {
          currentIndex = index;
          (listeners.select ?? []).forEach((cb) => cb());
          return api;
        },
        selectedScrollSnap() {
          return currentIndex;
        },
      };
      return [() => {}, api];
    },
  };
});

function makeItem(url: string, type: LightboxItem["type"] = "image"): LightboxItem {
  return {
    url,
    type,
    name: url,
    size: 1000,
    mime: type === "image" ? "image/jpeg" : "video/mp4",
    ...(type === "image" ? { meta: JSON.stringify({ width: 800, height: 600 }) } : {}),
  };
}

function query(selector: string): HTMLElement {
  const el = document.body.querySelector(selector);
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

/** Scale currently applied to the active slide's photo. */
function zoomScale(): number {
  const img = query(".msg-lightbox-slide[data-active] img") as HTMLImageElement;
  const match = /scale\(([\d.]+)\)/.exec(img.style.transform);
  return match ? Number(match[1]) : 1;
}

function topbar(): HTMLElement {
  return query(".msg-lightbox-topbar");
}

function counterText(): string {
  return query(".msg-lightbox-counter").textContent ?? "";
}

describe("Lightbox", () => {
  const items = [makeItem("a.jpg"), makeItem("b.jpg"), makeItem("c.jpg")];

  it("renders a fullscreen dialog with a back arrow, the counter and the actions", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const dialog = document.body.querySelector(".msg-lightbox");
    expect(dialog).toBeInTheDocument();
    expect(document.body.querySelector(".msg-lightbox-counter")).toHaveTextContent("/ 3");
    // The close button is a back arrow in the top-left corner, with the counter
    // right next to it.
    const left = query(".msg-lightbox-topbar-left");
    expect(left.querySelector('[aria-label="Закрыть"]')).toBeInTheDocument();
    expect(left.querySelector(".msg-lightbox-counter")).toBeInTheDocument();
    expect(document.body.querySelector('[aria-label="Скачать"]')).toBeInTheDocument();
    expect(document.body.querySelectorAll(".msg-lightbox-slide")).toHaveLength(3);
    expect(document.body.querySelectorAll(".msg-lightbox-thumbnail")).toHaveLength(3);
  });

  it("renders leadingActions just before the download action", () => {
    render(
      <Lightbox
        items={items}
        initialIndex={0}
        onClose={vi.fn()}
        leadingActions={<button type="button">Report</button>}
      />,
    );
    const report = query(".msg-lightbox-actions button");
    const download = document.body.querySelector('[aria-label="Скачать"]');
    expect(report).toHaveTextContent("Report");
    expect(report.nextElementSibling).toBe(download);
  });

  it("has no zoom control in the top bar (the magnifier is gone)", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    expect(document.body.querySelector('[aria-label="Сбросить масштаб"]')).not.toBeInTheDocument();
  });

  it("selects a photo from the thumbnail strip", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const thumbnails = document.body.querySelectorAll(".msg-lightbox-thumbnail");
    fireEvent.click(thumbnails[2]);
    expect(thumbnails[2]).toHaveAttribute("aria-current", "true");
  });

  it("closes via the close button", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    fireEvent.click(document.body.querySelector('[aria-label="Закрыть"]')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes via Escape", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("toggles the chrome with a tap on the stage instead of closing", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    expect(topbar().className).not.toContain("is-hidden");

    fireEvent.click(document.body.querySelector(".msg-lightbox")!);
    expect(topbar().className).toContain("is-hidden");

    fireEvent.click(document.body.querySelector(".msg-lightbox")!);
    expect(topbar().className).not.toContain("is-hidden");

    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not close when clicking a slide", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox-slide")!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not close when tapping the top bar, the filmstrip or an edge zone", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    fireEvent.click(document.body.querySelector(".msg-lightbox-topbar")!);
    fireEvent.click(document.body.querySelector(".msg-lightbox-thumbnails")!);
    fireEvent.click(document.body.querySelector(".msg-lightbox-edge.next")!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("pages with the full-height edge zones instead of chevron buttons", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    // No chevrons at all…
    expect(document.body.querySelector(".msg-lightbox-arrow")).toBeNull();
    // …but the whole left/right edge of the screen navigates.
    expect(counterText()).toBe("1 / 3");
    fireEvent.click(document.body.querySelector(".msg-lightbox-edge.next")!);
    expect(counterText()).toBe("2 / 3");
    fireEvent.click(document.body.querySelector(".msg-lightbox-edge.next")!);
    expect(counterText()).toBe("3 / 3");
    // The last photo has nowhere further to go.
    expect((document.body.querySelector(".msg-lightbox-edge.next") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(document.body.querySelector(".msg-lightbox-edge.prev")!);
    expect(counterText()).toBe("2 / 3");
  });

  it("locks body scroll while open and restores it on unmount", () => {
    const { unmount } = render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("");
  });

  it("navigates slides with the arrow keys", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    expect(counterText()).toBe("1 / 3");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(counterText()).toBe("2 / 3");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(counterText()).toBe("3 / 3");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(counterText()).toBe("3 / 3");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(counterText()).toBe("2 / 3");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(counterText()).toBe("1 / 3");
  });

  it("zooms in and out with the keyboard and resets with 0", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    fireEvent.keyDown(window, { key: "+" });
    expect(zoomScale()).toBeCloseTo(1.4, 5);
    fireEvent.keyDown(window, { key: "0" });
    expect(zoomScale()).toBe(1);
    fireEvent.keyDown(window, { key: "=" });
    expect(zoomScale()).toBeCloseTo(1.4, 5);
    fireEvent.keyDown(window, { key: "-" });
    expect(zoomScale()).toBe(1);
  });

  it("ignores arrow navigation while zoomed", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    fireEvent.keyDown(window, { key: "+" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(counterText()).toBe("1 / 3");
  });

  it("zooms in on double click and resets on a second double click", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const img = query(".msg-lightbox-slide img");
    fireEvent.doubleClick(img, { clientX: 50, clientY: 50 });
    expect((img as HTMLImageElement).style.transform).toContain("scale(2.5)");
    fireEvent.doubleClick(img, { clientX: 50, clientY: 50 });
    expect((img as HTMLImageElement).style.transform).toContain("scale(1)");
  });

  it("zooms with the mouse wheel", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const img = query(".msg-lightbox-slide img");
    fireEvent.wheel(img, { deltaY: -100 });
    expect(zoomScale()).toBeGreaterThan(1);
    fireEvent.wheel(img, { deltaY: 100 });
    expect(zoomScale()).toBe(1);
  });

  it("pans a zoomed image with pointer drag", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const img = query(".msg-lightbox-slide img") as HTMLImageElement;
    // Zoom in first so the pan handlers attach (they only run while zoomed).
    fireEvent.doubleClick(img, { clientX: 50, clientY: 50 });
    img.setPointerCapture = vi.fn();
    img.releasePointerCapture = vi.fn();
    fireEvent.pointerDown(img, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(img, { clientX: 120, clientY: 130, pointerId: 1 });
    fireEvent.pointerUp(img, { clientX: 120, clientY: 130, pointerId: 1 });
    // Pan moved by (20, 30) on top of the double-click anchor (50, 50).
    expect(img.style.transform).toContain("translate3d(70px, 80px, 0) scale(2.5)");
  });

  it("links the download action to the resolved original URL", async () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const link = document.body.querySelector('[aria-label="Скачать"]') as HTMLAnchorElement;
    await waitFor(() => expect(link.getAttribute("href")).toBe("a.jpg"));
    expect(link.getAttribute("download")).toBe("a.jpg");
  });

  it("does not show the edit button without onEditImage", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    expect(document.body.querySelector('[aria-label="Редактировать"]')).not.toBeInTheDocument();
  });

  it("hides the editor for the uploads bucket even with onEditImage", () => {
    const onEditImage = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} onEditImage={onEditImage} bucket="uploads" />);
    expect(document.body.querySelector('[aria-label="Редактировать"]')).not.toBeInTheDocument();
  });

  it("shows a delete action only when onDeleteItem is provided and reports the selected index", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    expect(document.body.querySelector('[aria-label="Удалить"]')).not.toBeInTheDocument();
  });

  it("reports the currently selected index when the delete action is used", () => {
    const onDeleteItem = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} onDeleteItem={onDeleteItem} deleteLabel="Удалить аватар" />);
    const deleteButton = document.body.querySelector('[aria-label="Удалить аватар"]');
    expect(deleteButton).toBeInTheDocument();
    fireEvent.click(document.body.querySelector(".msg-lightbox-thumbnail:nth-child(2)")!);
    fireEvent.click(deleteButton!);
    expect(onDeleteItem).toHaveBeenCalledWith(1);
  });

  it("ignores keys already handled by a higher layer", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    // A stacked dialog (e.g. delete confirmation) marks Escape handled first.
    event.preventDefault();
    window.dispatchEvent(event);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders video slides as a video element", () => {
    render(<Lightbox items={[makeItem("movie.mp4", "video")]} initialIndex={0} onClose={vi.fn()} />);
    expect(document.body.querySelector(".msg-lightbox-slide video")).toBeInTheDocument();
  });
});

// ─── Toggleable chrome (tap to hide, tap to show) ──────────────────────────

describe("Lightbox chrome toggling", () => {
  const items = [makeItem("a.jpg"), makeItem("b.jpg"), makeItem("c.jpg")];

  function topbarClass(): string {
    return (document.body.querySelector(".msg-lightbox-topbar") as HTMLElement).className;
  }

  it("never hides the chrome on a timer", () => {
    vi.useFakeTimers();
    try {
      render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
      act(() => { vi.advanceTimersByTime(60000); });
      expect(topbarClass()).not.toContain("is-hidden");
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides and restores the chrome on taps, and only on taps", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const stage = document.body.querySelector(".msg-lightbox")!;

    fireEvent.click(stage);
    expect(topbarClass()).toContain("is-hidden");
    expect(document.body.querySelector(".msg-lightbox-thumbnails")!.className).toContain("is-hidden");

    // Hovering/moving the pointer must not bring it back — that was the old
    // timer-driven behaviour.
    fireEvent.pointerMove(stage);
    expect(topbarClass()).toContain("is-hidden");

    fireEvent.click(stage);
    expect(topbarClass()).not.toContain("is-hidden");
  });

  it("ignores the second click of a double-click (it belongs to the zoom)", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const stage = document.body.querySelector(".msg-lightbox")!;
    fireEvent.click(stage, { detail: 2 });
    expect(topbarClass()).not.toContain("is-hidden");
  });

  it("keeps the chrome permanently visible when autoHideControls is disabled", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} autoHideControls={false} />);
    fireEvent.click(document.body.querySelector(".msg-lightbox")!);
    expect(topbarClass()).not.toContain("is-hidden");
    expect(document.body.querySelector(".msg-lightbox")!.className).not.toContain("is-autohide");
  });

  it("hides the chrome when the photo editor opens", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} onEditImage={vi.fn()} />);
    fireEvent.click(document.body.querySelector('[aria-label="Редактировать"]')!);
    expect(topbarClass()).toContain("is-hidden");
  });
});

// ─── Editor ─────────────────────────────────────────────────────────────────
// The photo editor has its own suite (PhotoEditor.test.tsx); here we only check
// that the Lightbox wires it up, keeps it closed on cancel and reports the
// baked data URL back.

describe("Lightbox editor", () => {
  const items = [makeItem("a.jpg"), makeItem("b.jpg"), makeItem("c.jpg")];

  beforeEach(() => {
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      strokeRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      arcTo: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 10 }),
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      lineCap: "round",
      lineJoin: "round",
      strokeStyle: "#000",
      fillStyle: "#000",
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,FAKE");
    // jsdom's toBlob exists but never calls back; drop it so the export takes
    // the toDataURL path the spy above covers.
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", { configurable: true, value: undefined });
    Object.defineProperty(HTMLImageElement.prototype, "decode", {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(HTMLImageElement.prototype, "complete", { configurable: true, get: () => true });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 800 });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, get: () => 600 });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of ["decode", "complete", "naturalWidth", "naturalHeight"]) {
      delete (HTMLImageElement.prototype as unknown as Record<string, unknown>)[key];
    }
    for (const key of ["clientWidth", "clientHeight"]) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
    }
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).toBlob;
  });

  function openEditor(onEditImage: (i: number, dataUrl: string) => void) {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} onEditImage={onEditImage} />);
    fireEvent.click(document.body.querySelector('[aria-label="Редактировать"]')!);
  }

  it("opens the photo hub when onEditImage is provided", () => {
    openEditor(vi.fn());
    expect(document.body.querySelector(".pe-hub")).toBeInTheDocument();
    expect(document.body.querySelector('[aria-label="Кадрировать и повернуть"]')).toBeInTheDocument();
    expect(document.body.querySelector('[aria-label="Рисунок и текст"]')).toBeInTheDocument();
    expect(document.body.querySelectorAll(".msg-lightbox-thumbnail")).toHaveLength(0);
  });

  it("opens straight into the editor with startInEditMode", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} onEditImage={vi.fn()} startInEditMode />);
    expect(document.body.querySelector(".pe-hub")).toBeInTheDocument();
    expect(document.body.querySelector('[aria-label="Редактировать"]')).not.toBeInTheDocument();
  });

  it("ignores startInEditMode when onEditImage is missing", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} startInEditMode />);
    expect(document.body.querySelector(".pe-hub")).not.toBeInTheDocument();
  });

  it("cancels the editor back to the viewer and restores the chrome", () => {
    openEditor(vi.fn());
    // The editor owns the screen: the viewer chrome steps aside.
    expect(document.body.querySelector(".msg-lightbox-topbar")!.className).toContain("is-hidden");

    fireEvent.click(document.body.querySelector('[aria-label="Назад"]')!);
    expect(document.body.querySelector(".pe-hub")).not.toBeInTheDocument();
    expect(document.body.querySelectorAll(".msg-lightbox-thumbnail")).toHaveLength(3);
    expect(document.body.querySelector('[aria-label="Редактировать"]')).toBeInTheDocument();
    expect(document.body.querySelector(".msg-lightbox-topbar")!.className).not.toContain("is-hidden");
  });

  it("applies an edit and reports the baked data URL", async () => {
    const onEditImage = vi.fn();
    openEditor(onEditImage);

    fireEvent.click(document.body.querySelector('[aria-label="Кадрировать и повернуть"]')!);
    fireEvent.click(document.body.querySelector('[aria-label="Повернуть на 90 градусов"]')!);

    const apply = document.body.querySelector(".pc-apply") as HTMLButtonElement;
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);

    // Back on the hub with the edited photo; leaving reports it once.
    await waitFor(() => expect(document.body.querySelector(".pe-hub")).toBeInTheDocument());
    fireEvent.click(document.body.querySelector('[aria-label="Назад"]')!);
    await waitFor(() => expect(onEditImage).toHaveBeenCalledTimes(1));
    expect(onEditImage).toHaveBeenCalledWith(0, "data:image/png;base64,FAKE");
  });
});
