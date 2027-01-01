import { useMessengerStore, queueMarkDelivered } from "@/stores/messengerStore";
import { attachmentPreviewLabel } from "@/components/messenger/voice";
import { messengerPlainPreview } from "@/components/messenger/messengerRichTextUtils";
import { wsService, type WebSocketMessage } from "@/services/websocket";
import { toast } from "sonner";

// ─── Messenger WebSocket — event handlers for chat-specific WS events ───────
// No connection management. Transport is handled by wsService + eventManager.
// This module only registers handlers that update the messenger store.

const TYPING_HEARTBEAT_MS = 3000;

type TypingState = {
  active: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

class MessengerWebSocket {
  private handlersUnsub: (() => void)[] = [];
  private initialized = false;
  private typingStates = new Map<string, TypingState>();

  connect(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.registerHandlers();
  }

  disconnect(): void {
    for (const unsub of this.handlersUnsub) unsub();
    this.handlersUnsub = [];
    for (const conversationId of [...this.typingStates.keys()]) this.stopTyping(conversationId);
    this.initialized = false;
  }

  sendTyping(conversationId: string, isTyping: boolean): void {
    if (!conversationId) return;
    const state = this.typingStates.get(conversationId) ?? { active: false, timer: null };

    if (!isTyping) {
      if (state.timer) clearTimeout(state.timer);
      this.typingStates.delete(conversationId);
      if (state.active) this.sendTypingEvent(conversationId, false);
      return;
    }

    if (!state.active) {
      state.active = true;
      this.sendTypingEvent(conversationId, true);
    }
    this.scheduleTypingHeartbeat(conversationId, state);
    this.typingStates.set(conversationId, state);
  }

  stopTyping(conversationId: string): void {
    this.sendTyping(conversationId, false);
  }

  private scheduleTypingHeartbeat(conversationId: string, state: TypingState): void {
    if (state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      if (!this.typingStates.has(conversationId) || !state.active) return;
      this.sendTypingEvent(conversationId, true);
      this.scheduleTypingHeartbeat(conversationId, state);
    }, TYPING_HEARTBEAT_MS);
  }

  private sendTypingEvent(conversationId: string, isTyping: boolean): void {
    wsService.sendRaw({
      type: "chat_typing",
      room: `chat_${conversationId}`,
      data: {
        is_typing: isTyping,
        conversation_id: conversationId,
      },
      timestamp: Date.now(),
    });
  }

  private registerHandlers(): void {
    if (this.handlersUnsub.length > 0) return;

    this.handlersUnsub.push(
      wsService.on("new_chat_message", (msg) => this.handleNewChatMessage(msg)),
      wsService.on("message_edited", (msg) => this.handleMessageEdited(msg)),
      wsService.on("message_notes_meta", (msg) => this.handleNotesMeta(msg)),
      wsService.on("message_deleted", (msg) => this.handleMessageDeleted(msg)),
      wsService.on("message_reaction", (msg) => this.handleMessageReaction(msg)),
      wsService.on("message_voice_listened", (msg) => this.handleVoiceListened(msg)),
      wsService.on("read_receipt", (msg) => this.handleReadReceipt(msg)),
      wsService.on("delivery_receipt", (msg) => this.handleDeliveryReceipt(msg)),
      wsService.on("conversation_updated", (msg) => this.handleConversationUpdated(msg)),
      wsService.on("member_left", () => this.handleGroupUpdated()),
      wsService.on("messenger_refresh", () => this.handleMessengerRefresh()),
      wsService.on("chat_typing", (msg) => this.handleTyping(msg)),
      wsService.on("group_updated", (msg) => this.handleGroupUpdated(msg)),
      wsService.on("bot_callback_answer", (msg) => this.handleBotCallbackAnswer(msg)),
      wsService.on("bot_message_draft", (msg) => this.handleBotDraft(msg)),
      wsService.on("bot_draft_cleared", (msg) => this.handleBotDraftCleared(msg)),
    );
  }

  private getMessageData(msg: WebSocketMessage): Record<string, unknown> | null {
    if (!msg.data) {
      console.warn(`[Messenger WS] Received ${msg.type} without data`, msg);
      return null;
    }
    return msg.data as Record<string, unknown>;
  }

  private handleNewChatMessage(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const store = useMessengerStore.getState();
    const isMine = store.me?.id === data.sender_user_id;

    const content = (data.content as string) ?? "";

    const message = {
      id: data.id as string,
      event_id: typeof data.event_id === "string" ? data.event_id : typeof data.event_id === "number" ? String(data.event_id) : undefined,
      conversation_id: data.conversation_id as string,
      sender_user_id: data.sender_user_id as string,
      sender_username: (data.sender_username as string) ?? "",
      parent_message_id: (data.parent_message_id as string) ?? null,
      ...(typeof data.type === "string" ? { type: data.type as import("@/components/messenger/types").MessageType } : {}),
      content,
      ...(data.payload && typeof data.payload === "object" ? { payload: data.payload as Record<string, unknown> } : {}),
      ...(data.enc && typeof data.enc === "object" ? { enc: data.enc as import("@/components/messenger/types").MessageEnc } : {}),
      is_edited: (data.is_edited as boolean) ?? false,
      is_deleted: (data.is_deleted as boolean) ?? false,
      edited_at: (data.edited_at as string) ?? null,
      sent_at: data.sent_at as string,
      client_id: (data.client_id as string) ?? "",
      localStatus: "sent" as const,
      ...(data.attachments ? { attachments: data.attachments as import("@/components/messenger/types").Attachment[] } : {}),
    };
    store.addMessage(message);
    // A real message from the bot supersedes its streaming draft.
    const activeDraft = store.botDrafts?.[data.conversation_id as string];
    if (activeDraft && activeDraft.senderUserId === data.sender_user_id) {
      store.clearBotDraft(data.conversation_id as string);
    }

    const conv = store.conversations?.find((c) => c.id === data.conversation_id);
    const isOpaque = Boolean(conv?.is_notes || conv?.encryption_mode === "e2e");
    if (isOpaque) {
      // Opaque payloads carry client ciphertext: never feed it into the list
      // preview (truncating it would break local decryption). The store's
      // loadConversations decrypts the full preview from the server, and the
      // optimistic send path already updates it with plaintext. A server-authored
      // gift marker is plaintext even in the notes chat, so it can update the
      // preview right away.
      const isGiftMarker = data.type === "gift" || content.startsWith("__GIFT__");
      store.updateConversationFromWs(data.conversation_id as string, {
        last_message_at: data.sent_at as string,
        last_message_sender_id: data.sender_user_id as string,
        ...(isGiftMarker ? { last_message_preview: content } : {}),
      }, !isMine);
    } else {
      // A message that carries only a voice note has blank content; the chat
      // list must say what it is instead of showing an empty line.
      const preview = data.type === "sticker"
        ? "Стикер"
        : content.trim()
          ? messengerPlainPreview(content, 80)
          : attachmentPreviewLabel(data.attachments as import("@/components/messenger/types").Attachment[] | undefined) ?? messengerPlainPreview(content, 80);
      store.updateConversationFromWs(data.conversation_id as string, {
        last_message_at: data.sent_at as string,
        last_message_preview: preview,
        last_message_sender_id: data.sender_user_id as string,
      }, !isMine);
    }

    if (!isMine) {
      // Delivered as soon as it lands on the device. Read marking is owned by
      // MessageList's visibility tracking (a message is read only while it is
      // actually on screen).
      queueMarkDelivered(data.conversation_id as string, data.id as string, data.sent_at as string | undefined);
    }
  }

  private handleMessageEdited(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const updates: Record<string, unknown> = {
      content: data.content as string,
      is_edited: true,
      edited_at: (data.edited_at as string) ?? new Date().toISOString(),
    };
    if (data.payload && typeof data.payload === "object") {
      updates.payload = data.payload;
    }
    if (Array.isArray(data.attachments)) {
      updates.attachments = data.attachments;
    }
    useMessengerStore.getState().updateMessage(data.id as string, updates);
  }

  private handleNotesMeta(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const meta = typeof data.notes_meta === "string" ? data.notes_meta : undefined;
    if (!meta) return;
    // The payload carries the client ciphertext; the store decrypts it.
    useMessengerStore.getState().updateMessage(data.id as string, { notes_meta: meta });
  }

  private handleMessageDeleted(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    useMessengerStore.getState().removeMessage(data.id as string);
  }

  private handleMessageReaction(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const emoji = data.emoji as string;
    const userId = data.user_id as string;
    const action = data.action === "remove" ? "remove" : "add";
    if (!emoji || !userId || !data.message_id) return;
    // A reaction is a delta, not a summary: every client folds it into its own
    // chips (and recomputes its own `mine`), so one broadcast serves everyone.
    useMessengerStore.getState().applyReactionEvent({
      message_id: data.message_id as string,
      conversation_id: data.conversation_id as string | undefined,
      emoji,
      user_id: userId,
      username: (data.username as string) ?? "",
      action,
    });
  }

  private handleVoiceListened(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const messageId = data.message_id as string;
    const userId = data.user_id as string;
    if (!messageId || !userId) return;
    useMessengerStore.getState().applyVoiceListenedEvent({ message_id: messageId, user_id: userId });
  }

  private handleReadReceipt(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const convId = data.conversation_id as string;
    const userId = data.user_id as string;
    const messageId = data.message_id as string;
    const readAt = typeof data.read_at === "string" ? data.read_at : undefined;
    if (convId) {
      const store = useMessengerStore.getState();
      if (typeof store.applyReadReceiptEvent === "function" && userId && messageId) {
        store.applyReadReceiptEvent({
          conversation_id: convId,
          user_id: userId,
          message_id: messageId,
          read_at: readAt,
        });
      } else {
        store.loadReceipts(convId);
      }
    }
  }

  private handleDeliveryReceipt(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const convId = data.conversation_id as string;
    const userId = data.user_id as string;
    const messageId = data.message_id as string;
    const deliveredAt = typeof data.delivered_at === "string" ? data.delivered_at : undefined;
    if (convId && userId && messageId) {
      useMessengerStore.getState().applyDeliveryReceiptEvent({
        conversation_id: convId,
        user_id: userId,
        message_id: messageId,
        delivered_at: deliveredAt,
      });
    }
  }

  private handleConversationUpdated(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const convId = data.conversation_id as string;
    if (!convId) return;
    const mode = data.encryption_mode as string | undefined;
    useMessengerStore.getState().applyConversationUpdatedEvent({
      conversation_id: convId,
      encryption_mode: mode,
      preview_changed: data.preview_changed === true,
      pins_changed: data.pins_changed === true,
    });
  }

  private handleMessengerRefresh(): void {
    // A relational change (block / unblock) that moves avatars, previews and
    // presence in one sweep. Refetch, then make every chat whose peer is now
    // hidden empty itself locally — the server already returns nothing for it.
    void useMessengerStore
      .getState()
      .loadConversations({ force: true })
      .then((conversations) => {
        const store = useMessengerStore.getState();
        for (const conversation of conversations) {
          // presence_hidden also covers privacy-hidden peers (hidden online /
          // anonymous) and the blocker's own side, where history is NOT erased.
          // Only a 1:1 chat whose preview was masked while history exists (and
          // which I did not block myself) is the erased side of a block.
          const erasedByPeer =
            conversation.presence_hidden &&
            !conversation.is_group &&
            !conversation.is_notes &&
            !conversation.blocked_by_me &&
            conversation.last_message_preview == null &&
            Boolean(conversation.last_message_at);
          if (erasedByPeer) {
            store.applyPeerBlocked(conversation.id);
          }
        }
        // The open chat must switch immediately in both directions: erased on
        // a block, real history restored on an unblock (the list refetch alone
        // never touches the message view).
        const selected = store.selectedConversationId;
        if (selected) void store.loadMessages(selected);
      })
      .catch(() => {
        // Best effort: the list keeps its previous state until the next load.
      });
  }

  private handleTyping(msg: WebSocketMessage): void {
    const d = this.getMessageData(msg);
    if (!d) return;
    useMessengerStore.getState().setTyping(
      d.user_id as string,
      (d.username as string) ?? "",
      (d.is_typing as boolean) ?? true,
      typeof d.conversation_id === "string" ? d.conversation_id : undefined,
    );
  }

  private handleBotDraft(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const conversationId = typeof data.conversation_id === "string" ? data.conversation_id : "";
    const draftId = typeof data.draft_id === "string" ? data.draft_id : String(data.draft_id ?? "");
    if (!conversationId || !draftId) return;
    useMessengerStore.getState().setBotDraft({
      conversationId,
      draftId,
      senderUserId: (data.sender_user_id as string) ?? "",
      senderUsername: (data.sender_username as string) ?? "bot",
      type: data.type === "rich" ? "rich" : "text",
      content: typeof data.content === "string" ? data.content : "",
      canStop: data.can_stop === true,
      replyToMessageId: typeof data.reply_to_message_id === "string" ? data.reply_to_message_id : null,
      updatedAt: typeof data.updated_at === "string" ? data.updated_at : new Date().toISOString(),
    });
  }

  private handleBotDraftCleared(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const conversationId = typeof data.conversation_id === "string" ? data.conversation_id : "";
    if (!conversationId) return;
    const draftId = typeof data.draft_id === "string" ? data.draft_id : undefined;
    useMessengerStore.getState().clearBotDraft(conversationId, draftId);
  }

  private handleBotCallbackAnswer(msg: WebSocketMessage): void {
    const data = this.getMessageData(msg);
    if (!data) return;
    const text = typeof data.text === "string" ? data.text.trim() : "";
    const rawUrl = typeof data.url === "string" ? data.url.trim() : "";
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : "";
    if (!text && !url) return;
    if (url) {
      const options = {
        action: {
          label: "Открыть",
          onClick: () => window.open(url, "_blank", "noopener,noreferrer"),
        },
      };
      if (data.show_alert === true) toast.error(text || "Открыть ссылку", options);
      else toast(text || "Открыть ссылку", options);
      return;
    }
    if (data.show_alert === true) toast.error(text);
    else toast(text);
  }

  private handleGroupUpdated(_msg?: WebSocketMessage): void {
    // Reload conversations to pick up group changes. Forced: this is an
    // explicit server event about a user-visible change, not a periodic sync.
    // Concurrent bursts still collapse on the in-flight request.
    void useMessengerStore.getState().loadConversations({ force: true });
  }
}

export const messengerWs = new MessengerWebSocket();
