import { describe, it, expect, vi, beforeEach } from "vitest";
import { searchConversationMessages } from "./messengerSearch";
import { messengerApi } from "./messengerApi";
import type { ConversationView, MessageView } from "@/components/messenger/types";

vi.mock("@/services/messengerApi", () => ({
  messengerApi: { searchMessages: vi.fn() },
}));

const baseConv = {
  id: "c1",
  is_notes: false,
  encryption_mode: "server",
} as unknown as ConversationView;

function msg(id: string, content: string, extra: Partial<MessageView> = {}): MessageView {
  return {
    id,
    conversation_id: "c1",
    sender_user_id: "u1",
    sender_username: "alice",
    content,
    parent_message_id: null,
    is_edited: false,
    is_deleted: false,
    edited_at: null,
    sent_at: "2026-01-01T00:00:00Z",
    client_id: id,
    ...extra,
  };
}

describe("searchConversationMessages", () => {
  beforeEach(() => { vi.mocked(messengerApi.searchMessages).mockReset(); });

  it("asks the server for ordinary server-mode chats", async () => {
    vi.mocked(messengerApi.searchMessages).mockResolvedValue([msg("m1", "hello")]);
    const result = await searchConversationMessages(baseConv, [], " hello ", 25);
    expect(messengerApi.searchMessages).toHaveBeenCalledWith("c1", "hello", 25);
    expect(result.map((m) => m.id)).toEqual(["m1"]);
  });

  it("searches decrypted messages locally for notes/e2e without calling the server", async () => {
    const loaded = [
      msg("m1", "мы говорили про собак"),
      msg("m2", "кошки"),
      msg("m3", "СОБАКИ снова", { sender_username: "bob" }),
      msg("m4", "собаки удалено", { is_deleted: true }),
    ];
    for (const conv of [
      { ...baseConv, is_notes: true } as ConversationView,
      { ...baseConv, encryption_mode: "e2e" } as ConversationView,
    ]) {
      const result = await searchConversationMessages(conv, loaded, "собак");
      expect(messengerApi.searchMessages).not.toHaveBeenCalled();
      expect(result.map((m) => m.id)).toEqual(["m3", "m1"]);
    }
  });

  it("matches all query words and skips failed optimistic rows", async () => {
    const loaded = [
      msg("m1", "alpha beta"),
      msg("m2", "alpha gamma"),
      msg("m3", "alpha beta failed", { localStatus: "failed" }),
    ];
    const result = await searchConversationMessages({ ...baseConv, is_notes: true } as ConversationView, loaded, "alpha beta");
    expect(result.map((m) => m.id)).toEqual(["m1"]);
  });
});
