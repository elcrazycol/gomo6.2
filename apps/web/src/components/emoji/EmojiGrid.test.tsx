import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmojiData } from "@/contexts/EmojiDataContext";

import { EmojiGrid } from "./EmojiGrid";

const EMOJIS: EmojiData[] = [
  {
    id: "e1",
    pack_id: "p1",
    name: "Кот",
    image_url: "u/p/cat.webp",
    is_animated: false,
    unicode_triggers: [":cat:", "🐱"],
  },
  {
    id: "e2",
    pack_id: "p1",
    name: "Пёс",
    image_url: "u/p/dog.webp",
    is_animated: false,
    unicode_triggers: [],
  },
];

function renderGrid(props: Partial<Parameters<typeof EmojiGrid>[0]> = {}) {
  return render(<EmojiGrid emojis={EMOJIS} {...props} />);
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("EmojiGrid", () => {
  it("shows the default and custom empty states", () => {
    const { rerender } = render(<EmojiGrid emojis={[]} />);
    expect(screen.getByText("Нет эмодзи. Добавьте первый!")).toBeInTheDocument();

    rerender(<EmojiGrid emojis={[]} empty={<span>Пусто тут</span>} />);
    expect(screen.getByText("Пусто тут")).toBeInTheDocument();
  });

  it("renders tiles with trigger/name titles and storage-backed images", () => {
    renderGrid();
    const cat = screen.getByRole("button", { name: "Кот" });
    expect(cat.getAttribute("title")).toBe(":cat: 🐱");
    expect(screen.getByRole("button", { name: "Пёс" }).getAttribute("title")).toBe("Пёс");
    expect(cat.querySelector("img")?.getAttribute("src")).toContain(
      "/storage/v1/object/emojis/u/p/cat.webp",
    );
  });

  it("selects in selectable mode and edits otherwise", () => {
    const onSelect = vi.fn();
    const onEdit = vi.fn();
    const { rerender } = renderGrid({ selectable: true, onSelect, onEdit });

    fireEvent.click(screen.getByRole("button", { name: "Кот" }));
    expect(onSelect).toHaveBeenCalledWith(EMOJIS[0]);
    expect(onEdit).not.toHaveBeenCalled();

    rerender(<EmojiGrid emojis={EMOJIS} onEdit={onEdit} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "Пёс" }));
    expect(onEdit).toHaveBeenCalledWith(EMOJIS[1]);
  });

  it("removes a tile without triggering the tile action", () => {
    const onEdit = vi.fn();
    const onRemove = vi.fn();
    renderGrid({ onEdit, onRemove });

    fireEvent.click(screen.getByRole("button", { name: "Удалить Кот" }));
    expect(onRemove).toHaveBeenCalledWith("e1");
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("opens a centred preview after a long press, suppresses the click and closes on release", () => {
    vi.useFakeTimers();
    const onEdit = vi.fn();
    renderGrid({ onEdit });
    const tile = screen.getByRole("button", { name: "Кот" });

    fireEvent.pointerDown(tile, { pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10 });
    act(() => {
      vi.advanceTimersByTime(419);
    });
    expect(screen.queryByTestId("emoji-preview-overlay")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const overlay = screen.getByTestId("emoji-preview-overlay");
    expect(overlay.querySelector("img")?.getAttribute("src")).toContain(
      "/storage/v1/object/emojis/u/p/cat.webp",
    );

    // The click synthesized after a long press must not open the editor.
    fireEvent.click(tile);
    expect(onEdit).not.toHaveBeenCalled();

    fireEvent.pointerUp(window, { pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10 });
    expect(screen.queryByTestId("emoji-preview-overlay")).toBeNull();

    // The next ordinary tap works again.
    fireEvent.click(tile);
    expect(onEdit).toHaveBeenCalledWith(EMOJIS[0]);
  });

  it("cancels the preview when the finger moves more than 8px", () => {
    vi.useFakeTimers();
    renderGrid();
    const tile = screen.getByRole("button", { name: "Кот" });

    fireEvent.pointerDown(tile, { pointerId: 2, pointerType: "touch", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 2, pointerType: "touch", clientX: 10, clientY: 30 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByTestId("emoji-preview-overlay")).toBeNull();
  });

  it("closes the preview on scroll and ignores other pointers", () => {
    vi.useFakeTimers();
    renderGrid();
    const tile = screen.getByRole("button", { name: "Кот" });

    fireEvent.pointerDown(tile, { pointerId: 3, pointerType: "touch", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 99, pointerType: "touch", clientX: 200, clientY: 200 });
    act(() => {
      vi.advanceTimersByTime(420);
    });
    expect(screen.getByTestId("emoji-preview-overlay")).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(screen.queryByTestId("emoji-preview-overlay")).toBeNull();
  });

  it("ignores right-click presses and cancels via pointercancel", () => {
    vi.useFakeTimers();
    renderGrid();
    const tile = screen.getByRole("button", { name: "Кот" });

    fireEvent.pointerDown(tile, {
      pointerId: 4,
      pointerType: "mouse",
      button: 2,
      clientX: 10,
      clientY: 10,
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByTestId("emoji-preview-overlay")).toBeNull();

    fireEvent.pointerDown(tile, { pointerId: 5, pointerType: "touch", clientX: 10, clientY: 10 });
    fireEvent.pointerCancel(window, { pointerId: 5, pointerType: "touch", clientX: 10, clientY: 10 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByTestId("emoji-preview-overlay")).toBeNull();
  });

  it("renders sticker packs with the large keyboard grid and tile padding", () => {
    const { container } = render(<EmojiGrid emojis={EMOJIS} variant="sticker" />);
    expect(container.querySelector(".grid-cols-4")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Кот" }).className).toContain("p-1.5");
  });

  it("applies the columns class and falls back to the generic title", () => {
    const { container } = render(
      <EmojiGrid
        emojis={[{ ...EMOJIS[0], name: "", unicode_triggers: [] }]}
        columnsClassName="grid-cols-3"
      />,
    );
    expect(container.querySelector(".grid-cols-3")).not.toBeNull();
    expect(screen.getByRole("button").getAttribute("title")).toBe("Кастомный эмодзи");
  });

  it("switches the centred preview when the finger slides to another tile", () => {
    vi.useFakeTimers();
    const originalElementFromPoint = document.elementFromPoint;
    try {
      renderGrid();
      const first = screen.getByRole("button", { name: "Кот" });
      const second = screen.getByRole("button", { name: "Пёс" });
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: () => second,
      });
      fireEvent.pointerDown(first, { pointerId: 11, pointerType: "touch", clientX: 10, clientY: 10 });
      act(() => {
        vi.advanceTimersByTime(420);
      });
      expect(screen.getByTestId("emoji-preview-overlay").querySelector("img")?.getAttribute("src")).toContain(
        "/storage/v1/object/emojis/u/p/cat.webp",
      );
      fireEvent.pointerMove(window, { pointerId: 11, pointerType: "touch", clientX: 120, clientY: 10 });
      expect(screen.getByTestId("emoji-preview-overlay").querySelector("img")?.getAttribute("src")).toContain(
        "/storage/v1/object/emojis/u/p/dog.webp",
      );
      fireEvent.pointerUp(window, { pointerId: 11, pointerType: "touch", clientX: 120, clientY: 10 });
      expect(screen.queryByTestId("emoji-preview-overlay")).toBeNull();
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: originalElementFromPoint,
      });
      vi.useRealTimers();
    }
  });
});
