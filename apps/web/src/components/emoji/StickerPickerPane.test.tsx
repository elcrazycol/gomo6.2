import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import StickerPickerPane from "./StickerPickerPane";

const pack = {
  id: "pack-1",
  name: "Котики",
  slug: "cats",
  description: null,
  icon_url: null,
  author_id: "u1",
  emoji_count: 2,
  subscriber_count: 0,
  is_public: true,
  created_at: "",
  updated_at: "",
  emojis: [
    { id: "s1", pack_id: "pack-1", name: "Кот", image_url: "u1/pack-1/a.webp", is_animated: false, unicode_triggers: [] },
    { id: "s2", pack_id: "pack-1", name: "Кошка", image_url: "u1/pack-1/b.webp", is_animated: false, unicode_triggers: [] },
  ],
};

vi.mock("@/contexts/StickerDataContext", () => ({
  useStickerData: () => ({
    subscribedPacks: [pack],
    ownedPacks: [],
    subscribedPackIds: new Set(["pack-1"]),
    isLoading: false,
    subscribeToPack: vi.fn(),
    unsubscribeFromPack: vi.fn(),
    refreshData: vi.fn(),
  }),
}));

describe("StickerPickerPane", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("shows pack stickers and emits the picked sticker", async () => {
    const onSelect = vi.fn();
    render(
      <MemoryRouter>
        <StickerPickerPane onSelect={onSelect} />
      </MemoryRouter>,
    );

    const packTab = screen.getByRole("tab", { name: "Котики" });
    fireEvent.click(packTab);

    const sticker = await screen.findByRole("button", { name: "Кошка" });
    fireEvent.click(sticker);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toMatchObject({
      stickerId: "s2",
      packId: "pack-1",
      name: "Кошка",
      imageUrl: "u1/pack-1/b.webp",
    });
  });

  it("adds a plus on the right of the tabs that opens the stickers page", () => {
    const onNavigate = vi.fn();
    render(
      <MemoryRouter>
        <StickerPickerPane onSelect={vi.fn()} onNavigate={onNavigate} />
      </MemoryRouter>,
    );

    const tabs = screen.getByRole("tablist", { name: "Стикеры" });
    const plus = screen.getByRole("link", { name: "Стикер-паки" });
    expect(plus).toHaveAttribute("href", "/stickers");
    expect(tabs.nextElementSibling).toBe(plus);
    expect(plus.querySelector("svg")).toBeInTheDocument();
    fireEvent.click(plus);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("opens a centred preview on long press and closes it on release", async () => {
    vi.useFakeTimers();
    try {
      const onSelect = vi.fn();
      render(
        <MemoryRouter>
          <StickerPickerPane onSelect={onSelect} />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole("tab", { name: "Котики" }));
      const tile = screen.getByRole("button", { name: "Кот" });

      fireEvent.pointerDown(tile, { pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10, isPrimary: true });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.getByTestId("sticker-preview-overlay")).toBeInTheDocument();

      fireEvent.pointerUp(window, { pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10 });
      expect(screen.queryByTestId("sticker-preview-overlay")).toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches the preview while the finger slides across stickers without releasing", async () => {
    vi.useFakeTimers();
    const originalElementFromPoint = document.elementFromPoint;
    try {
      render(
        <MemoryRouter>
          <StickerPickerPane onSelect={vi.fn()} />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole("tab", { name: "Котики" }));
      const first = screen.getByRole("button", { name: "Кот" });
      const second = screen.getByRole("button", { name: "Кошка" });
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: () => second,
      });

      fireEvent.pointerDown(first, { pointerId: 7, pointerType: "touch", clientX: 10, clientY: 10 });
      act(() => {
        vi.advanceTimersByTime(420);
      });
      let img = screen.getByTestId("sticker-preview-overlay").querySelector("img");
      expect(img?.getAttribute("src")).toContain("u1/pack-1/a.webp");

      // The finger moves over the second sticker without lifting: the preview
      // swaps to it and stays open instead of dismissing.
      fireEvent.pointerMove(window, { pointerId: 7, pointerType: "touch", clientX: 140, clientY: 20 });
      img = screen.getByTestId("sticker-preview-overlay").querySelector("img");
      expect(img?.getAttribute("src")).toContain("u1/pack-1/b.webp");

      fireEvent.pointerUp(window, { pointerId: 7, pointerType: "touch", clientX: 140, clientY: 20 });
      expect(screen.queryByTestId("sticker-preview-overlay")).toBeNull();
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: originalElementFromPoint,
      });
      vi.useRealTimers();
    }
  });
});
