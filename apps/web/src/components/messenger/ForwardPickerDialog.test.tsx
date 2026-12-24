import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { ForwardPickerDialog } from "./ForwardPickerDialog";

const { mockStore } = vi.hoisted(() => ({
  mockStore: { conversations: [] as any[] },
}));

vi.mock("@/stores/messengerStore", () => ({
  useMessengerStore: (selector: any) => selector(mockStore),
}));

vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ alt }: { alt?: string }) => <span>{alt}</span>,
}));

function conv(overrides: Record<string, unknown> = {}) {
  return {
    id: "conv-1",
    other_user_id: "u1",
    other_username: "alice",
    other_display_name: "Алиса",
    other_avatar_url: null,
    is_group: false,
    is_notes: false,
    encryption_mode: "server",
    member_count: 1,
    ...overrides,
  };
}

describe("ForwardPickerDialog", () => {
  beforeEach(() => {
    mockStore.conversations = [
      conv(),
      conv({ id: "conv-2", other_user_id: "u2", other_username: "bob", other_display_name: "Боб" }),
      conv({ id: "group-1", is_group: true, group_name: "Книжный клуб", member_count: 4 }),
      conv({ id: "notes", is_notes: true, other_username: null, other_display_name: null }),
    ];
  });

  it("lists chats, supports multi-select and sends the selected ids", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<ForwardPickerDialog open onClose={vi.fn()} onSend={onSend} />);
    const dialog = await screen.findByRole("dialog");

    const send = within(dialog).getByRole("button", { name: /^Переслать$/ });
    expect(send).toBeDisabled();

    fireEvent.click(within(dialog).getByRole("button", { name: /Алиса/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: /Книжный клуб/ }));
    expect(within(dialog).queryByRole("button", { name: /Заметки/ })).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /Переслать \(2\)/ }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(["conv-1", "group-1"]));
  });

  it("filters chats by query", async () => {
    render(<ForwardPickerDialog open onClose={vi.fn()} onSend={vi.fn()} />);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Кому переслать" }), { target: { value: "bob" } });
    expect(within(dialog).getByText("Боб")).toBeInTheDocument();
    expect(within(dialog).queryByText("Алиса")).not.toBeInTheDocument();
  });
});
