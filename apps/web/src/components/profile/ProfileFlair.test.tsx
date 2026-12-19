import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

const { EMOJI_ID, EMOJI_TOKEN } = vi.hoisted(() => {
  const id = "11111111-1111-1111-1111-111111111111";
  return { EMOJI_ID: id, EMOJI_TOKEN: `[e:${id}]` };
});

vi.mock("@/components/EmojiInline", () => ({
  EmojiInline: ({ emojiId }: { emojiId?: string }) => (
    <span data-testid="custom-emoji" data-emoji-id={emojiId} />
  ),
}));

vi.mock("@/components/emoji/EmojiPanel", () => ({
  EmojiPanel: ({
    onEmojiSelect,
    children,
  }: {
    onEmojiSelect: (data: { emojiId: string; url?: string; name?: string }) => void;
    children?: React.ReactNode;
  }) => (
    <button
      type="button"
      aria-label="pick-emoji"
      onClick={() => onEmojiSelect({ emojiId: EMOJI_ID, url: "test.png", name: "test-emoji" })}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/contexts/EmojiDataContext", () => {
  const allEmojis = new Map([
    [
      EMOJI_ID,
      {
        id: EMOJI_ID,
        pack_id: "pack-1",
        name: "test-emoji",
        image_url: "test.png",
        is_animated: false,
        unicode_triggers: [],
      },
    ],
  ]);
  return {
    useEmojiData: () => ({
      allEmojis,
      failedEmojiIds: new Set<string>(),
      resolveEmojis: vi.fn(() => Promise.resolve()),
    }),
  };
});

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, path: string) => path,
}));

import {
  FLAIR_MAX_LENGTH,
  ProfileFlair,
  ProfileFlairField,
  countFlairCodePoints,
  normalizeFlairText,
  sanitizeFlairDraft,
} from "./ProfileFlair";

function ControlledField({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return <ProfileFlairField value={value} onChange={setValue} />;
}

describe("ProfileFlair helpers", () => {
  it("counts Unicode code points rather than UTF-16 code units", () => {
    expect("🔥".length).toBe(2);
    expect(countFlairCodePoints("🔥💀")).toBe(2);
    expect(sanitizeFlairDraft("🔥".repeat(105))).toBe("🔥".repeat(FLAIR_MAX_LENGTH));
  });

  it("counts each custom emoji token as one character", () => {
    expect(countFlairCodePoints(`он ${EMOJI_TOKEN}`)).toBe(4);
    expect(countFlairCodePoints(EMOJI_TOKEN.repeat(100))).toBe(100);
    expect(sanitizeFlairDraft("я".repeat(99) + EMOJI_TOKEN)).toBe(
      "я".repeat(99) + EMOJI_TOKEN,
    );
    expect(sanitizeFlairDraft("я".repeat(100) + EMOJI_TOKEN)).toBe("я".repeat(100));
    expect(sanitizeFlairDraft(EMOJI_TOKEN.repeat(101))).toBe(EMOJI_TOKEN.repeat(100));
  });

  it("normalizes newlines, control characters and extra spaces", () => {
    expect(sanitizeFlairDraft("шиз\n\tтреда")).toBe("шиз треда");
    expect(normalizeFlairText("  главный\n\tшиз   треда  ")).toBe("главный шиз треда");
    expect(normalizeFlairText("   \n\t  ")).toBe("");
  });
});

describe("ProfileFlair", () => {
  it("renders nothing when flair is empty or null", () => {
    const { container, rerender } = render(<ProfileFlair flair={null} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<ProfileFlair flair="   " />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders normalized flair pill and supports click handler in edit preview", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<ProfileFlair flair="  постироничный   легенда  " onClick={onClick} />);

    const el = screen.getByTestId("profile-flair");
    expect(el).toHaveTextContent("постироничный легенда");
    expect(el).toHaveAttribute("dir", "auto");

    await user.click(el);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders custom emoji tokens inline", () => {
    render(<ProfileFlair flair={`лучший ${EMOJI_TOKEN} треда`} />);
    expect(screen.getByTestId("profile-flair")).toHaveTextContent("лучший треда");
    expect(screen.getByTestId("custom-emoji")).toHaveAttribute("data-emoji-id", EMOJI_ID);
  });
});

describe("ProfileFlairField", () => {
  it("tracks visible length, strips newlines, caps at 100 and clears", async () => {
    const user = userEvent.setup();
    render(<ControlledField initial="" />);

    const input = screen.getByRole("textbox");
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("0/100");

    input.textContent = "шиз треда 🔥";
    fireEvent.input(input);
    await waitFor(() => expect(input).toHaveAttribute("data-value", "шиз треда 🔥"));
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("11/100");

    input.textContent = "я".repeat(120);
    fireEvent.input(input);
    await waitFor(() => expect(input).toHaveAttribute("data-value", "я".repeat(100)));
    expect(input.textContent).toBe("я".repeat(100));
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("100/100");

    await user.click(screen.getByRole("button", { name: /Очистить флейр|Clear flair/i }));
    await waitFor(() => expect(input).toHaveAttribute("data-value", ""));
    expect(input.textContent).toBe("");
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("0/100");
  });

  it("inserts multiple custom emoji from the picker, displays them as images and counts each as 1", async () => {
    const user = userEvent.setup();
    render(<ControlledField initial="лучший " />);

    const input = screen.getByRole("textbox");
    await waitFor(() => expect(input.textContent).toBe("лучший "));

    const trigger = await screen.findByRole("button", { name: "pick-emoji" });
    await user.click(trigger);

    await waitFor(() =>
      expect(input).toHaveAttribute("data-value", `лучший ${EMOJI_TOKEN}`),
    );
    const firstToken = input.querySelector("[data-flair-token]");
    expect(firstToken).not.toBeNull();
    expect(firstToken?.querySelector("img")?.getAttribute("alt")).toBe("test-emoji");
    expect(input.textContent).not.toContain("[e:");
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("8/100");

    await user.click(trigger);
    await waitFor(() =>
      expect(input).toHaveAttribute("data-value", `лучший ${EMOJI_TOKEN}${EMOJI_TOKEN}`),
    );
    expect(input.querySelectorAll("[data-flair-token]")).toHaveLength(2);
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("9/100");
  });

  it("renders an existing token as an emoji image right away", async () => {
    render(<ControlledField initial={`он ${EMOJI_TOKEN}`} />);
    const input = screen.getByRole("textbox");
    await waitFor(() => expect(input.querySelectorAll("[data-flair-token]")).toHaveLength(1));
    expect(input.querySelector("[data-flair-token] img")).not.toBeNull();
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("4/100");
  });
});
