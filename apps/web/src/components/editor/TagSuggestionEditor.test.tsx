import { createRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: vi.fn().mockResolvedValue({ success: true, data: [] }) },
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

vi.mock("@/hooks/useTagsCatalog", () => ({
  useTagsCatalog: () => ({
    tags: [
      { id: "1", slug: "meme", name: "meme" },
      { id: "2", slug: "art", name: "art" },
      { id: "3", slug: "news", name: "news" },
    ],
    aliases: [],
    blocked: [],
  }),
  invalidateTagsCatalog: vi.fn(),
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => (keyOrUrl ? `/storage/${keyOrUrl}` : null),
}));

import { GomoRichEditor, type GomoRichEditorHandle } from "@/components/GomoRichEditor";

const origRAF = window.requestAnimationFrame;
const origCAF = window.cancelAnimationFrame;

function stubRAF() {
  window.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(0), 16) as unknown as number) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) =>
    window.clearTimeout(id)) as typeof window.cancelAnimationFrame;
}

describe("GomoRichEditor inline hashtag suggestions", () => {
  beforeEach(() => {
    stubRAF();
    vi.clearAllMocks();
    document.body.innerHTML = "";
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = (() => []) as unknown as typeof Range.prototype.getClientRects;
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = (() =>
        ({ x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect) as typeof Range.prototype.getBoundingClientRect;
    }
  });

  afterEach(() => {
    window.requestAnimationFrame = origRAF;
    window.cancelAnimationFrame = origCAF;
  });

  it("suggests dictionary tags after typing # and inserts the picked tag", async () => {
    const ref = createRef<GomoRichEditorHandle>();
    render(<GomoRichEditor ref={ref} onChange={vi.fn()} enableTagSuggestions />);
    const editor = ref.current!.getEditor()!;
    act(() => {
      editor.commands.focus("end");
      editor.commands.insertContent("#me");
    });

    const item = await waitFor(
      () => screen.getByText("#meme", { selector: "button span" }),
      { timeout: 2000 },
    );
    const button = item.closest("button")!;
    fireEvent.mouseDown(button);
    fireEvent.click(button);

    await waitFor(() => {
      expect(editor.getText()).toContain("#meme");
    });
    const json = JSON.stringify(editor.getJSON());
    expect(json).toContain('"type":"hashtag"');
    expect(document.querySelector("[data-tag-menu]")).toBeNull();
  });
});
