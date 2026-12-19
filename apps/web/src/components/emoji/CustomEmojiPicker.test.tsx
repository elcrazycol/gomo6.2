import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CustomEmojiPicker } from "./CustomEmojiPicker";

const mockPickerProps = vi.hoisted(() => ({ current: null as any }));

vi.mock("@/components/emoji/EmojiPanel", () => ({
  EmojiPanel: (props: any) => {
    mockPickerProps.current = props;
    return (
      <div>
        <span data-testid="picker-label">{props.triggerAriaLabel}</span>
        <span data-testid="picker-close-on-select">{String(props.closeOnSelect)}</span>
        {props.children}
        <button
          type="button"
          onClick={() =>
            props.onEmojiSelect({ emojiId: "e1", packId: "p1", url: "/emoji.webp", name: "fox" })
          }
        >
          pick
        </button>
      </div>
    );
  },
}));

describe("CustomEmojiPicker", () => {
  it("reuses the shared overlay panel and maps the selection for reaction settings", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<CustomEmojiPicker onSelect={onSelect} label="Выбрать эмодзи" />);

    expect(screen.getByTestId("picker-label")).toHaveTextContent("Выбрать эмодзи");
    expect(screen.getByTestId("picker-close-on-select")).toHaveTextContent("true");

    await user.click(screen.getByRole("button", { name: "pick" }));

    expect(onSelect).toHaveBeenCalledWith({
      id: "e1",
      packId: "p1",
      name: "fox",
      url: "/emoji.webp",
    });
  });

  it("renders a plain plus tile by default and custom trigger content when given", () => {
    const { rerender } = render(<CustomEmojiPicker onSelect={vi.fn()} label="Добавить" />);
    expect(screen.getByTitle("Добавить")).toBeInTheDocument();
    expect(screen.queryByText("custom trigger")).not.toBeInTheDocument();

    rerender(
      <CustomEmojiPicker onSelect={vi.fn()} label="Добавить">
        <span>custom trigger</span>
      </CustomEmojiPicker>,
    );
    expect(screen.getByText("custom trigger")).toBeInTheDocument();
  });
});
