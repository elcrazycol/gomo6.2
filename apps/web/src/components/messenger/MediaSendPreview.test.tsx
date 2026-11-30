import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { MediaSendPreview } from "./MediaSendPreview";
import type { StagedAttachment } from "./mediaStaging";

function staged(overrides: Partial<StagedAttachment> & { id: string }): StagedAttachment {
  return {
    id: overrides.id,
    file: new File(["x"], overrides.file?.name ?? `${overrides.id}.jpg`, { type: "image/jpeg" }),
    type: "image",
    previewUrl: `blob:${overrides.id}`,
    width: 1200,
    height: 800,
    ...overrides,
  };
}

const items: StagedAttachment[] = [
  staged({ id: "a" }),
  staged({ id: "b", type: "video", duration: 17, file: new File(["x"], "clip.mp4", { type: "video/mp4" }) }),
  staged({
    id: "c",
    type: "file",
    previewUrl: null,
    file: new File(["x"], "report.pdf", { type: "application/pdf" }),
  }),
];

function setup(overrides: Partial<React.ComponentProps<typeof MediaSendPreview>> = {}) {
  const props: React.ComponentProps<typeof MediaSendPreview> = {
    items,
    caption: "",
    onCaptionChange: vi.fn(),
    onRemove: vi.fn(),
    onReorder: vi.fn(),
    onEdit: vi.fn(),
    onAddMore: vi.fn(),
    onSend: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<MediaSendPreview {...props} />);
  return props;
}

describe("MediaSendPreview", () => {
  it("shows the whole batch: media tiles, the file row and the send count", () => {
    setup();
    expect(screen.getByRole("dialog", { name: "Предпросмотр вложений" })).toBeInTheDocument();
    expect(document.querySelectorAll(".msp-tile")).toHaveLength(2);
    expect(screen.getByText("report.pdf")).toBeInTheDocument();
    // One number badge per media tile, the file is not numbered.
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    // The round send button carries the batch size.
    expect(screen.getByRole("button", { name: "Отправить" })).toHaveTextContent("3");
  });

  it("labels a video with its local duration", () => {
    setup();
    expect(screen.getByText("0:17")).toBeInTheDocument();
  });

  it("opens the editor on a tile tap (not on a drag)", () => {
    const props = setup();
    const tile = screen.getByText("1").closest(".msp-tile") as HTMLElement;
    fireEvent.pointerDown(tile, { clientX: 10, clientY: 10, pointerType: "mouse", button: 0 });
    fireEvent.pointerUp(window);
    expect(props.onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
  });

  it("removes a file without opening the editor", () => {
    const props = setup();
    fireEvent.click(screen.getByRole("button", { name: "Убрать report.pdf" }));
    expect(props.onRemove).toHaveBeenCalledWith("c");
    expect(props.onEdit).not.toHaveBeenCalled();
  });

  it("sends only through the explicit button", () => {
    const props = setup();
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(props.onSend).toHaveBeenCalledTimes(1);
    // No arguments: a click event here used to be taken for the batch list.
    expect(props.onSend).toHaveBeenCalledWith();
  });

  it("forwards caption edits", () => {
    const props = setup();
    fireEvent.change(screen.getByPlaceholderText("Добавить подпись..."), {
      target: { value: "смотрите" },
    });
    expect(props.onCaptionChange).toHaveBeenCalledWith("смотрите");
  });

  it("disables send while there is nothing staged", () => {
    setup({ items: [] });
    expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
  });

  it("closes through the back button", () => {
    const props = setup();
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
