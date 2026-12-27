import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addRecentEmoji, getRecentEmojis } from "@/lib/recentEmojis";
import { EmojiPanel } from "./EmojiPanel";

const mockPacks = [
  {
    id: "pack-1",
    name: "Коты",
    slug: "cats",
    description: null,
    icon_url: null,
    author_id: "u1",
    emoji_count: 2,
    subscriber_count: 1,
    is_public: true,
    created_at: "",
    updated_at: "",
    emojis: [
      { id: "e-1", pack_id: "pack-1", name: "fire", image_url: "fire.webp", is_animated: false, unicode_triggers: ["огонь"] },
      { id: "e-2", pack_id: "pack-1", name: "cat", image_url: "cat.webp", is_animated: false, unicode_triggers: [] },
    ],
  },
];

vi.mock("@/components/emoji/StickerPickerPane", () => ({
  default: () => <div data-testid="sticker-picker-pane" />,
}));

vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => ({
    subscribedPacks: mockPacks,
    ownedPacks: [],
    isLoading: false,
  }),
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, key: string) => `https://cdn/${key}`,
}));

const kb = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    isOpen: false,
    isTouch: false,
    keyboardInset: 0,
    keyboardHeight: 0,
    viewportHeight: 768,
  };
  return {
    state,
    listeners,
    reset() {
      state.isOpen = false;
      state.isTouch = false;
      state.keyboardInset = 0;
      state.keyboardHeight = 0;
      state.viewportHeight = window.innerHeight;
      listeners.clear();
    },
    setOpen(open: boolean, height = 0) {
      state.isOpen = open;
      state.isTouch = true;
      state.keyboardInset = height;
      state.keyboardHeight = height;
      for (const listener of [...listeners]) listener();
    },
  };
});

vi.mock("@/lib/mobileKeyboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mobileKeyboard")>();
  return {
    ...actual,
    getMobileKeyboardState: () => kb.state,
    subscribeMobileKeyboard: (listener: () => void) => {
      kb.listeners.add(listener);
      return () => kb.listeners.delete(listener);
    },
  };
});

const renderPanel = (props: Partial<React.ComponentProps<typeof EmojiPanel>> = {}) => {
  const onEmojiSelect = vi.fn();
  const onUnicodeEmojiSelect = vi.fn();
  const utils = render(
    <MemoryRouter>
      <EmojiPanel
        onEmojiSelect={onEmojiSelect}
        onUnicodeEmojiSelect={onUnicodeEmojiSelect}
        {...props}
      >
        <span>Открыть эмодзи</span>
      </EmojiPanel>
    </MemoryRouter>,
  );
  return { ...utils, onEmojiSelect, onUnicodeEmojiSelect };
};

describe("EmojiPanel", () => {
  beforeEach(() => {
    window.localStorage.clear();
    kb.reset();
  });

  it("opens an overlay dialog, blurs the focused editor and restores focus on close", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <textarea data-testid="editor" />
        <EmojiPanel onEmojiSelect={vi.fn()}>
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    const editor = screen.getByTestId("editor") as HTMLTextAreaElement;
    editor.focus();
    expect(document.activeElement).toBe(editor);

    await user.click(screen.getByTestId("emoji-panel-trigger"));

    expect(screen.getByTestId("emoji-panel")).toBeInTheDocument();
    expect(editor).not.toHaveFocus();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();
    expect(editor).toHaveFocus();
  });

  it("restores the editor even if the browser blurred it before the click landed", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <textarea data-testid="editor" />
        <EmojiPanel onEmojiSelect={vi.fn()}>
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    const editor = screen.getByTestId("editor") as HTMLTextAreaElement;
    const trigger = screen.getByTestId("emoji-panel-trigger");
    editor.focus();

    // Touch tap can blur the editable before React's click handler runs.
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "touch" });
    editor.blur();
    await user.click(trigger);
    expect(screen.getByTestId("emoji-panel")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(editor).toHaveFocus();
  });

  it("lets a parent restore focus through its imperative handle", async () => {
    const user = userEvent.setup();
    const onRestoreFocus = vi.fn(() => true);
    render(
      <MemoryRouter>
        <textarea data-testid="editor" />
        <EmojiPanel onEmojiSelect={vi.fn()} onRestoreFocus={onRestoreFocus}>
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    const editor = screen.getByTestId("editor");
    editor.focus();

    await user.click(screen.getByTestId("emoji-panel-trigger"));
    fireEvent.keyDown(window, { key: "Escape" });

    expect(onRestoreFocus).toHaveBeenCalledWith(editor);
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();
  });

  it("waits until the soft keyboard is fully hidden before showing the panel", async () => {
    kb.setOpen(true, 320);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <textarea data-testid="editor" />
        <EmojiPanel onEmojiSelect={vi.fn()}>
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    const editor = screen.getByTestId("editor") as HTMLTextAreaElement;
    editor.focus();

    await user.click(screen.getByTestId("emoji-panel-trigger"));
    // Keyboard is still retracting: panel must not be mounted yet.
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();
    expect(editor).not.toHaveFocus();

    act(() => {
      kb.setOpen(false);
    });
    await waitFor(() => {
      expect(screen.getByTestId("emoji-panel")).toBeInTheDocument();
    });
    const overlay = screen.getByTestId("emoji-panel-overlay");
    // Keyboard slot is exactly the captured keyboard height (not full screen).
    expect(overlay).toHaveAttribute("data-keyboard-mode", "true");
    expect(parseInt(overlay.style.height, 10)).toBe(320);
    expect(screen.queryByTestId("emoji-panel-backdrop")).not.toBeInTheDocument();
  });

  it("notifies the host about the keyboard transition lifecycle", async () => {
    kb.setOpen(true, 320);
    const onKeyboardTransitionStart = vi.fn();
    const onKeyboardTransitionCancel = vi.fn();
    const onPanelClose = vi.fn();
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <textarea data-testid="editor" />
        <EmojiPanel
          onEmojiSelect={vi.fn()}
          onKeyboardTransitionStart={onKeyboardTransitionStart}
          onKeyboardTransitionCancel={onKeyboardTransitionCancel}
          onPanelClose={onPanelClose}
        >
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    const editor = screen.getByTestId("editor") as HTMLTextAreaElement;
    editor.focus();

    await user.click(screen.getByTestId("emoji-panel-trigger"));
    expect(onKeyboardTransitionStart).toHaveBeenCalledWith({
      slotHeight: 320,
      keyboardOpen: true,
    });
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();

    act(() => {
      kb.setOpen(false);
    });
    await waitFor(() => {
      expect(screen.getByTestId("emoji-panel")).toBeInTheDocument();
    });
    expect(onKeyboardTransitionCancel).not.toHaveBeenCalled();

    // Keyboard-style panel has no header close button: the toolbar emoji
    // trigger above it toggles back to the keyboard.
    await user.click(screen.getByTestId("emoji-panel-trigger"));
    expect(onPanelClose).toHaveBeenCalledWith(true);
  });

  it("opens in the keyboard slot immediately when no keyboard is up (touch), remembering the last height", async () => {
    kb.reset();
    kb.state.isTouch = true;
    window.localStorage.setItem("gomo6:emoji-panel-keyboard-height:v1", "345");
    const onKeyboardTransitionStart = vi.fn();
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <EmojiPanel
          dockSheet
          onEmojiSelect={vi.fn()}
          onKeyboardTransitionStart={onKeyboardTransitionStart}
        >
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );

    await user.click(screen.getByTestId("emoji-panel-trigger"));
    expect(onKeyboardTransitionStart).toHaveBeenCalledWith({
      slotHeight: 345,
      keyboardOpen: false,
    });
    const overlay = screen.getByTestId("emoji-panel-overlay");
    expect(overlay).toHaveAttribute("data-keyboard-mode", "true");
    expect(parseInt(overlay.style.height, 10)).toBe(345);
    expect(screen.getByRole("tab", { name: "Недавние" })).toBeInTheDocument();
  });

  it("clamps a partial keyboard height or stale short saved height to a usable minimum", async () => {
    kb.reset();
    kb.state.isTouch = true;
    window.localStorage.setItem("gomo6:emoji-panel-keyboard-height:v1", "160");
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <EmojiPanel dockSheet onEmojiSelect={vi.fn()}>
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    await user.click(screen.getByTestId("emoji-panel-trigger"));
    const overlay = screen.getByTestId("emoji-panel-overlay");
    // 34% of jsdom's 768px viewport = 261px, not the stale 160px strip.
    expect(parseInt(overlay.style.height, 10)).toBeGreaterThanOrEqual(220);
  });

  it("cancels a queued panel open if the user returns focus to the editor", async () => {
    kb.setOpen(true, 320);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <textarea data-testid="editor" />
        <EmojiPanel onEmojiSelect={vi.fn()}>
          <button type="button">😀</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    const editor = screen.getByTestId("editor") as HTMLTextAreaElement;
    editor.focus();
    await user.click(screen.getByTestId("emoji-panel-trigger"));
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();

    editor.focus();
    act(() => {
      kb.setOpen(false);
    });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();
  });

  it("stops Escape from closing the surface underneath", async () => {
    const user = userEvent.setup();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));

    fireEvent.keyDown(window, { key: "Escape" });
    window.removeEventListener("keydown", onWindowKey);

    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();
    expect(onWindowKey).not.toHaveBeenCalled();
  });

  it("closes on backdrop pointer down but not on clicks inside the sheet", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));

    await user.click(screen.getByTestId("emoji-panel"));
    expect(screen.getByTestId("emoji-panel")).toBeInTheDocument();

    await user.click(screen.getByTestId("emoji-panel-backdrop"));
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();
  });

  it("picks custom emojis (keeping the panel open) and records history", async () => {
    const user = userEvent.setup();
    const { onEmojiSelect } = renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));

    // Default tab is the pack when no recents exist? Recents tab is active,
    // so open the pack tab named after it.
    await user.click(screen.getByRole("tab", { name: "Коты" }));
    await user.click(screen.getByRole("button", { name: "fire" }));

    expect(onEmojiSelect).toHaveBeenCalledWith({
      emojiId: "e-1",
      packId: "pack-1",
      url: "https://cdn/fire.webp",
      name: "fire",
    });
    expect(screen.getByTestId("emoji-panel")).toBeInTheDocument();
    expect(getRecentEmojis()[0].emojiId).toBe("e-1");
  });

  it("long-pressing a custom emoji shows a centred preview instead of inserting it", async () => {
    const user = userEvent.setup();
    const { onEmojiSelect } = renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));
    await user.click(screen.getByRole("tab", { name: "Коты" }));
    const tile = screen.getByRole("button", { name: "fire" });

    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(tile, {
        pointerId: 1,
        pointerType: "touch",
        button: 0,
        clientX: 20,
        clientY: 30,
      });
      act(() => {
        vi.advanceTimersByTime(450);
      });

      const overlay = screen.getByTestId("emoji-preview-overlay");
      expect(overlay).toBeInTheDocument();
      const preview = overlay.querySelector("img");
      expect(preview).toHaveAttribute("src", "https://cdn/fire.webp");
      expect(overlay.querySelector(".emoji-preview-backdrop-in")).toBeInTheDocument();

      fireEvent.pointerUp(tile, { pointerId: 1, pointerType: "touch", button: 0 });
      expect(screen.queryByTestId("emoji-preview-overlay")).not.toBeInTheDocument();
      // The click that follows a long-press release must not pick the emoji.
      fireEvent.click(tile);
      expect(onEmojiSelect).not.toHaveBeenCalled();
      expect(getRecentEmojis()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the long-press preview when the finger moves (scrolling)", async () => {
    const user = userEvent.setup();
    const { onEmojiSelect } = renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));
    await user.click(screen.getByRole("tab", { name: "Коты" }));
    const tile = screen.getByRole("button", { name: "fire" });

    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(tile, {
        pointerId: 2,
        pointerType: "touch",
        button: 0,
        clientX: 20,
        clientY: 30,
      });
      fireEvent.pointerMove(window, {
        pointerId: 2,
        pointerType: "touch",
        clientX: 20,
        clientY: 60,
      });
      act(() => {
        vi.advanceTimersByTime(450);
      });
      expect(screen.queryByTestId("emoji-preview-overlay")).not.toBeInTheDocument();

      fireEvent.pointerUp(window, { pointerId: 2, pointerType: "touch", button: 0 });
      fireEvent.click(tile);
      expect(onEmojiSelect).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows standard Unicode categories and emits unicode picks", async () => {
    const user = userEvent.setup();
    const { onUnicodeEmojiSelect } = renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));

    await user.click(screen.getByRole("tab", { name: "Обычные" }));
    expect(screen.getByRole("tab", { name: "Смайлы" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Жесты" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "улыбка" }));
    expect(onUnicodeEmojiSelect).toHaveBeenCalledWith("😀");
    expect(getRecentEmojis()[0]).toMatchObject({ kind: "unicode", unicode: "😀" });

    await user.click(screen.getByRole("tab", { name: "Жесты" }));
    expect(screen.getByRole("button", { name: "палец вверх" })).toBeInTheDocument();
  });

  it("shows mixed custom and unicode recents in one tab", async () => {
    addRecentEmoji({ emojiId: "e-2", packId: "pack-1", url: "https://cdn/cat.webp", name: "cat" });
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));

    expect(screen.getByRole("tab", { name: "Недавние" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "cat" })).toHaveAttribute("title", "cat");
  });

  it("closes right after a pick when closeOnSelect is set", async () => {
    const user = userEvent.setup();
    const { onEmojiSelect } = renderPanel({ closeOnSelect: true });
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));
    await user.click(screen.getByRole("tab", { name: "Коты" }));
    await user.click(screen.getByRole("button", { name: "fire" }));

    expect(onEmojiSelect).toHaveBeenCalled();
    expect(screen.queryByTestId("emoji-panel")).not.toBeInTheDocument();
  });

  it("hides the Unicode tab when no Unicode handler is provided (custom-only pickers)", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <EmojiPanel onEmojiSelect={vi.fn()}>
          <button type="button">open</button>
        </EmojiPanel>
      </MemoryRouter>,
    );
    await user.click(screen.getByTestId("emoji-panel-trigger"));
    expect(screen.queryByRole("tab", { name: "Обычные" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Недавние" })).toBeInTheDocument();
  });

  it("remembers the last emoji/sticker tab choice across remounts", async () => {
    const user = userEvent.setup();
    const first = renderPanel({ onStickerSelect: vi.fn() });
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));
    await user.click(screen.getByRole("tab", { name: "Стикеры" }));
    expect(screen.getByTestId("sticker-picker-pane")).toBeInTheDocument();
    expect(window.localStorage.getItem("gomo6:emoji-panel-picker-mode:v1")).toBe("stickers");
    first.unmount();

    renderPanel({ onStickerSelect: vi.fn() });
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));
    expect(screen.getByRole("tab", { name: "Стикеры" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("sticker-picker-pane")).toBeInTheDocument();
  });

  it("opens with a non-zero fixed viewport snapshot", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: "Открыть эмодзи" }));
    const overlay = screen.getByTestId("emoji-panel-overlay");
    expect(parseInt(overlay.style.height, 10)).toBeGreaterThan(0);
    expect(parseInt(overlay.style.width, 10)).toBeGreaterThan(0);
  });
});
