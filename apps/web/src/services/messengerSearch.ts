import type { ConversationView, MessageView } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";

/**
 * Search one conversation.
 *
 * Server-mode chats ask the backend (it decrypts its own at-rest rows and
 * returns matches newest-first). Client-E2E chats (notes / e2e) are opaque to
 * the server, so the device searches its own decrypted copy — the loaded
 * window — locally, never sending plaintext query terms for content the
 * server cannot read anyway.
 */
export async function searchConversationMessages(
  conversation: ConversationView,
  loadedMessages: MessageView[],
  rawQuery: string,
  limit = 50,
  tag?: string | null,
): Promise<MessageView[]> {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 && !tag) return [];
  if (tokens.length === 0 && !conversation.is_notes) return [];

  const opaque = Boolean(conversation.is_notes) || conversation.encryption_mode === "e2e";
  if (!opaque) {
    return messengerApi.searchMessages(conversation.id, rawQuery.trim(), limit);
  }

  const matches = loadedMessages.filter((message) => {
    if (message.is_deleted || message.deleting || message.localStatus === "failed") return false;
    if (tag) {
      const tags = message.notesReactions
        ?? (message.reactions ?? []).map((chip) => chip.emoji);
      if (!tags.includes(tag)) return false;
    }
    if (tokens.length === 0) return true;
    const haystack = `${message.content}\n${message.sender_username ?? ""}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
  // Newest first, like the server endpoint.
  return [...matches].reverse().slice(0, limit);
}
