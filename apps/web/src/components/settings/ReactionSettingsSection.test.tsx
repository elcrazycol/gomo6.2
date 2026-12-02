import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReactionSettingsSection } from "./ReactionSettingsSection";

const { mockSave, mockSettings } = vi.hoisted(() => ({
  mockSave: vi.fn(),
  mockSettings: {
    current: { base_emoji: "❤️", quick_custom_emoji_ids: [] as string[] } as {
      base_emoji: string;
      base_custom_emoji_id?: string;
      quick_custom_emoji_ids: string[];
    },
  },
}));

vi.mock("@/hooks/useReactionSettings", () => ({
  useReactionSettings: () => ({ settings: mockSettings.current, save: mockSave }),
}));

vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => ({
    subscribedPacks: [{
      id: "pack-1",
      emojis: [
        { id: "emoji-fox", pack_id: "pack-1", name: "fox", image_url: "fox.webp" },
        { id: "emoji-cat", pack_id: "pack-1", name: "cat", image_url: "cat.webp" },
      ],
    }],
    ownedPacks: [],
  }),
}));

vi.mock("@/components/EmojiInline", () => ({
  EmojiInline: ({ emojiId }: { emojiId: string }) => <span data-testid="emoji">{emojiId}</span>,
}));

// The section delegates emoji choosing to the shared messenger-backed picker;
// the stand-in picks a fixed emoji per trigger so the commit logic stays under
// test here (the real picker has its own test).
vi.mock("@/components/emoji/CustomEmojiPicker", () => ({
  CustomEmojiPicker: ({ onSelect, label }: { onSelect: (emoji: { id: string; packId: string; name: string; url: string }) => void; label: string }) => (
    <button
      type="button"
      aria-label={label}
      onClick={() =>
        onSelect({
          id: label.startsWith("Добавить") ? "emoji-cat" : "emoji-fox",
          packId: "pack-1",
          name: "emoji",
          url: "emoji.webp",
        })
      }
    />
  ),
}));

const renderSection = () =>
  render(
    <ReactionSettingsSection userId="u1" />,
  );

describe("ReactionSettingsSection", () => {
  beforeEach(() => {
    mockSave.mockReset();
    mockSave.mockResolvedValue(undefined);
    mockSettings.current = { base_emoji: "❤️", quick_custom_emoji_ids: [] };
  });

  it("sets a custom emoji as the base reaction and frees it from the quick row", async () => {
    mockSettings.current = {
      base_emoji: "❤️",
      quick_custom_emoji_ids: ["emoji-fox", "emoji-cat"],
    };
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole("button", { name: "Выбрать эмодзи для базовой реакции" }));

    await waitFor(() => {
      expect(mockSave).toHaveBeenCalledWith({
        base_emoji: "",
        base_custom_emoji_id: "emoji-fox",
        quick_custom_emoji_ids: ["emoji-cat"],
      });
    });
  });

  it("restores the heart as the base reaction", async () => {
    mockSettings.current = {
      base_emoji: "",
      base_custom_emoji_id: "emoji-fox",
      quick_custom_emoji_ids: ["emoji-cat"],
    };
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole("button", { name: "Сердечко" }));

    await waitFor(() => {
      expect(mockSave).toHaveBeenCalledWith({
        base_emoji: "❤️",
        base_custom_emoji_id: undefined,
        quick_custom_emoji_ids: ["emoji-cat"],
      });
    });
  });

  it("adds a quick reaction through the picker", async () => {
    mockSettings.current = { base_emoji: "❤️", quick_custom_emoji_ids: [] };
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole("button", { name: "Добавить быструю реакцию" }));

    await waitFor(() => {
      expect(mockSave).toHaveBeenCalledWith({
        base_emoji: "❤️",
        base_custom_emoji_id: undefined,
        quick_custom_emoji_ids: ["emoji-cat"],
      });
    });
  });

  it("removes a quick reaction by tapping its tile", async () => {
    mockSettings.current = { base_emoji: "❤️", quick_custom_emoji_ids: ["emoji-fox", "emoji-cat"] };
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole("button", { name: "Убрать fox из быстрых реакций" }));

    await waitFor(() => {
      expect(mockSave).toHaveBeenCalledWith({
        base_emoji: "❤️",
        base_custom_emoji_id: undefined,
        quick_custom_emoji_ids: ["emoji-cat"],
      });
    });
  });
});
