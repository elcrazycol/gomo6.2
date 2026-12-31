import type { ConversationView, MessageView, ReactionSummary } from "@/components/messenger/types";
import { messengerApi } from "@/services/messengerApi";
import { decryptNote, decryptNotesMeta, NOTES_LOCKED, NOTES_MARKER_PREFIX } from "@/utils/notesCrypto";
import { decryptE2EMessage, E2E_LOCKED, parseE2EEnvelope } from "@/utils/messengerCrypto";
import { messengerTextToPlain, stripDanglingTagFragment } from "@/components/messenger/messengerRichTextUtils";
import { parseRichMessageContent, richMessagePlainText } from "@/components/messenger/core/richMessage";
import { getMessengerState } from "./storeContext";

// ─── Notes (client-side E2E self-chat) helpers ───────────────────────────────

export function notesConversationExists(conversationId: string | null | undefined): boolean {
  if (!conversationId) return false;
  return getMessengerState().conversations.some((c) => c.id === conversationId && c.is_notes);
}

export function e2eConversationExists(conversationId: string | null | undefined): boolean {
  if (!conversationId) return false;
  return getMessengerState().conversations.some(
    (c) => c.id === conversationId && c.encryption_mode === "e2e" && !c.is_notes,
  );
}

export function opaqueConversationExists(conversationId: string | null | undefined): boolean {
  return notesConversationExists(conversationId) || e2eConversationExists(conversationId);
}

// Peer public-key cache for E2E 1:1 chats (user id → public JWK). Fetched
// lazily from the key directory; entries are small and safe to keep in memory.
const e2ePeerKeyCache = new Map<string, JsonWebKey>();

export async function getE2EPeerKey(userId: string): Promise<JsonWebKey | null> {
  const cached = e2ePeerKeyCache.get(userId);
  if (cached) return cached;
  try {
    const keys = await messengerApi.getUserKeys(userId);
    const jwk = keys.length > 0 ? (JSON.parse(keys[0].public_key) as JsonWebKey) : null;
    if (jwk) e2ePeerKeyCache.set(userId, jwk);
    return jwk;
  } catch {
    return null;
  }
}

export function __resetE2EPeerKeyCacheForTests(): void {
  e2ePeerKeyCache.clear();
}

// Decrypts a batch of messages for an E2E 1:1 conversation. The peer key comes
// from the key directory; without it (or without a local device identity) the
// message shows the locked placeholder instead of opaque ciphertext.
export async function decryptE2EMessages(conversationId: string, messages: MessageView[]): Promise<MessageView[]> {
  if (!e2eConversationExists(conversationId) || messages.length === 0) return messages;
  const conv = getMessengerState().conversations.find((c) => c.id === conversationId);
  const peerId = conv?.other_user_id;
  if (!peerId) return messages;
  const peerKey = await getE2EPeerKey(peerId);
  if (!peerKey) {
    return messages.map((m) =>
      m.content && !m.is_deleted && parseE2EEnvelope(m.content) ? { ...m, content: E2E_LOCKED } : m,
    );
  }
  return Promise.all(
    messages.map(async (message) => {
      if (!message.content || message.is_deleted || !parseE2EEnvelope(message.content)) return message;
      const decrypted = await decryptE2EMessage(message.content, peerKey, conversationId, message.sender_user_id);
      if (decrypted === null) {
        if (message.content !== E2E_LOCKED) return { ...message, content: E2E_LOCKED };
        return message;
      }
      return { ...message, content: decrypted };
    }),
  );
}

export function notesReactionsToChips(
  reactions: string[] | undefined,
  viewer: { id: string; username: string } | null,
): ReactionSummary[] {
  if (!reactions || reactions.length === 0) return [];
  const viewerId = viewer?.id ?? "";
  return reactions.map((emoji) => ({
    emoji,
    count: 1,
    mine: Boolean(viewerId),
    users: viewerId ? [{ id: viewerId, username: viewer?.username ?? "" }] : [],
  }));
}

// Decrypts a batch of messages for the notes conversation. The store only ever
// holds readable plaintext; the IndexedDB cache keeps what the server stores.
// Notes metadata (pin / emoji reaction tags) is decrypted alongside the body;
// reaction tags are also mirrored into `reactions` so the shared reaction
// bar/chips UI renders them exactly like chat reactions.
export async function decryptNotesMessages(conversationId: string, messages: MessageView[]): Promise<MessageView[]> {
  if (!notesConversationExists(conversationId) || messages.length === 0) return messages;
  const viewer = getMessengerState().me;
  return Promise.all(
    messages.map(async (message) => {
      let next: MessageView = message;
      if (message.content && !message.is_deleted) {
        // Server-authored gift entries in the notes chat are plaintext marker
        // content, not client ciphertext — leave them for the gift renderer.
        const isGiftMessage = message.type === "gift" || message.content.startsWith("__GIFT__");
        if (!isGiftMessage) {
          const decrypted = await decryptNote(message.content, conversationId);
          if (decrypted === null) {
            if (message.content !== NOTES_LOCKED) next = { ...next, content: NOTES_LOCKED };
          } else {
            next = { ...next, content: decrypted };
          }
        }
      }
      let reactions: string[] = [];
      let pinned = false;
      if (message.notes_meta) {
        const meta = await decryptNotesMeta(message.notes_meta, conversationId);
        if (meta) {
          reactions = meta.reactions ?? [];
          pinned = Boolean(meta.pinned);
        }
      }
      next = {
        ...next,
        notesPinned: pinned,
        notesReactions: reactions,
        reactions: notesReactionsToChips(reactions, viewer),
      };
      return next;
    }),
  );
}

// The server computes previews by truncating the raw wire content (BBCode +
// [e:…] tokens) to 80 chars. Strip the markup so the conversation list shows
// readable plain text — a truncated preview may also end mid-tag, which
// messengerTextToPlain's dangling-fragment strip handles. Emoji tokens are
// dropped WITHOUT the ◆ placeholder (a one-line list preview must not fill
// with diamonds); special-message markers (__GIFT__/__SHARE__) are kept
// verbatim so the list can decorate them with their real labels/names.
export function sanitizeServerPreview(preview: string | null | undefined): string {
  if (!preview) return "";
  const richDoc = parseRichMessageContent(preview);
  const base = richDoc
    ? richMessagePlainText(richDoc)
    : messengerTextToPlain(stripDanglingTagFragment(preview));
  return base
    .replace(/◆/g, "")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, 80);
}

// Decrypts conversation previews. Notes and E2E 1:1 conversations carry
// opaque client ciphertext that the server passes through verbatim, so the
// device decrypts them locally.
export async function decryptNotesPreviews(conversations: ConversationView[]): Promise<ConversationView[]> {
  return Promise.all(
    conversations.map(async (c) => {
      if (c.is_notes) {
        const preview = c.last_message_preview;
        if (!preview) return c;
        // Attachments/stickers carry a plaintext kind preview ("Стикер",
        // "Голосовое сообщение") while text notes are ciphertext. Only a
        // ciphertext marker needs decrypting; otherwise the label stays visible.
        if (!preview.startsWith(NOTES_MARKER_PREFIX)) {
          return { ...c, last_message_preview: sanitizeServerPreview(preview) };
        }
        const decrypted = await decryptNote(preview, c.id);
        return { ...c, last_message_preview: sanitizeServerPreview(decrypted ?? NOTES_LOCKED) };
      }
      if (c.encryption_mode === "e2e" && c.last_message_preview && c.other_user_id) {
        const peerKey = await getE2EPeerKey(c.other_user_id);
        if (!peerKey) return { ...c, last_message_preview: E2E_LOCKED.slice(0, 80) };
        if (!parseE2EEnvelope(c.last_message_preview)) {
          // Not an envelope (e.g. a legacy row) — show it as-is.
          return { ...c, last_message_preview: sanitizeServerPreview(c.last_message_preview) };
        }
        // The AAD binds the SENDER, so decrypt as whoever wrote the last row:
        // the peer, or me. Try the recorded sender first, then both parties.
        const meId = getMessengerState().me?.id ?? "";
        const candidates = [c.last_message_sender_id, c.other_user_id, meId].filter(
          (id): id is string => Boolean(id),
        );
        let plain: string | null = null;
        for (const senderId of candidates) {
          plain = await decryptE2EMessage(c.last_message_preview, peerKey, c.id, senderId).catch(() => null);
          if (plain !== null) break;
        }
        return { ...c, last_message_preview: sanitizeServerPreview(plain ?? E2E_LOCKED) };
      }
      return { ...c, last_message_preview: sanitizeServerPreview(c.last_message_preview) };
    }),
  );
}

