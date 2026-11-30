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

function resetButton(): HTMLButtonElement {
  return query('[aria-label="Сбросить масштаб"]') as HTMLButtonElement;
}

function counterText(): string {
  return query(".msg-lightbox-counter").textContent ?? "";
}

describe("Lightbox", () => {
  const items = [makeItem("a.jpg"), makeItem("b.jpg"), makeItem("c.jpg")];

  it("renders a fullscreen dialog with counter and controls", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const dialog = document.body.querySelector(".msg-lightbox");
    expect(dialog).toBeInTheDocument();
    expect(document.body.querySelector(".msg-lightbox-counter")).toHaveTextContent("/ 3");
    expect(document.body.querySelector('[aria-label="Закрыть"]')).toBeInTheDocument();
    expect(document.body.querySelector('[aria-label="Скачать"]')).toBeInTheDocument();
    expect(document.body.querySelector('[aria-label="Сбросить масштаб"]')).toBeInTheDocument();
    expect(document.body.querySelectorAll(".msg-lightbox-slide")).toHaveLength(3);
    expect(document.body.querySelectorAll(".msg-lightbox-thumbnail")).toHaveLength(3);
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

  it("closes when clicking the stage outside slides and controls", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox")!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not close when clicking a slide", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox-slide")!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not close when clicking the topbar, arrows or thumbnails", () => {
    const onClose = vi.fn();
    render(<Lightbox items={items} initialIndex={0} onClose={onClose} />);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox-topbar")!);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox-arrow.prev")!);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox-arrow.next")!);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox-thumbnails")!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the zoom reset disabled at scale 1", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    expect(resetButton().disabled).toBe(true);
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
    expect(resetButton().disabled).toBe(false);
    fireEvent.keyDown(window, { key: "0" });
    expect(resetButton().disabled).toBe(true);
    fireEvent.keyDown(window, { key: "=" });
    expect(resetButton().disabled).toBe(false);
    fireEvent.keyDown(window, { key: "-" });
    expect(resetButton().disabled).toBe(true);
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
    expect(resetButton().disabled).toBe(false);
    expect((img as HTMLImageElement).style.transform).toContain("scale(2.5)");
    fireEvent.doubleClick(img, { clientX: 50, clientY: 50 });
    expect(resetButton().disabled).toBe(true);
    expect((img as HTMLImageElement).style.transform).toContain("scale(1)");
  });

  it("zooms with the mouse wheel", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    const img = query(".msg-lightbox-slide img");
    fireEvent.wheel(img, { deltaY: -100 });
    expect(resetButton().disabled).toBe(false);
    fireEvent.wheel(img, { deltaY: 100 });
    expect(resetButton().disabled).toBe(true);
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

// ─── Telegram-style idle chrome ─────────────────────────────────────────────

describe("Lightbox idle chrome", () => {
  const items = [makeItem("a.jpg"), makeItem("b.jpg"), makeItem("c.jpg")];

  function topbarClass(): string {
    return (document.body.querySelector(".msg-lightbox-topbar") as HTMLElement).className;
  }

  it("fades the chrome after the idle delay and restores it on interaction", () => {
    vi.useFakeTimers();
    try {
      render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} autoHideControls controlsHideDelay={2000} />);
      expect(topbarClass()).not.toContain("is-hidden");

      act(() => { vi.advanceTimersByTime(2000); });
      expect(topbarClass()).toContain("is-hidden");

      fireEvent.pointerMove(document.body.querySelector(".msg-lightbox")!);
      expect(topbarClass()).not.toContain("is-hidden");

      act(() => { vi.advanceTimersByTime(2000); });
      expect(topbarClass()).toContain("is-hidden");
    } finally {
      vi.useRealTimers();
    }
  });

  it("enables the idle chrome by default", () => {
    render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} />);
    expect(document.body.querySelector(".msg-lightbox")!.className).toContain("is-autohide");
  });

  it("keeps the chrome permanently visible when autoHideControls is disabled", () => {
    vi.useFakeTimers();
    try {
      render(<Lightbox items={items} initialIndex={0} onClose={vi.fn()} autoHideControls={false} />);
      act(() => { vi.advanceTimersByTime(10000); });
      expect(topbarClass()).not.toContain("is-hidden");
      expect(document.body.querySelector(".msg-lightbox")!.className).not.toContain("is-autohide");
    } finally {
      vi.useRealTimers();
    }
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

  it("cancels the editor back to the viewer", () => {
    openEditor(vi.fn());
    fireEvent.click(document.body.querySelector('[aria-label="Назад"]')!);
    expect(document.body.querySelector(".pe-hub")).not.toBeInTheDocument();
    expect(document.body.querySelectorAll(".msg-lightbox-thumbnail")).toHaveLength(3);
    expect(document.body.querySelector('[aria-label="Редактировать"]')).toBeInTheDocument();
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
