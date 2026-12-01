import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cropCanvas, orientedSize, renderOriented } from "./canvas";
import { drawText, layoutText } from "./textLayout";
import type { TextOverlay } from "./types";

function stubContext() {
  const noop = () => {};
  const ctx = {
    canvas: null as HTMLCanvasElement | null,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineJoin: "round",
    miterLimit: 2,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    drawImage: noop,
    clearRect: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arcTo: noop,
    fill: noop,
    stroke: noop,
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 10 }),
  };
  return ctx;
}

const originalGetContext = HTMLCanvasElement.prototype.getContext;

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement) {
    const ctx = stubContext();
    ctx.canvas = this;
    return ctx;
  }) as never;
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
});

const photo = { naturalWidth: 900, naturalHeight: 600 } as HTMLImageElement;

describe("orientedSize", () => {
  it("keeps the box for an unrotated photo", () => {
    expect(orientedSize(900, 600, 0, 0)).toEqual({ w: 900, h: 600 });
  });

  it("swaps the sides on a quarter turn", () => {
    const size = orientedSize(900, 600, 0, 1);
    expect(Math.round(size.w)).toBe(600);
    expect(Math.round(size.h)).toBe(900);
  });

  it("grows the box for a tilt", () => {
    const size = orientedSize(900, 600, 10, 0);
    expect(size.w).toBeGreaterThan(900);
    expect(size.h).toBeGreaterThan(600);
  });
});

describe("renderOriented", () => {
  it("bakes at the photo's own resolution", () => {
    const canvas = renderOriented(photo, { angle: 0, rotate90: 0, mirror: false }, 2560);
    expect(canvas.width).toBe(900);
    expect(canvas.height).toBe(600);
  });

  it("respects the preview cap", () => {
    const canvas = renderOriented(photo, { angle: 0, rotate90: 0, mirror: false }, 450);
    expect(canvas.width).toBe(450);
    expect(canvas.height).toBe(300);
  });

  it("turns a portrait photo into a landscape box", () => {
    const canvas = renderOriented(photo, { angle: 0, rotate90: 1, mirror: false }, 2560);
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(900);
  });
});

describe("cropCanvas", () => {
  const source = document.createElement("canvas");
  source.width = 800;
  source.height = 600;

  it("copies the requested rect", () => {
    const out = cropCanvas(source, { x: 100, y: 50, w: 400, h: 300 });
    expect(out.width).toBe(400);
    expect(out.height).toBe(300);
  });

  it("never runs past the source edges", () => {
    const out = cropCanvas(source, { x: 700, y: 550, w: 400, h: 300 });
    expect(out.width).toBe(100);
    expect(out.height).toBe(50);
  });

  it("always yields at least one pixel", () => {
    const out = cropCanvas(source, { x: 0, y: 0, w: 0, h: 0 });
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
  });
});

const plate = (overrides: Partial<TextOverlay> = {}): TextOverlay => ({
  id: "t1",
  text: "Тест",
  x: 0.5,
  y: 0.5,
  size: 60,
  rotation: 0,
  color: "#ffffff",
  background: "#101014",
  style: "outline",
  align: "center",
  font: "inter",
  ...overrides,
});

describe("layoutText", () => {
  it("measures a single line with its padding", () => {
    const layout = layoutText(plate(), 900);
    expect(layout.lines).toEqual(["Тест"]);
    expect(layout.width).toBeGreaterThan(4 * 10);
    expect(layout.height).toBeGreaterThan(60);
  });

  it("wraps a long line at roughly the photo width", () => {
    const layout = layoutText(plate({ text: "один два три четыре пять шесть семь восемь девять десять" }), 300);
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.width).toBeLessThanOrEqual(300 * 0.82 + 1);
  });

  it("keeps explicit line breaks", () => {
    const layout = layoutText(plate({ text: "первая\nвторая" }), 900);
    expect(layout.lines).toEqual(["первая", "вторая"]);
  });

  it("gives a plate more padding than plain letters", () => {
    const filled = layoutText(plate({ style: "plate" }), 900);
    const plain = layoutText(plate({ style: "plain" }), 900);
    expect(filled.padX).toBeGreaterThan(plain.padX);
  });
});

describe("drawText", () => {
  it("draws one line per wrapped row", () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as ReturnType<typeof stubContext>;
    drawText(ctx as unknown as CanvasRenderingContext2D, plate({ text: "раз\nдва\nтри" }), 900, 600);
    expect(ctx.fillText).toHaveBeenCalledTimes(3);
  });

  it("strokes the outline before filling", () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as ReturnType<typeof stubContext>;
    drawText(ctx as unknown as CanvasRenderingContext2D, plate({ style: "outline" }), 900, 600);
    expect(ctx.strokeText).toHaveBeenCalledTimes(1);
    expect(ctx.fillText).toHaveBeenCalledTimes(1);
  });

  it("does not stroke a filled plate", () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as ReturnType<typeof stubContext>;
    drawText(ctx as unknown as CanvasRenderingContext2D, plate({ style: "plate" }), 900, 600);
    expect(ctx.strokeText).not.toHaveBeenCalled();
  });
});
