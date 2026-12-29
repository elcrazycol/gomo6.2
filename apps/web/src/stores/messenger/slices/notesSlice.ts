import { toast } from "sonner";
import type { MessageView } from "@/components/messenger/types";
import { MAX_MY_REACTIONS } from "@/components/messenger/reactions";
import { messengerApi } from "@/services/messengerApi";
import { evictRecentConversation, readRecentMessages } from "../recentChats";
import { forgetFavoriteNoteId, readFavoriteNoteId, readPinnedNoteIds, rememberFavoriteNoteId, setNotePinnedLocally, writePinnedNoteIds } from "../notesIndex";
import { rememberDeletedMessage } from "../deletedJournal";
import { rememberLatestEventId } from "../eventCursor";
import { decryptNotesMessages, notesReactionsToChips } from "../notesRuntime";
import { cacheCurrentMessages, previewAfterRemoval } from "../messageHelpers";
import type { MessengerStore } from "../storeTypes";
import { decryptNote, decryptNoteWithRawKey, decryptNotesMeta, decryptNotesMetaWithRawKey, encryptNote, encryptNotesMeta, hasNotesKey } from "@/utils/notesCrypto";
import type { NotesMeta } from "@/utils/notesCrypto";
import type { MessengerSet, MessengerGet } from "../sliceTypes";

export function createNotesSlice(set: MessengerSet, get: MessengerGet): Partial<MessengerStore> {
  return {
  // ── Notes metadata (pin / reaction tags, client-side E2E) ────────────
  setNotesMeta: async (messageId, meta) => {
    const { selectedConversationId, me } = get();
    if (!selectedConversationId) return;
    const original = get().messages.find((m) => m.id === messageId);
    if (!original) return;
    const seen = new Set<string>();
    const reactions = (meta.reactions ?? [])
      .map((emoji) => emoji.trim())
      .filter((emoji) => {
        if (!emoji || seen.has(emoji)) return false;
        seen.add(emoji);
        return true;
      });
    const normalized: NotesMeta = {
      pinned: Boolean(meta.pinned),
      ...(reactions.length > 0 ? { reactions } : {}),
    };
    const apply = (patch: Partial<MessageView>) =>
      set((s) => ({
        messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
      }));
    const conversationId = selectedConversationId;
    // Optimistic update — the notes chat feels instant.
    apply({
      notesPinned: normalized.pinned,
      notesReactions: reactions,
      reactions: notesReactionsToChips(reactions, me),
    });
    setNotePinnedLocally(conversationId, messageId, normalized.pinned);
    if (!normalized.pinned) {
      set((s) => ({ pinnedNotes: s.pinnedNotes.filter((m) => m.id !== messageId) }));
    }
    try {
      const wire = await encryptNotesMeta(normalized, conversationId);
      await messengerApi.updateNotesMeta(conversationId, messageId, wire);
    } catch {
      // Revert on failure so the UI never shows state the server lacks.
      apply({
        notesPinned: original.notesPinned ?? false,
        notesReactions: original.notesReactions ?? [],
        reactions: original.reactions ?? [],
      });
      setNotePinnedLocally(conversationId, messageId, Boolean(original.notesPinned));
      set({ error: "Не удалось сохранить настройки заметки" });
    }
  },

  toggleNotesPin: async (messageId) => {
    const message = get().messages.find((m) => m.id === messageId);
    if (!message) return;
    if (!hasNotesKey()) {
      toast.error("Сначала открой заметки по парольной фразе");
      return;
    }
    await get().setNotesMeta(messageId, {
      pinned: !message.notesPinned,
      reactions: message.notesReactions ?? [],
    });
  },

  toggleNotesReaction: async (messageId, emoji) => {
    const emojiTrimmed = emoji.trim();
    if (!emojiTrimmed) return;
    const message = get().messages.find((m) => m.id === messageId);
    if (!message) return;
    if (!hasNotesKey()) {
      toast.error("Сначала открой заметки по парольной фразе");
      return;
    }
    const current = message.notesReactions ?? [];
    let reactions: string[];
    if (current.includes(emojiTrimmed)) {
      reactions = current.filter((entry) => entry !== emojiTrimmed);
    } else {
      reactions = [...current, emojiTrimmed];
      if (reactions.length > MAX_MY_REACTIONS) {
        reactions = reactions.slice(reactions.length - MAX_MY_REACTIONS);
      }
    }
    await get().setNotesMeta(messageId, {
      pinned: Boolean(message.notesPinned),
      reactions,
    });
  },

  reencryptNotesWithActiveKey: async (conversationId, previousRawKey) => {
    const all: MessageView[] = [];
    const seen = new Set<string>();
    let before: string | undefined;
    for (let page = 0; page < 200; page += 1) {
      const batch = await messengerApi.getMessages(conversationId, before);
      if (!batch || batch.length === 0) break;
      for (const message of batch) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        all.push(message);
      }
      if (batch.length < 50) break;
      const oldest = batch.reduce((a, b) =>
        Date.parse(a.sent_at) <= Date.parse(b.sent_at) ? a : b,
      );
      if (!oldest?.id || oldest.id === before) break;
      before = oldest.id;
    }

    let migrated = 0;
    let stillLocked = 0;
    for (const raw of all) {
      if (raw.is_deleted) continue;
      if (raw.content && raw.content.startsWith("e2enote1:")) {
        const activePlain = await decryptNote(raw.content, conversationId);
        if (activePlain === null) {
          const oldPlain = await decryptNoteWithRawKey(raw.content, conversationId, previousRawKey);
          if (oldPlain === null) {
            stillLocked += 1;
          } else {
            const nextWire = await encryptNote(oldPlain, conversationId);
            await messengerApi.editMessage(conversationId, raw.id, nextWire);
            migrated += 1;
          }
        }
      }
      if (raw.notes_meta) {
        const activeMeta = await decryptNotesMeta(raw.notes_meta, conversationId);
        if (!activeMeta) {
          const oldMeta = await decryptNotesMetaWithRawKey(
            raw.notes_meta,
            conversationId,
            previousRawKey,
          );
          if (oldMeta) {
            const nextMeta = await encryptNotesMeta(
              { pinned: oldMeta.pinned, reactions: oldMeta.reactions },
              conversationId,
            );
            await messengerApi.updateNotesMeta(conversationId, raw.id, nextMeta);
          }
        }
      }
    }

    if (get().selectedConversationId === conversationId) {
      await get().loadMessages(conversationId);
    }
    await get().loadConversations({ force: true });
    return { migrated, stillLocked };
  },

  // ── Notes pinned strip ────────────────────────────────────────────────
  // Pins live in the client-encrypted meta, so the server cannot list them. The
  // device keeps the ids; this hydrates the ones beyond the loaded page with a
  // single bounded request. Deleted/unpinned notes are pruned from the index.
  loadPinnedNotes: async (conversationId) => {
    const ids = readPinnedNoteIds(conversationId);
    if (ids.length === 0) {
      set({ pinnedNotes: [] });
      return;
    }

    const loadedPinned = new Set(
      get().selectedConversationId === conversationId
        ? get().messages.filter((m) => m.notesPinned && !m.is_deleted).map((m) => m.id)
        : [],
    );
    const missing = ids.filter((id) => !loadedPinned.has(id));
    if (missing.length === 0) {
      set({ pinnedNotes: [] });
      return;
    }

    try {
      const raw = await messengerApi.getMessagesByIds(conversationId, missing.slice(0, 50));
      const decrypted = await decryptNotesMessages(conversationId, raw);
      const view = decrypted.filter((m) => m.notesPinned && !m.is_deleted);
      // A pinned id the server no longer returns (or that reports pinned=false)
      // is stale — drop it from the device index for good.
      const fresh = new Set(view.map((m) => m.id));
      writePinnedNoteIds(
        conversationId,
        ids.filter((id) => !missing.includes(id) || fresh.has(id)),
      );
      if (get().selectedConversationId !== conversationId) return;
      set({ pinnedNotes: view });
    } catch {
      // Best-effort: the strip simply shows the pins already in the page.
    }
  },

  // ── Favorite → notes mirror (issue #509) ──────────────────────────────
  // These run in the BACKGROUND, from the feed/wall, where the messenger may
  // not be initialized and a different chat may be open. So they deliberately
  // avoid sendMessage's optimistic insert into `s.messages` (the selected
  // conversation) and never touch `me`.
  createFavoriteNote: async (content, meta) => {
    try {
      const convId = await get().ensureNotesConversation();
      if (!convId) return null;

      // Idempotency: if the notes chat is open and already shows this note
      // (e.g. a WS echo landed first), don't create a second one.
      if (get().selectedConversationId === convId && get().messages.some((m) => m.content === content)) {
        return null;
      }

      // Encrypting is a write, so this may mint the device key on first use —
      // intended for the first favorite note on a fresh device.
      const wireContent = await encryptNote(content, convId);
      const clientId = `fav_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const msg = await messengerApi.sendMessage(convId, wireContent, clientId);

      // Meta is separate from the body: a meta failure must not lose the note.
      try {
        const wireMeta = await encryptNotesMeta(meta, convId);
        await messengerApi.updateNotesMeta(convId, msg.id, wireMeta);
      } catch {
        // Note created without organization meta — leave it visible.
      }

      // Hash → id, so a later unfavorite is O(1) instead of a 200-page scan.
      rememberFavoriteNoteId(content, msg.id);
      if (meta.pinned) setNotePinnedLocally(convId, msg.id, true);
      set((s) => {
        // Only ever touch the OPEN conversation's list — never leak the note
        // into a different chat that happens to be selected.
        if (s.selectedConversationId !== convId) return s;
        if (s.messages.some((m) => m.id === msg.id || m.client_id === clientId)) return s;
        const optimistic: MessageView = {
          ...msg,
          content,
          notesPinned: Boolean(meta.pinned),
          notesReactions: meta.reactions ?? [],
          reactions: notesReactionsToChips(meta.reactions, get().me),
        };
        const messages = [...s.messages, optimistic].sort(
          (a, b) => new Date(a.sent_at).getTime() - new Date(b.sent_at).getTime(),
        );
        rememberLatestEventId(convId, messages);
        // Notes are device-encrypted — never persisted to IndexedDB.
        return { messages };
      });
      return msg.id;
    } catch {
      return null;
    }
  },

  deleteFavoriteNote: async (content) => {
    try {
      let convId = get().conversations.find((c) => c.is_notes)?.id ?? null;
      if (!convId) {
        // Discover the notes chat without creating it (POST /notes would).
        await get().loadConversations();
        convId = get().conversations.find((c) => c.is_notes)?.id ?? null;
      }
      if (!convId) return;

      // Fast path: the open notes chat already holds decrypted plaintext.
      let messageId: string | null = null;
      if (get().selectedConversationId === convId) {
        const hit = get().messages.find((m) => !m.is_deleted && m.content === content);
        if (hit) messageId = hit.id;
      }

      // O(1) path: the device remembered which note mirrored this favorite.
      if (!messageId) messageId = readFavoriteNoteId(content);
      // Fallback: a recently opened notes chat is already decrypted in memory.
      // Neither path walks history — the old one paged up to 200 times.
      if (!messageId) {
        const recent = readRecentMessages(get().me?.id ?? null, convId);
        const hit = recent?.find((m) => !m.is_deleted && m.content === content);
        if (hit) messageId = hit.id;
      }
      if (!messageId) return;

      await messengerApi.deleteMessage(convId, messageId);
      rememberDeletedMessage(messageId);
      forgetFavoriteNoteId(content);
      setNotePinnedLocally(convId, messageId, false);
      const ownerId = get().me?.id ?? null;
      set((s) => {
        const pinnedMessages = s.pinnedMessages.filter((m) => m.id !== messageId);
        const pinnedNotes = s.pinnedNotes.filter((m) => m.id !== messageId);
        if (s.selectedConversationId !== convId) {
          // Background delete: drop the in-memory warm snapshot so opening the
          // notes chat never paints the message again (the journal also keeps
          // the persisted cache filtered).
          evictRecentConversation(ownerId, convId);
          return { pinnedMessages, pinnedNotes };
        }
        const wasLast = s.messages[s.messages.length - 1]?.id === messageId;
        const messages = s.messages.filter((m) => m.id !== messageId);
        cacheCurrentMessages(ownerId, convId, messages);
        const conversations = wasLast
          ? s.conversations.map((c) =>
              c.id === convId ? { ...c, ...previewAfterRemoval(messages) } : c,
            )
          : s.conversations;
        return { messages, pinnedNotes, pinnedMessages, conversations };
      });
    } catch {
      // Best-effort — the unfavorite already succeeded.
    }
  },
  };
}
