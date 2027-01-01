// ─── Messenger types — clean, minimal, precise ──────────────────────────

export type ProfileSummary = {
  id: string;
  username: string;
  avatar_url: string | null;
  account_number: number | null;
  is_online: boolean | null;
  last_seen_at: string | null;
};

export type BotCommand = {
  command: string;
  description: string;
  /** True: insert "/command " and wait for arguments. False: send immediately. */
  takes_args?: boolean;
};

export type BotWebAppInfo = { url: string };

export type BotMenuButton =
  | { type: "default" }
  | { type: "commands"; text?: string }
  | { type: "web_app"; text: string; web_app: BotWebAppInfo };

export type ConversationBotInfo = {
  is_bot: boolean;
  username?: string;
  display_name?: string;
  description?: string;
  commands: BotCommand[];
  menu_button?: BotMenuButton;
};

export type BotInlineButton = {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: BotWebAppInfo;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
  drops_payment_id?: string;
  copy_text?: string;
  style?: string;
  disabled?: boolean;
};

export type BotReplyButton = {
  text: string;
  request_user?: {
    request_id?: string;
    is_bot?: boolean;
  };
  web_app?: BotWebAppInfo;
};

export type BotReplyMarkup = {
  inline_keyboard?: BotInlineButton[][];
  reply_keyboard?: BotReplyButton[][];
  resize_keyboard?: boolean;
  one_time_keyboard?: boolean;
  remove_keyboard?: boolean;
  force_reply?: boolean;
  input_field_placeholder?: string;
  selective?: boolean;
};

export type BotDraft = {
  conversationId: string;
  draftId: string;
  senderUserId: string;
  senderUsername: string;
  type: "text" | "rich";
  content: string;
  canStop: boolean;
  replyToMessageId?: string | null;
  updatedAt: string;
};

export type SharedUser = {
  id: string;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
};

export type UsersShared = {
  request_id?: string;
  users: SharedUser[];
};

export type InlineQueryResult = {
  id: string;
  type: "article" | "rich" | "photo" | "video" | "document" | "sticker";
  title: string;
  description?: string;
  thumb_url?: string;
  input_message_content?: { message_text?: string; parse_mode?: "HTML"; rich_message?: unknown };
  reply_markup?: BotReplyMarkup;
  photo_url?: string;
  video_url?: string;
  document_url?: string;
  sticker?: string;
  caption?: string;
};

export type InlineQueryResponse = {
  inline_query_id: string;
  results: InlineQueryResult[];
  next_offset: string;
  cache_time: number;
  is_personal: boolean;
  switch_pm_text?: string;
  switch_pm_parameter?: string;
  bot_user_id?: string;
  bot_username?: string;
};

export type ConversationView = {
  id: string;
  last_message_at: string | null;
  last_message_preview: string | null;
  last_message_sender_id: string | null;
  pinned_message_id: string | null;
  updated_at: string;
  unread_count: number;
  /**
   * MY read line (`chat_members.last_read_at`) as the server knows it. The
   * boundary of "unread": everything newer than this is unread. Local reading
   * advances it faster (see `queueMarkRead`), so consumers take the later of the
   * two.
   */
  last_read_at?: string | null;
  is_muted: boolean;
  /** Pinned in the caller's chat list (max 3 per user). Pinned chats sort above unpinned. */
  is_pinned?: boolean;
  /** When the chat was pinned (RFC3339); newer pins sort above older pinned chats. */
  pinned_at?: string | null;
  /** The viewer blocked the peer (1:1 only). Drives the unblock panel instead
   *  of the composer; the blocked side never receives this flag. */
  blocked_by_me?: boolean;
  /** A block exists between the pair (either direction): presence is hidden
   *  and live online deltas must be ignored for this chat. */
  presence_hidden?: boolean;
  // 1:1 fields (null for groups)
  other_user_id: string | null;
  other_username: string | null;
  other_display_name?: string | null;
  other_nickname_emoji_id?: string | null;
  other_avatar_url: string | null;
  other_account_number: number | null;
  other_is_online: boolean | null;
  other_last_seen_at: string | null;
  /** The peer's read line (their chat_members.last_read_at) — real read
   *  status for the list: ≥ last_message_at means my last message was read. */
  other_last_read_at?: string | null;
  other_last_delivered_at?: string | null;
  /** 1:1 peer is an active bot; menu_button may contain a web_app entry point. */
  other_is_bot?: boolean;
  other_menu_button?: BotMenuButton | null;
  // Group fields
  is_group: boolean;
  group_name: string | null;
  group_avatar_url: string | null;
  member_count: number;
  /** Encryption mode: "server" (default) or "e2e" (opaque client ciphertext). */
  encryption_mode?: "server" | "e2e";
  // Personal notes self-chat (client-side E2E encrypted content)
  is_notes?: boolean;
};

/** One person behind a reaction chip. */
export type ReactionUser = {
  id: string;
  username: string;
};

/**
 * One chip under a message: an emoji, how many people chose it, whether the
 * viewer is one of them, and who they are (for the "who reacted" affordance).
 */
export type ReactionSummary = {
  emoji: string;
  count: number;
  mine: boolean;
  users: ReactionUser[];
  /** When the viewer chose this emoji (RFC3339) — the cap evicts by it. */
  mineAt?: string;
};

export type MessageType = "text" | "media" | "voice" | "gift" | "share" | "system" | "sticker" | "rich" | "web_app_data";

/** Canonical sticker snapshot stored on a sticker message payload. */
export type StickerMessagePayload = {
  sticker_id: string;
  pack_id?: string;
  image_url: string;
  name?: string;
  is_animated?: boolean;
};

export type MessageEnc = {
  v: number;
  alg?: string;
};

export type MessageView = {
  id: string;
  /** Monotonic PostgreSQL BIGINT cursor serialized as a decimal string. */
  event_id?: string;
  conversation_id: string;
  sender_user_id: string;
  sender_username?: string;
  parent_message_id: string | null;
  type?: MessageType;
  content: string;
  payload?: Record<string, unknown> | null;
  /** Client E2E envelope version (v>=1 means opaque `e2e1:` ciphertext). */
  enc?: MessageEnc | null;
  is_edited: boolean;
  is_deleted: boolean;
  edited_at: string | null;
  sent_at: string;
  client_id: string;
  attachments?: Attachment[];
  /** Reaction chips, ordered by popularity (see `reactions.ts`). */
  reactions?: ReactionSummary[];
  /**
   * Who has played this voice note (server-backed, per user). The dot is a fact
   * about a person: an incoming note is unheard until I play it, my own until
   * the peer does.
   */
  voiceListenedBy?: string[];
  // Notes self-chat: client-side E2E-encrypted metadata (pin / reaction tags).
  // notes_meta is the wire ciphertext; notesPinned/notesReactions are the
  // decrypted values the store exposes to the UI. Reactions are mirror images
  // of notesReactions so the shared reaction bar/chips UI works unchanged.
  notes_meta?: string | null;
  notesPinned?: boolean;
  notesReactions?: string[];
  // Client-side state
  localStatus?: "sending" | "sent" | "failed";
  /**
   * The delete exit is playing: the row is still mounted (so the bubble can
   * crumble and the list can close the gap smoothly) but it is already gone
   * from every other read — the store drops it when the animation ends.
   * See `core/deleteAnimation.ts`.
   */
  deleting?: boolean;
};

export type Attachment = {
  id?: string;
  url: string;
  type: "image" | "video" | "audio" | "file";
  name: string;
  size: number;
  mime: string;
  /** JSON metadata: width, height, preview_key, thumb_hash (and lqip for legacy). */
  meta?: string | null;
  sort_order?: number;
  /**
   * Local `blob:` URL of a file that has not been uploaded yet. The optimistic
   * bubble paints it immediately instead of fetching from storage; it is never
   * sent to the server and disappears when the real attachment replaces it.
   */
  localPreviewUrl?: string | null;
  /**
   * 0–100 upload progress of this file while the optimistic bubble is in
   * flight. `undefined` means "not uploading" (a server attachment or a failed
   * one) and hides the progress ring.
   */
  uploadProgress?: number;
};

/** One entry of the caller's direct-message block list (blocker-only view). */
export type BlockedUser = {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
  blocked_at: string;
};

/** In-flight upload shown as a progress chip in the composer. */
export type UploadingFile = {
  id: string;
  name: string;
  percent: number;
  type: Attachment["type"];
};

export type ReceiptRow = {
  message_id: string;
  user_id: string;
  delivered_at: string | null;
  read_at: string | null;
};

export type TypingUser = {
  user_id: string;
  username: string;
  is_typing: boolean;
  timestamp: number;
  conversation_id?: string | null;
};

export type GroupMember = {
  user_id: string;
  username: string;
  display_name: string | null;
  nickname_emoji_id?: string | null;
  avatar_url: string | null;
  role: string;
  joined_at: string;
  is_online: boolean | null;
  last_seen_at: string | null;
};

export type WsEvent =
  | { type: "new_chat_message"; data: MessageView }
  | { type: "message_edited"; data: { id: string; content: string; edited_at: string } }
  | { type: "message_notes_meta"; data: { id: string; conversation_id: string; notes_meta: string } }
  | { type: "message_deleted"; data: { id: string } }
  | { type: "read_receipt"; data: { message_id: string; user_id: string } }
  | { type: "chat_typing"; data: { user_id: string; username: string; is_typing: boolean } }
  | { type: "connected"; data: { user_id: string } }
  | { type: "user_online"; data: { user_id: string; username: string } }
  | { type: "user_offline"; data: { user_id: string; username: string } };
