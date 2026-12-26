import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { deterministicAttachmentId, ensureAttachmentIds } from "@/components/editor/media/mediaSchema";

const { mockToast } = vi.hoisted(() => ({
  mockToast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: mockToast }));
vi.mock("@/utils/mediaUpload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/mediaUpload")>();
  return { ...actual, uploadAttachments: vi.fn(), uploadEditedDataUrl: vi.fn() };
});
vi.mock("@/hooks/useTagsCatalog", () => ({
  useTagsCatalog: () => ({ tags: [], aliases: [], blocked: [] }),
  invalidateTagsCatalog: vi.fn(),
}));
vi.mock("@/components/GomoRichEditor", () => {
  const MockEditor = React.forwardRef(function MockEditor(
    { contentJson, onChange, placeholder }: any,
    ref: React.Ref<unknown>,
  ) {
    const [value, setValue] = React.useState("");
    const valueRef = React.useRef("");
    valueRef.current = value;
    React.useImperativeHandle(ref, () => ({
      focus: () => {},
      insertText: () => {},
      insertEmoji: () => {},
      getEditor: () => ({
        isDestroyed: false,
        view: { dom: document.createElement("div") },
        getJSON: () =>
          valueRef.current
            ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: valueRef.current }] }] }
            : { type: "doc", content: [] },
      }),
    }));
    return (
      <>
        <div data-testid="mock-initial-json">{JSON.stringify(contentJson)}</div>
        <textarea
          data-testid="composer-editor"
          placeholder={placeholder}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            onChange({
              json: e.target.value
                ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: e.target.value }] }] }
                : { type: "doc", content: [] },
              text: e.target.value,
            });
          }}
        />
      </>
    );
  });
  return { GomoRichEditor: MockEditor, Toolbar: () => null };
});
vi.mock("@/components/emoji/EmojiPanel", () => ({ EmojiPanel: ({ children }: any) => <>{children}</> }));
vi.mock("@/components/Lightbox", () => ({ Lightbox: () => null }));

import { EditThreadComposer } from "./EditThreadComposer";

describe("EditThreadComposer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const store = new Map<string, string>();
    const ls = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
    };
    Object.defineProperty(window, "localStorage", { value: ls, configurable: true });
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true });
  });

  it("edits the body without a title field, keeps the tag field separate, and submits the full payload", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    render(
      <EditThreadComposer
        initialContentJson={{ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Old body" }] }] }}
        initialLegacyContent="Old body"
        initialTags={[{ slug: "meme", name: "meme", status: "trusted" }]}
        onSubmit={onSubmit}
        onClose={onClose}
      />,
    );

    expect(screen.queryByPlaceholderText("Заголовок темы")).toBeNull();
    await user.type(screen.getByTestId("composer-editor"), "New body with #news");
    await user.type(screen.getByLabelText("Добавить тег"), "кот{Enter}");

    const save = screen.getByRole("button", { name: "Сохранить" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    await user.click(save);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          text: "New body with #news",
          tags: ["meme", "кот"],
        }),
      );
      expect("title" in onSubmit.mock.calls[0][0]).toBe(false);
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("converts legacy attachments into editable media blocks", async () => {
    const attachment = {
      url: "content/u1/photo.jpg",
      type: "image" as const,
      mime: "image/jpeg",
      name: "photo",
      size: 100,
    };
    render(
      <EditThreadComposer
        initialLegacyContent="Body"
        initialAttachments={ensureAttachmentIds([attachment])}
        onSubmit={vi.fn().mockResolvedValue(true)}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => {
      const json = screen.getByTestId("mock-initial-json").textContent ?? "";
      expect(json).toContain("mediaBlock");
      expect(json).toContain(deterministicAttachmentId(attachment.url));
    });
  });

  it("disables save until there is text or media", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(
      <EditThreadComposer
        initialContentJson={{ type: "doc", content: [{ type: "paragraph" }] }}
        initialLegacyContent=""
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    );
    const save = screen.getByRole("button", { name: "Сохранить" });
    expect(save).toBeDisabled();
    await user.type(screen.getByTestId("composer-editor"), "Text");
    await waitFor(() => expect(save).toBeEnabled());
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
