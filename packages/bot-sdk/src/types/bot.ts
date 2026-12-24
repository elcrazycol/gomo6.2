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
}

export interface MessageDeleted {
  message_id: string;
  conversation_id: string;
  chat: Chat;
}

export interface Update {
  update_id: number;
  message?: Message;
  edited_message?: Message;
  message_deleted?: MessageDeleted;
  callback_query?: unknown;
  [key: string]: unknown;
}

export interface GetUpdatesParams {
  offset?: number;
  limit?: number;
  timeout?: number;
  allowed_updates?: string[];
}

export interface SendMessageParams {
  chat_id: string;
  text: string;
  parse_mode?: "HTML";
  reply_to_message_id?: string;
  client_id?: string;
}

export interface EditMessageTextParams {
  chat_id: string;
  message_id: string;
  text: string;
  parse_mode?: "HTML";
}

export interface DeleteMessageParams {
  chat_id: string;
  message_id: string;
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

export interface SetMyCommandsParams {
  commands: BotCommand[];
}

export type BotUpdateType = "message" | "edited_message" | "message_deleted" | "my_chat_member";
