export interface BotUser {
  id: string;
  is_bot: boolean;
  username: string;
  first_name?: string;
  description?: string;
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

export interface Message {
  message_id: string;
  conversation_id?: string;
  date: number;
  chat: Chat;
  from: User;
  text?: string;
  type?: string;
  reply_to_message_id?: string;
  edited_at?: string;
  reply_markup?: ReplyMarkup;
}

export interface MessageDeleted {
  message_id: string;
  conversation_id: string;
  chat: Chat;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
}

export interface ReplyKeyboardButton {
  text: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface ReplyKeyboardMarkup {
  reply_keyboard?: ReplyKeyboardButton[][];
  resize_keyboard?: boolean;
  one_time_keyboard?: boolean;
  remove_keyboard?: boolean;
}

export type ReplyMarkup = InlineKeyboardMarkup | ReplyKeyboardMarkup;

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
  reply_markup?: ReplyMarkup;
}

export type InlineQueryResult = InlineQueryResultArticle;

export interface AnswerInlineQueryParams {
  inline_query_id: string;
  results: InlineQueryResult[];
  cache_time?: number;
  is_personal?: boolean;
  next_offset?: string;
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
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface SendDocumentParams {
  chat_id: string;
  document: MediaInput;
  caption?: string;
  parse_mode?: "HTML";
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface SendVideoParams {
  chat_id: string;
  video: MediaInput;
  caption?: string;
  parse_mode?: "HTML";
  reply_to_message_id?: string;
  reply_markup?: ReplyMarkup;
  client_id?: string;
}

export interface SendMessageParams {
  chat_id: string;
  text: string;
  parse_mode?: "HTML";
  reply_to_message_id?: string;
  client_id?: string;
  reply_markup?: ReplyMarkup;
}

export interface EditMessageTextParams {
  chat_id: string;
  message_id: string;
  text: string;
  parse_mode?: "HTML";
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
  reply_markup?: InlineKeyboardMarkup;
}

export interface InputMedia {
  type: "photo" | "video" | "document";
  media: MediaInput;
  caption?: string;
  parse_mode?: "HTML";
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

export interface SendChatActionParams {
  chat_id: string;
  action: "typing";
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

export type BotUpdateType = "message" | "edited_message" | "message_deleted" | "my_chat_member" | "callback_query" | "inline_query" | "chosen_inline_result";
