import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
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

const renderSection = () =>
  render(
    <MemoryRouter>
      <ReactionSettingsSection userId="u1" />
    </MemoryRouter>,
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

    await user.click(screen.getByRole("button", { name: "Сделать fox базовой реакцией" }));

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
});
