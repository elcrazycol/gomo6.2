import { createRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));

vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: mockRequest },
}));

vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => ({
    allEmojis: new Map(),
    resolveEmojis: vi.fn().mockResolvedValue(undefined),
    getEmojiUrl: () => null,
    customEmojiList: [],
  }),
}));

vi.mock("@/components/editor/slash/slashCommands", () => ({
  isSlashPopupActive: () => false,
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => (keyOrUrl ? `/storage/${keyOrUrl}` : null),
}));

import { GomoRichEditor, type GomoRichEditorHandle } from "@/components/GomoRichEditor";
import { resetMentionProfileLoader } from "@/utils/mentionProfiles";

const origRAF = window.requestAnimationFrame;
const origCAF = window.cancelAnimationFrame;

function stubRAF() {
  window.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(0), 16) as unknown as number) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) =>
    window.clearTimeout(id)) as typeof window.cancelAnimationFrame;
}

describe("GomoRichEditor mentions", () => {
  beforeEach(() => {
    stubRAF();
    vi.clearAllMocks();
    resetMentionProfileLoader();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    window.requestAnimationFrame = origRAF;
    window.cancelAnimationFrame = origCAF;
  });

  it("searches users after typing @ and turns the selection into a mention chip with avatar", async () => {
    mockRequest.mockImplementation((url: string) => {
      if (url.includes("/profiles/search")) {
        return Promise.resolve({
          success: true,
          data: [{ id: "u-bob", public_id: 3, username: "bob", display_name: "Bob", avatar_url: "u-bob/av.webp" }],
        });
      }
      if (url.includes("/profiles/mentions")) {
        return Promise.resolve({
          success: true,
          data: [{ id: "u-bob", public_id: 3, username: "bob", display_name: "Bob", avatar_url: "u-bob/av.webp" }],
        });
      }
      return Promise.resolve({ success: true, data: [] });
    });

    const ref = createRef<GomoRichEditorHandle>();
    render(<GomoRichEditor ref={ref} onChange={vi.fn()} />);
    const editor = ref.current!.getEditor()!;
    act(() => {
      editor.commands.focus("end");
      editor.commands.insertContent("@bob");
    });

    const item = await waitFor(() => screen.getByText("@bob", { selector: "button [class*=truncate] span, button span" }), {
      timeout: 2000,
    });
    const button = item.closest("button")!;
    fireEvent.mouseDown(button);
    fireEvent.click(button);

    await waitFor(() => {
      expect(document.querySelector(".mention-node")).not.toBeNull();
    });
    const chip = document.querySelector(".mention-node")!;
    expect(chip).toHaveTextContent("@bob");
    expect(chip.querySelector("img")).not.toBeNull();

    const json = JSON.stringify(editor.getJSON());
    expect(json).toContain('"type":"mention"');
    expect(json).toContain('"label":"bob"');
  });
});
