import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhotoEditor } from "./PhotoEditor";

// ─── jsdom canvas ───────────────────────────────────────────────────────────
// jsdom has no 2D context at all, and every screen here draws into one. A stub
// keeps the components' own logic (state, gestures, layout) under test while the
// pixels themselves are not asserted.

const { mockToast } = vi.hoisted(() => ({ mockToast: vi.fn() }));
vi.mock("sonner", () => ({ toast: mockToast }));

function makeContext() {
  const noop = () => {};
  return {
    canvas: null as HTMLCanvasElement | null,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    globalCompositeOperation: "source-over",
    lineCap: "round",
    lineJoin: "round",
    lineWidth: 1,
    strokeStyle: "#000",
    fillStyle: "#000",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    miterLimit: 2,
    drawImage: noop,
    clearRect: noop,
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arcTo: noop,
    arc: noop,
    stroke: noop,
    fill: noop,
    clip: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: noop,
    strokeText: noop,
    putImageData: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    measureText: (text: string) => ({ width: text.length * 8 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
}

const originalGetContext = HTMLCanvasElement.prototype.getContext;
const originalGetRect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  mockToast.mockClear();
  // One shared context is enough: the tests read state, not pixels. `canvas`
  // must point back at the element — the ink renderer clears through it.
  HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement) {
    const ctx = makeContext();
    ctx.canvas = this;
    return ctx;
  }) as never;
  // jsdom lays nothing out, so every rect is 0×0 and pointer mapping bails out.
  Element.prototype.getBoundingClientRect = function () {
    return {
      left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300,
      x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect;
  };
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  Element.prototype.getBoundingClientRect = originalGetRect;
});

// ─── Image loading ──────────────────────────────────────────────────────────
// jsdom never fires `load` for a blob URL, so the two geometry helpers are
// stubbed with a fixed 800×600 photo.

vi.mock("./photoEditor/canvas", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./photoEditor/canvas")>();
  return {
    ...actual,
    loadImage: vi.fn(() =>
      Promise.resolve({ naturalWidth: 800, naturalHeight: 600 } as HTMLImageElement),
    ),
    renderOriented: vi.fn(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 600;
      return canvas;
    }),
    canvasToDataUrl: vi.fn(() => Promise.resolve("data:image/png;base64,edited")),
  };
});

const SRC = "blob:local-photo";

describe("PhotoEditor hub", () => {
  it("opens on the photo with the caption and the three tools", () => {
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} caption="" onCaptionChange={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Редактор фото" })).toBeInTheDocument();
    expect(document.querySelector(".pe-hub-title")?.textContent).toBe("Фото");
    expect(screen.getByPlaceholderText("Добавить подпись...")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Кадрировать и повернуть" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Рисунок и текст" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Цветокоррекция" })).toBeInTheDocument();
  });

  it("does not offer «Отправить» when the caller cannot send", () => {
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Отправить" })).toBeNull();
    expect(screen.queryByPlaceholderText("Добавить подпись...")).toBeNull();
  });

  it("leaves without edits through back", () => {
    const onCancel = vi.fn();
    const onApply = vi.fn();
    render(<PhotoEditor src={SRC} onApply={onApply} onCancel={onCancel} />);

    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("shows the batch position in the header", () => {
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} title="Фото 2 из 3" />);
    expect(screen.getByText("Фото 2 из 3")).toBeInTheDocument();
  });

  it("sends the untouched photo as null", () => {
    const onSend = vi.fn();
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} onSend={onSend} />);
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(onSend).toHaveBeenCalledWith(null);
  });

  it("keeps the colour-correction slot as a stub", () => {
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Цветокоррекция" }));
    expect(mockToast).toHaveBeenCalled();
  });
});

describe("crop screen", () => {
  const openCrop = () => {
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Кадрировать и повернуть" }));
  };

  it("opens from the hub with the angle ruler", () => {
    openCrop();
    expect(screen.getByText("Кадрирование")).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Наклон" })).toBeInTheDocument();
    expect(screen.getByText("0,0°")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отзеркалить" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повернуть на 90 градусов" })).toBeInTheDocument();
  });

  it("keeps «Обрезать» disabled until something changes", () => {
    openCrop();
    const apply = screen.getByRole("button", { name: "Обрезать" });
    expect(apply).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Отзеркалить" }));
    expect(screen.getByRole("button", { name: "Обрезать" })).toBeEnabled();
  });

  it("changes the angle from the keyboard", () => {
    openCrop();
    const ruler = screen.getByRole("slider", { name: "Наклон" });
    fireEvent.keyDown(ruler, { key: "ArrowRight" });
    fireEvent.keyDown(ruler, { key: "ArrowRight" });
    expect(screen.getByText("1,0°")).toBeInTheDocument();
  });

  it("bakes the crop and returns to the hub", async () => {
    const onApply = vi.fn();
    render(<PhotoEditor src={SRC} onApply={onApply} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Кадрировать и повернуть" }));
    fireEvent.click(screen.getByRole("button", { name: "Повернуть на 90 градусов" }));
    const apply = screen.getByRole("button", { name: "Обрезать" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);

    await waitFor(() => expect(document.querySelector(".pe-hub")).not.toBeNull());
    expect(screen.getByText("изм.")).toBeInTheDocument();
    // The baked result is only handed over when the reader leaves.
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(onApply).toHaveBeenCalledWith("data:image/png;base64,edited");
  });

  it("goes back to the hub without applying", () => {
    openCrop();
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(document.querySelector(".pe-hub")).not.toBeNull();
    expect(screen.queryByText("изм.")).toBeNull();
  });
});

describe("paint screen", () => {
  const openPaint = () => {
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Рисунок и текст" }));
    return document.querySelector(".pp-ink") as HTMLCanvasElement;
  };

  const stroke = (ink: HTMLCanvasElement) => {
    fireEvent.pointerDown(ink, { clientX: 20, clientY: 20, pointerId: 1, button: 0, pointerType: "mouse" });
    fireEvent.pointerMove(ink, { clientX: 80, clientY: 60, pointerId: 1, pointerType: "mouse" });
    fireEvent.pointerUp(ink, { clientX: 80, clientY: 60, pointerId: 1, pointerType: "mouse" });
  };

  it("offers the four brushes and the two modes", () => {
    openPaint();
    expect(screen.getByRole("button", { name: "Маркер" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Стрелка" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Размытие" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ластик" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Рисунок" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Текст" })).toBeInTheDocument();
  });

  it("reveals undo and «Очистить все» only after the first change", () => {
    const ink = openPaint();
    expect(screen.queryByText("Очистить все")).toBeNull();
    expect(screen.getByRole("button", { name: "Назад" })).toBeInTheDocument();

    stroke(ink);

    expect(screen.getByText("Очистить все")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отменить" })).toBeInTheDocument();

    fireEvent.click(screen.getByText("Очистить все"));
    expect(screen.queryByText("Очистить все")).toBeNull();
  });

  it("undoes the last stroke and hides the change controls", () => {
    const ink = openPaint();
    stroke(ink);
    const undo = screen.getByRole("button", { name: "Отменить" });
    expect(undo).toBeEnabled();
    fireEvent.click(undo);
    // Nothing is left to undo, so the header returns to its "back" state.
    expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
    expect(screen.getByRole("button", { name: "Назад" })).toBeInTheDocument();
  });

  it("opens the text editor from the «Текст» tab and keeps the plate", async () => {
    openPaint();
    fireEvent.click(screen.getByRole("tab", { name: "Текст" }));

    const field = screen.getByPlaceholderText("Введите текст");
    fireEvent.change(field, { target: { value: "Привет" } });
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));

    await waitFor(() => expect(screen.queryByPlaceholderText("Введите текст")).toBeNull());
    expect(document.querySelectorAll(".pp-text-hit")).toHaveLength(1);
    expect(screen.getByText("Очистить все")).toBeInTheDocument();
  });

  it("drops the plate when «Очистить» is confirmed empty", async () => {
    openPaint();
    fireEvent.click(screen.getByRole("tab", { name: "Текст" }));
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    await waitFor(() => expect(screen.queryByPlaceholderText("Введите текст")).toBeNull());
    expect(document.querySelectorAll(".pp-text-hit")).toHaveLength(0);
  });

  it("bakes the drawing on ✓ and returns to the hub", async () => {
    const onApply = vi.fn();
    render(<PhotoEditor src={SRC} onApply={onApply} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Рисунок и текст" }));
    const ink = document.querySelector(".pp-ink") as HTMLCanvasElement;
    stroke(ink);

    const done = screen.getByRole("button", { name: "Применить рисунок" });
    await waitFor(() => expect(done).toBeEnabled());
    fireEvent.click(done);
    await waitFor(() => expect(screen.getByText("изм.")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(onApply).toHaveBeenCalledWith("data:image/png;base64,edited");
  });
});

describe("text plate editor", () => {
  const openText = () => {
    render(<PhotoEditor src={SRC} onApply={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Рисунок и текст" }));
    fireEvent.click(screen.getByRole("tab", { name: "Текст" }));
    return screen.getByPlaceholderText("Введите текст") as HTMLTextAreaElement;
  };

  it("focuses the field and offers the settings capsule", () => {
    const field = openText();
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole("button", { name: "Выравнивание" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Стиль текста" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Размер текста" })).toBeInTheDocument();
    expect(screen.getByText("Inter")).toBeInTheDocument();
  });

  it("clears the field with «Очистить»", () => {
    const field = openText();
    fireEvent.change(field, { target: { value: "Текст" } });
    fireEvent.click(screen.getByRole("button", { name: "Очистить" }));
    expect(field.value).toBe("");
  });

  it("cycles the letter style and the font", () => {
    openText();
    fireEvent.click(screen.getByRole("button", { name: "Стиль текста" }));
    expect(document.querySelector(".pt-style-glyph.is-plain")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Следующий шрифт" }));
    expect(screen.getByText("Serif")).toBeInTheDocument();
  });

  it("returns to the drawing screen on Escape", () => {
    openText();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(screen.queryByPlaceholderText("Введите текст")).toBeNull();
    expect(screen.getByRole("tab", { name: "Рисунок" })).toBeInTheDocument();
  });
});
