import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ComposerBanners } from "./ComposerBanners";
import type { MessageView } from "./types";

const baseProps = {
  isEditing: false,
  uploadingFiles: [],
  pendingAttachments: [],
  onRemoveAttachment: vi.fn(),
  onFocusEditor: vi.fn(),
};

const stickerMessage = {
  id: "m1",
  conversation_id: "c1",
  sender_user_id: "u1",
  parent_message_id: null,
  content: "",
  is_edited: false,
  is_deleted: false,
  edited_at: null,
  sent_at: "2026-01-01T00:00:00Z",
  client_id: "m1",
  type: "sticker",
  payload: {
    sticker_id: "s1",
    pack_id: "p1",
    image_url: "u1/p/cat.webp",
    name: "cat",
    is_animated: false,
  },
} as MessageView;

describe("ComposerBanners", () => {
  it("labels a sticker reply as «Стикер» and cancels the reply", () => {
    const onCancelReply = vi.fn();
    const onFocusEditor = vi.fn();
    render(
      <ComposerBanners
        {...baseProps}
        replyToMessage={stickerMessage}
        replySenderLabel="alice"
        onCancelReply={onCancelReply}
        onFocusEditor={onFocusEditor}
      />,
    );
    expect(screen.getByText("Стикер")).toBeInTheDocument();
    expect(screen.queryByText(/u1\/p\/cat\.webp/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Отменить ответ" }));
    expect(onCancelReply).toHaveBeenCalledTimes(1);
    expect(onFocusEditor).toHaveBeenCalledTimes(1);
  });

  it("keeps plain-text replies as a text preview", () => {
    render(
      <ComposerBanners
        {...baseProps}
        replyToMessage={{ ...stickerMessage, type: "text", content: "привет", payload: undefined }}
        replySenderLabel="bob"
      />,
    );
    expect(screen.getByText("привет")).toBeInTheDocument();
    expect(screen.queryByText("Стикер")).toBeNull();
  });
});
