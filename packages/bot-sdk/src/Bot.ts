import type {
  AnswerCallbackQueryParams,
  AnswerInlineQueryParams,
  BotCommand,
  BotUser,
  CallbackQuery,
  Chat,
  ChosenInlineResult,
  InlineQuery,
  InlineQueryResult,
  DeleteMessageParams,
  DeleteMessagesParams,
  ForwardMessageParams,
  CopyMessageParams,
  DeleteWebhookParams,
  EditMessageTextParams,
  EditMessageReplyMarkupParams,
  EditMessageCaptionParams,
  EditMessageMediaParams,
  InputMedia,
  File,
  GetFileParams,
  SetMyNameParams,
  SetMyDescriptionParams,
  SetMyShortDescriptionParams,
  SetMyBalanceVisibilityParams,
  MenuButton,
  SetChatMenuButtonParams,
  SetMyProfilePhotoParams,
  BotDropsPayment,
  BotDropsPayout,
  CreateDropsPaymentParams,
  TransferDropsParams,
  MessageReactionUpdate,
  MyChatMemberUpdate,
  MessageGenerationStopped,
  SendMessageDraftParams,
  SendRichMessageDraftParams,
  InputRichMessage as InputRichMessageType,
  ChatAction,
  ReplyMarkup,
  GetChatParams,
  GetUpdatesParams,
  MediaInput,
  SendDocumentParams,
  SendPhotoParams,
  SendVideoParams,
  SendStickerParams,
  SendRichMessageParams,
  InputRichMessage,
  SendMediaGroupParams,
  Message,
  MessageDeleted,
  Sticker,
  SendChatActionParams,
  SendMessageParams,
  SetMyCommandsParams,
  SetWebhookParams,
  Update,
  User,
  WebhookInfo,
  WebAppData,
} from "./types/bot.js";

export class BotApiError extends Error {
  readonly errorCode: number;

  constructor(errorCode: number, description: string) {
    super(description);
    this.name = "BotApiError";
    this.errorCode = errorCode;
  }
}

export interface BotOptions {
  token: string;
  /** Base origin, e.g. https://gomo6.wtf or http://localhost:8080 */
  baseUrl?: string;
  /** Optional fetch implementation (for tests / non-Node runtimes). */
  fetch?: typeof fetch;
}

export interface MessageContextOptions {
  parse_mode?: "HTML";
  reply_to_message_id?: string;
  client_id?: string;
  reply_markup?: ReplyMarkup;
}

export class MessageContext {
  readonly update: Update;
  readonly message: Message;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, message: Message) {
    this.bot = bot;
    this.update = update;
    this.message = message;
  }

  get text(): string {
    return this.message.text ?? this.message.caption ?? "";
  }

  get caption(): string {
    return this.message.caption ?? "";
  }

  get attachments(): NonNullable<Message["attachments"]> {
    return this.message.attachments ?? [];
  }

  /** Sticker snapshot for `type: "sticker"` messages. */
  get sticker(): Sticker | undefined {
    return this.message.sticker;
  }

  /** Canonical rich-message document (for `type: "rich"` messages). */
  get richMessage() {
    return this.message.rich_message;
  }

  /** Result of a reply-keyboard `request_user` button. */
  get usersShared() {
    return this.message.users_shared;
  }

  /** Data sent by a Web App (present on `web_app_data` service messages). */
  get webAppData(): WebAppData | undefined {
    return this.message.web_app_data;
  }

  get chatId(): string {
    return this.message.chat.id;
  }

  get conversationId(): string {
    return this.message.conversation_id ?? this.message.chat.id;
  }

  get from(): User {
    return this.message.from;
  }

  get messageId(): string {
    return this.message.message_id;
  }

  get command(): string | null {
    const parsed = parseCommand(this.text);
    return parsed?.command ?? null;
  }

  get args(): string {
    return parseCommand(this.text)?.args ?? "";
  }

  async reply(text: string, options: MessageContextOptions = {}): Promise<Message> {
    return this.bot.sendMessage({
      chat_id: this.chatId,
      text,
      parse_mode: options.parse_mode,
      reply_to_message_id: options.reply_to_message_id ?? this.message.message_id,
      client_id: options.client_id,
      reply_markup: options.reply_markup,
    });
  }

  async send(text: string, options: MessageContextOptions = {}): Promise<Message> {
    return this.bot.sendMessage({
      chat_id: this.chatId,
      text,
      parse_mode: options.parse_mode,
      reply_to_message_id: options.reply_to_message_id,
      client_id: options.client_id,
      reply_markup: options.reply_markup,
    });
  }

  async replyWithPhoto(photo: MediaInput, options: MessageContextOptions & { caption?: string } = {}): Promise<Message> {
    return this.bot.sendPhoto({
      chat_id: this.chatId,
      photo,
      caption: options.caption,
      parse_mode: options.parse_mode,
      reply_to_message_id: options.reply_to_message_id ?? this.message.message_id,
      reply_markup: options.reply_markup,
      client_id: options.client_id,
    });
  }

  async replyWithDocument(document: MediaInput, options: MessageContextOptions & { caption?: string } = {}): Promise<Message> {
    return this.bot.sendDocument({
      chat_id: this.chatId,
      document,
      caption: options.caption,
      parse_mode: options.parse_mode,
      reply_to_message_id: options.reply_to_message_id ?? this.message.message_id,
      reply_markup: options.reply_markup,
      client_id: options.client_id,
    });
  }

  async replyWithVideo(video: MediaInput, options: MessageContextOptions & { caption?: string } = {}): Promise<Message> {
    return this.bot.sendVideo({
      chat_id: this.chatId,
      video,
      caption: options.caption,
      parse_mode: options.parse_mode,
      reply_to_message_id: options.reply_to_message_id ?? this.message.message_id,
      reply_markup: options.reply_markup,
      client_id: options.client_id,
    });
  }

  async replyWithRichMessage(richMessage: InputRichMessage, options: MessageContextOptions = {}): Promise<Message> {
    return this.bot.sendRichMessage({
      chat_id: this.chatId,
      rich_message: richMessage,
      reply_to_message_id: options.reply_to_message_id ?? this.message.message_id,
      reply_markup: options.reply_markup,
      client_id: options.client_id,
    });
  }

  async sendRichMessage(richMessage: InputRichMessage, options: MessageContextOptions = {}): Promise<Message> {
    return this.bot.sendRichMessage({
      chat_id: this.chatId,
      rich_message: richMessage,
      reply_to_message_id: options.reply_to_message_id,
      reply_markup: options.reply_markup,
      client_id: options.client_id,
    });
  }

  async replyWithSticker(sticker: string, options: MessageContextOptions = {}): Promise<Message> {
    return this.bot.sendSticker({
      chat_id: this.chatId,
      sticker,
      reply_to_message_id: options.reply_to_message_id ?? this.message.message_id,
      reply_markup: options.reply_markup,
      client_id: options.client_id,
    });
  }

  async replyWithMediaGroup(media: InputMedia[], options: MessageContextOptions = {}): Promise<Message> {
    return this.bot.sendMediaGroup({
      chat_id: this.chatId,
      media,
      reply_to_message_id: options.reply_to_message_id ?? this.message.message_id,
      reply_markup: options.reply_markup,
      client_id: options.client_id,
    });
  }

  async edit(text: string, parseMode?: "HTML"): Promise<Message> {
    return this.bot.editMessageText({
      chat_id: this.chatId,
      message_id: this.messageId,
      text,
      parse_mode: parseMode,
    });
  }

  /** Edit this rich message in place with a new rich-message document. */
  async editRich(richMessage: InputRichMessage, options: { reply_markup?: import("./types/bot.js").InlineKeyboardMarkup } = {}): Promise<Message> {
    return this.bot.editMessageText({
      chat_id: this.chatId,
      message_id: this.messageId,
      rich_message: richMessage,
      reply_markup: options.reply_markup,
    });
  }

  async delete(): Promise<true> {
    return this.bot.deleteMessage({ chat_id: this.chatId, message_id: this.messageId });
  }

  async sendChatAction(action: ChatAction = "typing"): Promise<true> {
    return this.bot.sendChatAction({ chat_id: this.chatId, action });
  }
}

export class DeletedMessageContext {
  readonly update: Update;
  readonly messageDeleted: MessageDeleted;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, deleted: MessageDeleted) {
    this.bot = bot;
    this.update = update;
    this.messageDeleted = deleted;
  }

  get messageId(): string {
    return this.messageDeleted.message_id;
  }

  get chatId(): string {
    return this.messageDeleted.chat.id;
  }

  get conversationId(): string {
    return this.messageDeleted.conversation_id;
  }
}

export class CallbackContext {
  readonly update: Update;
  readonly callbackQuery: CallbackQuery;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, callbackQuery: CallbackQuery) {
    this.bot = bot;
    this.update = update;
    this.callbackQuery = callbackQuery;
  }

  get id(): string {
    return this.callbackQuery.id;
  }

  get data(): string {
    return this.callbackQuery.data ?? "";
  }

  get chatId(): string {
    return this.callbackQuery.message?.chat.id ?? this.callbackQuery.chat_instance;
  }

  get from(): User {
    return this.callbackQuery.from;
  }

  /** Canonical rich-message document of the message the button is on (if rich). */
  get richMessage() {
    return this.callbackQuery.message?.rich_message;
  }

  /** Inline keyboard attached to the message the button is on. */
  get replyMarkup() {
    const markup = this.callbackQuery.message?.reply_markup;
    return markup && "inline_keyboard" in markup ? markup : undefined;
  }

  /** Sends a new message into the chat where the button was tapped. */
  async reply(text: string, options: MessageContextOptions = {}): Promise<Message> {
    return this.bot.sendMessage({
      chat_id: this.chatId,
      text,
      parse_mode: options.parse_mode,
      reply_to_message_id: options.reply_to_message_id,
      client_id: options.client_id,
      reply_markup: options.reply_markup,
    });
  }

  async send(text: string, options: MessageContextOptions = {}): Promise<Message> {
    return this.reply(text, options);
  }

  /** Shows a toast (or alert with show_alert: true) to the user who tapped. */
  async answer(text?: string, options: { show_alert?: boolean; url?: string } = {}): Promise<true> {
    return this.bot.answerCallbackQuery({
      callback_query_id: this.callbackQuery.id,
      text,
      show_alert: options.show_alert,
      url: options.url,
    });
  }

  async edit(text: string, parseMode?: "HTML", replyMarkup?: import("./types/bot.js").InlineKeyboardMarkup): Promise<Message> {
    const message = this.callbackQuery.message;
    if (!message) throw new Error("callback_query has no message to edit");
    return this.bot.editMessageText({
      chat_id: message.chat.id,
      message_id: message.message_id,
      text,
      parse_mode: parseMode,
      reply_markup: replyMarkup,
    });
  }

  async delete(): Promise<true> {
    const message = this.callbackQuery.message;
    if (!message) throw new Error("callback_query has no message to delete");
    return this.bot.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id });
  }

  /** Edits the rich message the button is on in place. */
  async editRich(richMessage: InputRichMessage, options: { reply_markup?: import("./types/bot.js").InlineKeyboardMarkup } = {}): Promise<Message> {
    const message = this.callbackQuery.message;
    if (!message) throw new Error("callback_query has no message to edit");
    return this.bot.editMessageText({
      chat_id: message.chat.id,
      message_id: message.message_id,
      rich_message: richMessage,
      reply_markup: options.reply_markup,
    });
  }
}

export class InlineQueryContext {
  readonly update: Update;
  readonly inlineQuery: InlineQuery;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, inlineQuery: InlineQuery) {
    this.bot = bot;
    this.update = update;
    this.inlineQuery = inlineQuery;
  }

  get id(): string {
    return this.inlineQuery.id;
  }

  get query(): string {
    return this.inlineQuery.query;
  }

  get offset(): string {
    return this.inlineQuery.offset;
  }

  get from(): User {
    return this.inlineQuery.from;
  }

  async answer(results: InlineQueryResult[], options: {
    cache_time?: number;
    is_personal?: boolean;
    next_offset?: string;
    switch_pm_text?: string;
    switch_pm_parameter?: string;
  } = {}): Promise<true> {
    return this.bot.answerInlineQuery({
      inline_query_id: this.inlineQuery.id,
      results,
      cache_time: options.cache_time,
      is_personal: options.is_personal,
      next_offset: options.next_offset,
      switch_pm_text: options.switch_pm_text,
      switch_pm_parameter: options.switch_pm_parameter,
    });
  }
}

export class ChosenInlineResultContext {
  readonly update: Update;
  readonly chosenInlineResult: ChosenInlineResult;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, chosenInlineResult: ChosenInlineResult) {
    this.bot = bot;
    this.update = update;
    this.chosenInlineResult = chosenInlineResult;
  }

  get resultId(): string {
    return this.chosenInlineResult.result_id;
  }

  get query(): string {
    return this.chosenInlineResult.query;
  }

  get from(): User {
    return this.chosenInlineResult.from;
  }

  get messageId(): string | undefined {
    return this.chosenInlineResult.message_id;
  }

  get conversationId(): string | undefined {
    return this.chosenInlineResult.conversation_id;
  }
}

export class MessageReactionContext {
  readonly update: Update;
  readonly reaction: MessageReactionUpdate;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, reaction: MessageReactionUpdate) {
    this.bot = bot;
    this.update = update;
    this.reaction = reaction;
  }
}

export class MyChatMemberContext {
  readonly update: Update;
  readonly myChatMember: MyChatMemberUpdate;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, myChatMember: MyChatMemberUpdate) {
    this.bot = bot;
    this.update = update;
    this.myChatMember = myChatMember;
  }
}

export class MessageGenerationStoppedContext {
  readonly update: Update;
  readonly stopped: MessageGenerationStopped;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, stopped: MessageGenerationStopped) {
    this.bot = bot;
    this.update = update;
    this.stopped = stopped;
  }

  get draftId(): string {
    return this.stopped.draft_id;
  }

  get chatId(): string {
    return this.stopped.chat.id;
  }

  get from(): User {
    return this.stopped.user;
  }
}

export class DropsPaymentContext {
  readonly update: Update;
  readonly payment: BotDropsPayment;
  readonly bot: Bot;

  constructor(bot: Bot, update: Update, payment: BotDropsPayment) {
    this.bot = bot;
    this.update = update;
    this.payment = payment;
  }

  get id(): string {
    return this.payment.id;
  }

  get status(): string {
    return this.payment.status;
  }

  get chatId(): string {
    return this.payment.chat_id;
  }
}

export type MessageHandler = (ctx: MessageContext) => void | Promise<void>;
export type DeletedHandler = (ctx: DeletedMessageContext) => void | Promise<void>;
export type CallbackHandler = (ctx: CallbackContext) => void | Promise<void>;
export type InlineQueryHandler = (ctx: InlineQueryContext) => void | Promise<void>;
export type ChosenInlineResultHandler = (ctx: ChosenInlineResultContext) => void | Promise<void>;
export type MessageReactionHandler = (ctx: MessageReactionContext) => void | Promise<void>;
export type MyChatMemberHandler = (ctx: MyChatMemberContext) => void | Promise<void>;
export type MessageGenerationStoppedHandler = (ctx: MessageGenerationStoppedContext) => void | Promise<void>;
export type DropsPaymentHandler = (ctx: DropsPaymentContext) => void | Promise<void>;
export type UpdateHandler = (update: Update) => void | Promise<void>;
export type ErrorHandler = (error: Error) => void | Promise<void>;

export interface PollingOptions {
  /** Long-poll timeout in seconds (0..50). Default 25. */
  timeout?: number;
  limit?: number;
  /** Delay before retrying after a failed getUpdates. Default 3000ms. */
  retryDelayMs?: number;
}

export interface WebhookRequestOptions {
  /** Expected X-Gomo6-Bot-Secret value. Defaults to the last secret from setWebhook. */
  secret?: string;
}

function parseCommand(text: string): { command: string; args: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = trimmed.match(/^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return { command: match[1].toLowerCase(), args: (match[3] ?? "").trim() };
}

export class Bot {
  readonly token: string;
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private offset = 0;
  private polling = false;
  private pollPromise: Promise<void> | null = null;
  private lastWebhookSecret: string | undefined;

  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly editedHandlers = new Set<MessageHandler>();
  private readonly deletedHandlers = new Set<DeletedHandler>();
  private readonly callbackHandlers = new Set<CallbackHandler>();
  private readonly inlineQueryHandlers = new Set<InlineQueryHandler>();
  private readonly chosenInlineResultHandlers = new Set<ChosenInlineResultHandler>();
  private readonly messageReactionHandlers = new Set<MessageReactionHandler>();
  private readonly myChatMemberHandlers = new Set<MyChatMemberHandler>();
  private readonly generationStoppedHandlers = new Set<MessageGenerationStoppedHandler>();
  private readonly dropsPaymentHandlers = new Set<DropsPaymentHandler>();
  private readonly updateHandlers = new Set<UpdateHandler>();
  private readonly errorHandlers = new Set<ErrorHandler>();
  private readonly commandHandlers = new Map<string, Set<MessageHandler>>();

  constructor(options: BotOptions) {
    if (!options.token) throw new Error("Bot token is required");
    this.token = options.token;
    this.baseUrl = (options.baseUrl ?? "https://gomo6.wtf").replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
  }

  get webhookSecret(): string | undefined {
    return this.lastWebhookSecret;
  }

  async call<T>(method: string, params: Record<string, unknown> = {}, formOverride?: FormData): Promise<T> {
    const entries = Object.entries(params).filter(([, value]) => value !== undefined && value !== null);
    const hasFile = entries.some(([, value]) => typeof Blob !== "undefined" && value instanceof Blob);
    let body: string | FormData;
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` };
    if (formOverride) {
      body = formOverride;
    } else if (hasFile) {
      const form = new FormData();
      for (const [key, value] of entries) {
        if (typeof Blob !== "undefined" && value instanceof Blob) {
          const filename = typeof File !== "undefined" && value instanceof File ? value.name : key;
          form.append(key, value, filename);
        } else if (typeof value === "object") {
          form.append(key, JSON.stringify(value));
        } else {
          form.append(key, String(value));
        }
      }
      body = form;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(params);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/v1/bot/${method}`, {
      method: "POST",
      headers,
      body,
    });
    let json: { ok?: boolean; result?: T; error_code?: number; description?: string } = {};
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new BotApiError(res.status || 500, `Invalid Bot API response (HTTP ${res.status})`);
    }
    if (!res.ok || !json.ok) {
      throw new BotApiError(json.error_code ?? res.status, json.description ?? `HTTP ${res.status}`);
    }
    return json.result as T;
  }

  getMe(): Promise<BotUser> {
    return this.call<BotUser>("getMe");
  }

  getUpdates(params: GetUpdatesParams = {}): Promise<Update[]> {
    return this.call<Update[]>("getUpdates", { ...params });
  }

  setWebhook(params: SetWebhookParams): Promise<{ url: string; secret_token: string }> {
    return this.call<{ url: string; secret_token: string }>("setWebhook", { ...params }).then((res) => {
      this.lastWebhookSecret = res.secret_token;
      return res;
    });
  }

  deleteWebhook(params: DeleteWebhookParams = {}): Promise<true> {
    return this.call<true>("deleteWebhook", { ...params });
  }

  getWebhookInfo(): Promise<WebhookInfo> {
    return this.call<WebhookInfo>("getWebhookInfo");
  }

  sendMessage(params: SendMessageParams): Promise<Message> {
    return this.call<Message>("sendMessage", { ...params });
  }

  sendPhoto(params: SendPhotoParams): Promise<Message> {
    return this.call<Message>("sendPhoto", { ...params });
  }

  sendDocument(params: SendDocumentParams): Promise<Message> {
    return this.call<Message>("sendDocument", { ...params });
  }

  sendVideo(params: SendVideoParams): Promise<Message> {
    return this.call<Message>("sendVideo", { ...params });
  }

  sendSticker(params: SendStickerParams): Promise<Message> {
    return this.call<Message>("sendSticker", { ...params });
  }

  sendRichMessage(params: SendRichMessageParams): Promise<Message> {
    return this.callWithRichMedia<Message>("sendRichMessage", { ...params });
  }

  /** Streams an ephemeral text draft (not persisted in chat history). */
  sendMessageDraft(params: SendMessageDraftParams): Promise<{ draft_id: string }> {
    return this.call<{ draft_id: string }>("sendMessageDraft", { ...params });
  }

  /** Streams an ephemeral rich draft (not persisted in chat history). */
  sendRichMessageDraft(params: SendRichMessageDraftParams): Promise<{ draft_id: string }> {
    return this.callWithRichMedia<{ draft_id: string }>("sendRichMessageDraft", { ...params });
  }

  /** Sends a rich call, uploading any Blob inside rich_message.media as multipart. */
  private callWithRichMedia<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const rich = params.rich_message as (InputRichMessage & { media?: Array<{ media?: unknown }> }) | undefined;
    const media = rich?.media;
    const hasBlob = Array.isArray(media) && media.some(
      (item) => typeof Blob !== "undefined" && item && item.media instanceof Blob,
    );
    if (!hasBlob) return this.call<T>(method, params);
    const form = new FormData();
    const blobs: Array<{ field: string; blob: Blob; filename: string }> = [];
    const clonedRich = {
      ...rich,
      media: (media ?? []).map((item, index) => {
        if (typeof Blob !== "undefined" && item?.media instanceof Blob) {
          const field = `rich_media_${index}`;
          const filename = typeof File !== "undefined" && item.media instanceof File
            ? item.media.name
            : (typeof (item as { name?: unknown }).name === "string" && (item as { name?: string }).name)
              || field;
          blobs.push({ field, blob: item.media, filename });
          return { ...item, media: `attach://${field}` };
        }
        return item;
      }),
    };
    for (const [key, value] of Object.entries({ ...params, rich_message: clonedRich })) {
      if (key === "rich_message") {
        form.append(key, JSON.stringify(value));
      } else if (value !== undefined && value !== null) {
        form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
      }
    }
    for (const entry of blobs) {
      form.append(entry.field, entry.blob, entry.filename);
    }
    return this.call<T>(method, {}, form);
  }

  sendMediaGroup(params: SendMediaGroupParams): Promise<Message> {
    const blobs: Array<{ field: string; blob: Blob; filename: string }> = [];
    const media = params.media.map((item, index) => {
      if (typeof Blob !== "undefined" && item.media instanceof Blob) {
        const field = `file${index}`;
        const filename = typeof File !== "undefined" && item.media instanceof File ? item.media.name : field;
        blobs.push({ field, blob: item.media, filename });
        return { ...item, media: `attach://${field}` };
      }
      return item;
    });
    if (blobs.length === 0) {
      return this.call<Message>("sendMediaGroup", { ...params, media });
    }
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...params, media } as Record<string, unknown>)) {
      if (value === undefined || value === null) continue;
      form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
    for (const entry of blobs) {
      form.append(entry.field, entry.blob, entry.filename);
    }
    return this.call<Message>("sendMediaGroup", {}, form);
  }

  forwardMessage(params: ForwardMessageParams): Promise<Message> {
    return this.call<Message>("forwardMessage", { ...params });
  }

  copyMessage(params: CopyMessageParams): Promise<{ message_id: string }> {
    return this.call<{ message_id: string }>("copyMessage", { ...params });
  }

  editMessageText(params: EditMessageTextParams): Promise<Message> {
    if (params.rich_message) {
      return this.callWithRichMedia<Message>("editMessageText", { ...params });
    }
    return this.call<Message>("editMessageText", { ...params });
  }

  editMessageReplyMarkup(params: EditMessageReplyMarkupParams): Promise<Message> {
    return this.call<Message>("editMessageReplyMarkup", { ...params });
  }

  editMessageCaption(params: EditMessageCaptionParams): Promise<Message> {
    return this.call<Message>("editMessageCaption", { ...params });
  }

  editMessageMedia(params: EditMessageMediaParams): Promise<Message> {
    const { media, ...rest } = params;
    if (typeof Blob !== "undefined" && media.media instanceof Blob) {
      const form = new FormData();
      for (const [key, value] of Object.entries(rest)) {
        if (value === undefined || value === null) continue;
        form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
      }
      form.append("media", JSON.stringify({ ...media, media: "attach://file" }));
      const filename = typeof File !== "undefined" && media.media instanceof File ? media.media.name : "file";
      form.append("file", media.media, filename);
      return this.call<Message>("editMessageMedia", {}, form);
    }
    return this.call<Message>("editMessageMedia", { ...params });
  }

  getDropsBalance(): Promise<{ drops: number; currency: string }> {
    return this.call<{ drops: number; currency: string }>("getDropsBalance");
  }

  createDropsPayment(params: CreateDropsPaymentParams): Promise<BotDropsPayment> {
    return this.call<BotDropsPayment>("createDropsPayment", { ...params });
  }

  getDropsPayment(params: { payment_id: string }): Promise<BotDropsPayment> {
    return this.call<BotDropsPayment>("getDropsPayment", { ...params });
  }

  cancelDropsPayment(params: { payment_id: string }): Promise<BotDropsPayment> {
    return this.call<BotDropsPayment>("cancelDropsPayment", { ...params });
  }

  transferDrops(params: TransferDropsParams): Promise<BotDropsPayout> {
    return this.call<BotDropsPayout>("transferDrops", { ...params });
  }

  getFile(params: GetFileParams): Promise<File> {
    return this.call<File>("getFile", { ...params });
  }

  async downloadFile(fileId: string): Promise<Blob> {
    const file = await this.getFile({ file_id: fileId });
    const url = file.file_path.startsWith("http") ? file.file_path : `${this.baseUrl}${file.file_path.startsWith("/") ? "" : "/"}${file.file_path}`;
    const res = await this.fetchImpl(url, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!res.ok) throw new BotApiError(res.status, `failed to download file (HTTP ${res.status})`);
    return await res.blob();
  }

  deleteMessage(params: DeleteMessageParams): Promise<true> {
    return this.call<true>("deleteMessage", { ...params });
  }

  deleteMessages(params: DeleteMessagesParams): Promise<true> {
    return this.call<true>("deleteMessages", { ...params });
  }

  sendChatAction(params: SendChatActionParams): Promise<true> {
    return this.call<true>("sendChatAction", { ...params });
  }

  getChat(params: GetChatParams): Promise<Chat> {
    return this.call<Chat>("getChat", { ...params });
  }

  answerInlineQuery(params: AnswerInlineQueryParams): Promise<true> {
    return this.call<true>("answerInlineQuery", { ...params });
  }

  answerCallbackQuery(params: AnswerCallbackQueryParams): Promise<true> {
    return this.call<true>("answerCallbackQuery", { ...params });
  }

  setMyCommands(params: SetMyCommandsParams): Promise<true> {
    return this.call<true>("setMyCommands", { ...params });
  }

  getMyCommands(): Promise<BotCommand[]> {
    return this.call<BotCommand[]>("getMyCommands");
  }

  deleteMyCommands(): Promise<true> {
    return this.call<true>("deleteMyCommands");
  }

  getMyName(): Promise<{ name: string }> {
    return this.call<{ name: string }>("getMyName");
  }

  setMyName(params: SetMyNameParams = {}): Promise<true> {
    return this.call<true>("setMyName", { ...params });
  }

  getMyDescription(): Promise<{ description: string }> {
    return this.call<{ description: string }>("getMyDescription");
  }

  setMyDescription(params: SetMyDescriptionParams = {}): Promise<true> {
    return this.call<true>("setMyDescription", { ...params });
  }

  getMyShortDescription(): Promise<{ short_description: string }> {
    return this.call<{ short_description: string }>("getMyShortDescription");
  }

  setMyShortDescription(params: SetMyShortDescriptionParams = {}): Promise<true> {
    return this.call<true>("setMyShortDescription", { ...params });
  }

  getMyBalanceVisibility(): Promise<{ show_drops_balance: boolean }> {
    return this.call<{ show_drops_balance: boolean }>("getMyBalanceVisibility");
  }

  setMyBalanceVisibility(params: SetMyBalanceVisibilityParams): Promise<true> {
    return this.call<true>("setMyBalanceVisibility", { ...params });
  }

  setChatMenuButton(params: SetChatMenuButtonParams = {}): Promise<true> {
    return this.call<true>("setChatMenuButton", { ...params });
  }

  getChatMenuButton(): Promise<MenuButton> {
    return this.call<MenuButton>("getChatMenuButton");
  }

  setMyProfilePhoto(params: SetMyProfilePhotoParams): Promise<true> {
    if (typeof Blob !== "undefined" && params.photo instanceof Blob) {
      const form = new FormData();
      const filename = typeof File !== "undefined" && params.photo instanceof File ? params.photo.name : "avatar.png";
      form.append("photo", params.photo, filename);
      return this.call<true>("setMyProfilePhoto", {}, form);
    }
    return this.call<true>("setMyProfilePhoto", { photo: params.photo });
  }

  removeMyProfilePhoto(): Promise<true> {
    return this.call<true>("removeMyProfilePhoto");
  }

  on(event: "message", handler: MessageHandler): this;
  on(event: "edited_message", handler: MessageHandler): this;
  on(event: "message_deleted", handler: DeletedHandler): this;
  on(event: "callback_query", handler: CallbackHandler): this;
  on(event: "inline_query", handler: InlineQueryHandler): this;
  on(event: "chosen_inline_result", handler: ChosenInlineResultHandler): this;
  on(event: "message_reaction", handler: MessageReactionHandler): this;
  on(event: "my_chat_member", handler: MyChatMemberHandler): this;
  on(event: "message_generation_stopped", handler: MessageGenerationStoppedHandler): this;
  on(event: "drops_payment", handler: DropsPaymentHandler): this;
  on(event: "update", handler: UpdateHandler): this;
  on(event: "error", handler: ErrorHandler): this;
  on(event: string, handler: MessageHandler | DeletedHandler | CallbackHandler | InlineQueryHandler | ChosenInlineResultHandler | MessageReactionHandler | MyChatMemberHandler | MessageGenerationStoppedHandler | DropsPaymentHandler | UpdateHandler | ErrorHandler): this {
    switch (event) {
      case "message":
        this.messageHandlers.add(handler as MessageHandler);
        break;
      case "edited_message":
        this.editedHandlers.add(handler as MessageHandler);
        break;
      case "message_deleted":
        this.deletedHandlers.add(handler as DeletedHandler);
        break;
      case "callback_query":
        this.callbackHandlers.add(handler as CallbackHandler);
        break;
      case "inline_query":
        this.inlineQueryHandlers.add(handler as InlineQueryHandler);
        break;
      case "chosen_inline_result":
        this.chosenInlineResultHandlers.add(handler as ChosenInlineResultHandler);
        break;
      case "message_reaction":
        this.messageReactionHandlers.add(handler as MessageReactionHandler);
        break;
      case "my_chat_member":
        this.myChatMemberHandlers.add(handler as MyChatMemberHandler);
        break;
      case "message_generation_stopped":
        this.generationStoppedHandlers.add(handler as MessageGenerationStoppedHandler);
        break;
      case "drops_payment":
        this.dropsPaymentHandlers.add(handler as DropsPaymentHandler);
        break;
      case "update":
        this.updateHandlers.add(handler as UpdateHandler);
        break;
      case "error":
        this.errorHandlers.add(handler as ErrorHandler);
        break;
      default:
        throw new Error(`Unknown bot event: ${event}`);
    }
    return this;
  }

  /** Registers a /command handler (args are available on ctx.args). */
  command(command: string, handler: MessageHandler): this {
    const name = command.replace(/^\//, "").toLowerCase();
    if (!this.commandHandlers.has(name)) this.commandHandlers.set(name, new Set());
    this.commandHandlers.get(name)!.add(handler);
    return this;
  }

  /** Dispatches one update through command/message/update handlers. */
  async handleUpdate(update: Update): Promise<void> {
    const safeRun = async (fn: () => unknown) => {
      try {
        await fn();
      } catch (err) {
        await this.emitError(err instanceof Error ? err : new Error(String(err)));
      }
    };

    await safeRun(async () => {
      for (const handler of this.updateHandlers) await handler(update);
    });

    if (update.message) {
      const ctx = new MessageContext(this, update, update.message);
      const parsed = parseCommand(ctx.text);
      if (parsed) {
        const handlers = this.commandHandlers.get(parsed.command);
        if (handlers) {
          for (const handler of handlers) await safeRun(() => handler(ctx));
        }
      }
      for (const handler of this.messageHandlers) await safeRun(() => handler(ctx));
    } else if (update.edited_message) {
      const ctx = new MessageContext(this, update, update.edited_message);
      for (const handler of this.editedHandlers) await safeRun(() => handler(ctx));
    } else if (update.message_deleted) {
      const ctx = new DeletedMessageContext(this, update, update.message_deleted);
      for (const handler of this.deletedHandlers) await safeRun(() => handler(ctx));
    } else if (update.callback_query) {
      const ctx = new CallbackContext(this, update, update.callback_query);
      for (const handler of this.callbackHandlers) await safeRun(() => handler(ctx));
    } else if (update.inline_query) {
      const ctx = new InlineQueryContext(this, update, update.inline_query);
      for (const handler of this.inlineQueryHandlers) await safeRun(() => handler(ctx));
    } else if (update.chosen_inline_result) {
      const ctx = new ChosenInlineResultContext(this, update, update.chosen_inline_result);
      for (const handler of this.chosenInlineResultHandlers) await safeRun(() => handler(ctx));
    } else if (update.message_reaction) {
      const ctx = new MessageReactionContext(this, update, update.message_reaction);
      for (const handler of this.messageReactionHandlers) await safeRun(() => handler(ctx));
    } else if (update.my_chat_member) {
      const ctx = new MyChatMemberContext(this, update, update.my_chat_member);
      for (const handler of this.myChatMemberHandlers) await safeRun(() => handler(ctx));
    } else if (update.message_generation_stopped) {
      const ctx = new MessageGenerationStoppedContext(this, update, update.message_generation_stopped);
      for (const handler of this.generationStoppedHandlers) await safeRun(() => handler(ctx));
    } else if (update.drops_payment) {
      const ctx = new DropsPaymentContext(this, update, update.drops_payment);
      for (const handler of this.dropsPaymentHandlers) await safeRun(() => handler(ctx));
    }
  }

  /** Starts long polling. Resolves only after stopPolling(). */
  async startPolling(options: PollingOptions = {}): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    const timeout = Math.max(0, Math.min(50, options.timeout ?? 25));
    const limit = options.limit ?? 100;
    const retryDelayMs = options.retryDelayMs ?? 3000;

    this.pollPromise = (async () => {
      while (this.polling) {
        try {
          const updates = await this.getUpdates({ offset: this.offset || undefined, limit, timeout });
          for (const update of updates) {
            this.offset = Math.max(this.offset, update.update_id + 1);
            await this.handleUpdate(update);
          }
        } catch (err) {
          await this.emitError(err instanceof Error ? err : new Error(String(err)));
          if (this.polling) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      }
    })();
    await this.pollPromise;
  }

  stopPolling(): void {
    this.polling = false;
  }

  /**
   * Handles an incoming webhook Request (Fetch API) and returns a Response.
   * Verifies X-Gomo6-Bot-Secret when a secret is known or provided.
   */
  async handleWebhookRequest(request: Request, options: WebhookRequestOptions = {}): Promise<Response> {
    const expected = options.secret ?? this.lastWebhookSecret;
    if (expected) {
      const actual = request.headers.get("x-gomo6-bot-secret") ?? "";
      if (actual !== expected) {
        return Response.json({ ok: false, description: "invalid secret" }, { status: 401 });
      }
    }
    let update: Update;
    try {
      update = (await request.json()) as Update;
    } catch {
      return Response.json({ ok: false, description: "invalid JSON" }, { status: 400 });
    }
    if (typeof update?.update_id !== "number") {
      return Response.json({ ok: false, description: "invalid update" }, { status: 400 });
    }
    await this.handleUpdate(update);
    return Response.json({ ok: true });
  }

  private async emitError(error: Error): Promise<void> {
    if (this.errorHandlers.size === 0) {
      console.error("[GomoBot]", error.message);
      return;
    }
    for (const handler of this.errorHandlers) {
      try {
        await handler(error);
      } catch (nested) {
        console.error("[GomoBot] error handler failed:", nested);
      }
    }
  }
}
