export interface BotUser {
  id: string;
  is_bot: boolean;
  username: string;
  first_name?: string;
  description?: string;
  api_version?: string;
  can_join_groups?: boolean;
  can_read_all_group_messages?: boolean;
  supports_inline_queries?: boolean;
}

export interface User {
  id: string;
  is_bot: boolean;
  username?: string;
  first_name?: string;
}

export interface Chat {
  id: string;
  type: "private";
  user?: User;
}

export interface MessageAttachment {
  file_id: string;
  type: string;
  name: string;
  size: number;
  mime: string;
}

export interface MessageEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
  /** Custom emoji id; set on `custom_emoji` entities (the token stays in text). */
  id?: string;
}

/** Compact sticker snapshot attached to a `type: "sticker"` message. */
export interface Sticker {
  id: string;
  pack_id: string;
  name: string;
  url?: string;
  animated: boolean;
}

export interface RichMessageDocument {
  v?: number;
  blocks: RichMessageBlock[];
}

export interface UsersShared {
  request_id?: string;
  users: User[];
}

export interface WebAppInfo {
  /** HTTPS URL (localhost HTTP is allowed in dev). */
  url: string;
}

/** Service message payload sent by a Web App via Telegram.WebApp.sendData. */
export interface WebAppData {
  data: string;
  button_text: string;
}

export interface Message {
  message_id: string;
  conversation_id?: string;
  date: number;
  chat: Chat;
  from: User;
  text?: string;
  caption?: string;
  type?: string;
  entities?: MessageEntity[];
  sticker?: Sticker;
  attachments?: MessageAttachment[];
  reply_to_message_id?: string;
  reply_to_message?: Message;
  edited_at?: string;
  reply_markup?: ReplyMarkup;
  /** Canonical rich-message document (present on `type: "rich"` messages). */
  rich_message?: RichMessageDocument;
  /** Result of a reply-keyboard `request_user` button. */
  users_shared?: UsersShared;
  /** Present on a `web_app_data` service message sent by a Web App. */
  web_app_data?: WebAppData;
  photo?: Array<{ file_id: string; file_unique_id?: string; width?: number; height?: number; file_size?: number; mime_type?: string }>;
  video?: { file_id: string; file_unique_id?: string; width?: number; height?: number; duration?: number; file_name?: string; mime_type?: string; file_size?: number };
  document?: { file_id: string; file_unique_id?: string; file_name?: string; mime_type?: string; file_size?: number };
  audio?: { file_id: string; file_unique_id?: string; duration?: number; file_name?: string; mime_type?: string; file_size?: number };
  voice?: { file_id: string; file_unique_id?: string; duration?: number; mime_type?: string; file_size?: number };
}

export interface MessageReactionUpdate {
  chat: Chat;
  message_id: string;
  user: User;
  date: number;
  old_reaction: Array<{ type: string; emoji?: string }>;
  new_reaction: Array<{ type: string; emoji?: string }>;
}

export interface ChatMember {
  user: User;
  status: string;
}

export interface MyChatMemberUpdate {
  chat: Chat;
  from: User;
  date: number;
  old_chat_member: ChatMember;
  new_chat_member: ChatMember;
}

export interface MessageDeleted {
  message_id: string;
  conversation_id: string;
  chat: Chat;
}

export interface MessageGenerationStopped {
  chat: Chat;
  user: User;
  draft_id: string;
  date: number;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  /** http(s) URL or a Gomo6 deep-link path starting with `/`. */
  url?: string;
  /** Opens an interactive Web App (Mini App) in the bot chat. */
  web_app?: WebAppInfo;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
  /** Opens the user's drops payment confirmation sheet for this payment request. */
  drops_payment_id?: string;
  /** Copies the text to the user's clipboard. */
  copy_text?: string;
  /** Visual style: primary | success | danger | link. */
  style?: "primary" | "success" | "danger" | "link";
  /** Renders the button inactive. */
  disabled?: boolean;
}

export interface ReplyKeyboardButton {
  text: string;
  /** Opens the in-app user picker; the message arrives with `users_shared`. */
  request_user?: {
    request_id?: string;
    is_bot?: boolean;
  };
  /** Opens an interactive Web App (Mini App). */
  web_app?: WebAppInfo;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface ReplyKeyboardMarkup {
  reply_keyboard?: ReplyKeyboardButton[][];
  resize_keyboard?: boolean;
  one_time_keyboard?: boolean;
  remove_keyboard?: boolean;
  input_field_placeholder?: string;
  selective?: boolean;
}

export interface ForceReplyMarkup {
  force_reply: true;
  input_field_placeholder?: string;
  selective?: boolean;
}

export type ReplyMarkup = InlineKeyboardMarkup | ReplyKeyboardMarkup | ForceReplyMarkup;

export interface InlineQuery {
  id: string;
  from: User;
  query: string;
  offset: string;
}

export interface InlineQueryResultArticle {
  type: "article";
  id: string;
  title: string;
  description?: string;
  thumb_url?: string;
  input_message_content: {
    message_text: string;
    parse_mode?: "HTML";
  };
  reply_markup?: InlineKeyboardMarkup;
}

export interface InlineQueryResultRich {
  type: "rich";
  id: string;
  title: string;
  description?: string;
  thumb_url?: string;
  input_message_content: {
    rich_message: InputRichMessage;
  };
  reply_markup?: InlineKeyboardMarkup;
}

export interface InlineQueryResultPhoto {
  type: "photo";
  id: string;
  title?: string;
  description?: string;
  thumb_url?: string;
  photo_url: string;
  caption?: string;
  parse_mode?: "HTML";
  reply_markup?: InlineKeyboardMarkup;
}

export interface InlineQueryResultVideo {
  type: "video";
  id: string;
  title?: string;
  description?: string;
  thumb_url?: string;
  video_url: string;
  caption?: string;
  parse_mode?: "HTML";
  reply_markup?: InlineKeyboardMarkup;
}

export interface InlineQueryResultDocument {
  type: "document";
  id: string;
  title?: string;
  description?: string;
  thumb_url?: string;
  document_url: string;
  caption?: string;
  parse_mode?: "HTML";
  reply_markup?: InlineKeyboardMarkup;
}

export interface InlineQueryResultSticker {
  type: "sticker";
  id: string;
  title?: string;
  description?: string;
  thumb_url?: string;
  sticker: string;
  reply_markup?: InlineKeyboardMarkup;
}

export type InlineQueryResult =
  | InlineQueryResultArticle
  | InlineQueryResultRich
  | InlineQueryResultPhoto
  | InlineQueryResultVideo
  | InlineQueryResultDocument
  | InlineQueryResultSticker;

export interface BotDropsPayment {
  id: string;
  bot_id?: string;
  chat_id: string;
  user_id: string;
  amount: number;
  currency: string;
  description: string;
  payload?: unknown;
  status: "pending" | "paid" | "declined" | "expired" | "cancelled" | string;
  expires_at: string;
  created_at: string;
  resolved_at?: string | null;
  bot_username?: string;
  bot_display_name?: string;
  bot_avatar_url?: string;
}

export interface BotDropsPayout {
  id: string;
  chat_id: string;
  user_id: string;
  amount: number;
  currency: string;
  description: string;
  balance_after: number;
  created_at: string;
}

export interface CreateDropsPaymentParams {
  chat_id: string;
  amount: number;
  description?: string;
  payload?: unknown;
  idempotency_key?: string;
  expires_in?: number;
}

export interface TransferDropsParams {
  chat_id: string;
  amount: number;
  description?: string;
  idempotency_key: string;
}

export interface AnswerInlineQueryParams {
  inline_query_id: string;
  results: InlineQueryResult[];
  cache_time?: number;
  is_personal?: boolean;
  next_offset?: string;
  /** Button text shown under the inline results to open the bot chat. */
  switch_pm_text?: string;
  switch_pm_parameter?: string;
}

export interface ChosenInlineResult {
  result_id: string;
  from: User;
  query: string;
  message_id?: string;
  conversation_id?: string;
}

export interface CallbackQuery {
  id: string;
  from: User;
  message?: Message;
  chat_instance: string;
  data?: string;
}

export interface Update {
  update_id: number;
  message?: Message;
  edited_message?: Message;
  message_deleted?: MessageDeleted;
  callback_query?: CallbackQuery;
  inline_query?: InlineQuery;
  chosen_inline_result?: ChosenInlineResult;
  message_reaction?: MessageReactionUpdate;
  my_chat_member?: MyChatMemberUpdate;
  message_generation_stopped?: MessageGenerationStopped;
  drops_payment?: BotDropsPayment;
  [key: string]: unknown;
}

export interface GetUpdatesParams {
  offset?: number;
  limit?: number;
  timeout?: number;
  allowed_updates?: string[];
}

export type MediaInput = string | Blob;

export interface SendPhotoParams {
  chat_id: string;
  photo: MediaInput;
  caption?: string;
  parse_mode?: "HTML";
  caption_entities?: MessageEntity[];
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface SendDocumentParams {
  chat_id: string;
  document: MediaInput;
  caption?: string;
  parse_mode?: "HTML";
  caption_entities?: MessageEntity[];
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface SendVideoParams {
  chat_id: string;
  video: MediaInput;
  caption?: string;
  parse_mode?: "HTML";
  caption_entities?: MessageEntity[];
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface SendMessageParams {
  chat_id: string;
  text: string;
  parse_mode?: "HTML";
  /** Compact entities (custom_emoji, bold, italic, underline, strikethrough, spoiler, text_link); mutually exclusive with parse_mode. */
  entities?: MessageEntity[];
  reply_to_message_id?: string;
  client_id?: string;
  reply_markup?: ReplyMarkup;
}

export interface RichMessageListItem {
  text: string;
  checked?: boolean;
}

export interface RichMessageImage {
  url: string;
  caption?: string;
  credit?: string;
}

export interface RichMessageButton {
  text: string;
  url?: string;
  web_app?: WebAppInfo;
  callback_data?: string;
  drops_payment_id?: string;
  copy_text?: string;
  switch_inline_query?: string;
  style?: "primary" | "success" | "danger" | "link";
  disabled?: boolean;
}

export type RichMessageBlock =
  | { type: "heading"; level?: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered?: boolean; items: RichMessageListItem[] }
  | { type: "quote"; text: string; author?: string }
  | { type: "code"; language?: string; text: string }
  | { type: "thinking"; text?: string }
  | { type: "divider" }
  | { type: "image"; url: string; caption?: string; credit?: string }
  | { type: "gallery"; images: RichMessageImage[] }
  | { type: "document"; url: string; name?: string; mime?: string; size?: number; caption?: string; credit?: string }
  | { type: "table"; header?: string[]; rows?: string[][] }
  | { type: "buttons"; align?: "left" | "center" | "right"; buttons: RichMessageButton[] };

/** One media item of InputRichMessage.media, referenced from blocks/markdown/html
 * as `g6://photo?id=<id>`, `g6://video?id=<id>` or `g6://document?id=<id>`. */
export interface InputRichMessageMedia {
  id?: string;
  type?: "photo" | "video" | "document";
  /** URL, file_id or Blob (sent as attach://rich_media_<n>). */
  media: MediaInput;
  name?: string;
  mime?: string;
}

/**
 * Input for `sendRichMessage`: exactly one of `markdown`, `html` or `blocks`.
 * Inline text supports messenger wire marks (`**bold**`, `_italic_`,
 * `~~strike~~`, `==mark==`, `||spoiler||`, `` `code` ``, `[text](https://…)`)
 * and custom emojis `![👍](g6://emoji?id=<uuid>)` / `[e:<uuid>]`.
 */
export interface InputRichMessage {
  markdown?: string;
  html?: string;
  /** Either a block array or a canonical `{ v, blocks }` document. */
  blocks?: RichMessageBlock[] | RichMessageDocument;
  media?: InputRichMessageMedia[];
}

export interface SendRichMessageParams {
  chat_id: string;
  rich_message: InputRichMessage;
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface SendMessageDraftParams {
  chat_id: string;
  /** Stable draft id for this streaming session. */
  draft_id: string;
  text?: string;
  parse_mode?: "HTML";
  entities?: MessageEntity[];
  /** Show a Stop button; tapping it delivers `message_generation_stopped`. */
  can_stop?: boolean;
  /** Optional reply target shown on the draft bubble from the first frame. */
  reply_to_message_id?: string;
}

export interface SendRichMessageDraftParams {
  chat_id: string;
  draft_id: string;
  rich_message: InputRichMessage;
  can_stop?: boolean;
  /** Optional reply target shown on the draft bubble from the first frame. */
  reply_to_message_id?: string;
}

export interface SendStickerParams {
  chat_id: string;
  /** Sticker UUID from the catalog or a received message.sticker.id. */
  sticker: string;
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface EditMessageTextParams {
  chat_id: string;
  message_id: string;
  /** Omit when passing `rich_message`. */
  text?: string;
  parse_mode?: "HTML";
  entities?: MessageEntity[];
  /** Replaces the content of a rich message in place. */
  rich_message?: InputRichMessage;
  reply_markup?: InlineKeyboardMarkup;
}

export interface EditMessageReplyMarkupParams {
  chat_id: string;
  message_id: string;
  reply_markup?: InlineKeyboardMarkup;
}

export interface EditMessageCaptionParams {
  chat_id: string;
  message_id: string;
  caption?: string;
  parse_mode?: "HTML";
  caption_entities?: MessageEntity[];
  reply_markup?: InlineKeyboardMarkup;
}

export interface InputMedia {
  type: "photo" | "video" | "document";
  media: MediaInput;
  caption?: string;
  parse_mode?: "HTML";
  caption_entities?: MessageEntity[];
}

export interface SendMediaGroupParams {
  chat_id: string;
  /** 2..10 album items; returned as one album message with attachments[]. */
  media: InputMedia[];
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface EditMessageMediaParams {
  chat_id: string;
  message_id: string;
  media: InputMedia;
  reply_markup?: InlineKeyboardMarkup;
}

export interface File {
  file_id: string;
  file_unique_id: string;
  size: number;
  mime?: string;
  name?: string;
  type?: string;
  file_path: string;
}

export interface GetFileParams {
  file_id: string;
}

export interface ForwardMessageParams {
  chat_id: string;
  from_chat_id: string;
  message_id: string;
}

export interface CopyMessageParams {
  chat_id: string;
  from_chat_id: string;
  message_id: string;
  reply_markup?: InlineKeyboardMarkup;
}

export interface DeleteMessageParams {
  chat_id: string;
  message_id: string;
}

export interface DeleteMessagesParams {
  chat_id: string;
  message_ids: string[];
}

export type ChatAction =
  | "typing" | "upload_photo" | "record_video" | "upload_video"
  | "record_voice" | "upload_voice" | "upload_document"
  | "choose_sticker" | "find_location" | "record_video_note" | "upload_video_note";

export interface SendChatActionParams {
  chat_id: string;
  action: ChatAction;
}

export interface SetMyNameParams {
  name?: string;
}

export interface SetMyDescriptionParams {
  description?: string;
}

export interface SetMyShortDescriptionParams {
  short_description?: string;
}

export interface MenuButtonDefault {
  type: "default";
}

export interface MenuButtonCommands {
  type: "commands";
  text?: string;
}

export interface MenuButtonWebApp {
  type: "web_app";
  text: string;
  web_app: WebAppInfo;
}

export type MenuButton = MenuButtonDefault | MenuButtonCommands | MenuButtonWebApp;

export interface SetChatMenuButtonParams {
  chat_id?: string;
  menu_button?: MenuButton;
}

export interface SetMyProfilePhotoParams {
  photo: MediaInput;
}

export interface SetMyBalanceVisibilityParams {
  /** Show the bot's drops balance in its profile and chat card. */
  show_drops_balance: boolean;
}

export interface GetChatParams {
  chat_id: string;
}

export interface SetWebhookParams {
  url: string;
  secret_token?: string;
  allowed_updates?: string[];
  drop_pending_updates?: boolean;
}

export interface DeleteWebhookParams {
  drop_pending_updates?: boolean;
}

export interface WebhookInfo {
  url: string;
  has_custom_certificate: boolean;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  last_delivery_date?: number;
  allowed_updates: string[];
}

export interface BotCommand {
  command: string;
  description: string;
  /** True: insert "/command " for arguments. False/omitted: send immediately. */
  takes_args?: boolean;
}

export interface AnswerCallbackQueryParams {
  callback_query_id: string;
  text?: string;
  show_alert?: boolean;
  url?: string;
}

export interface SetMyCommandsParams {
  commands: BotCommand[];
}

export type BotUpdateType = "message" | "edited_message" | "message_deleted" | "my_chat_member" | "callback_query" | "inline_query" | "chosen_inline_result" | "message_reaction" | "drops_payment" | "message_generation_stopped";
