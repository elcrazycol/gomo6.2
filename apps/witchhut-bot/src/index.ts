import { Bot, type CallbackContext, type InlineKeyboardMarkup, type MessageContext } from "@gomo6/bot";

const token = (process.env.WITCHHUT_BOT_TOKEN || process.env.GOMO6_BOT_TOKEN || "").trim();
const apiBase = (process.env.GOMO6_API_BASE || "http://localhost:8080").replace(/\/+$/, "");

if (!token) {
  console.error("[witchhut] WITCHHUT_BOT_TOKEN is not set — exiting");
  process.exit(0);
}

const bot = new Bot({ token, baseUrl: apiBase });
bot.on("error", (err) => console.error("[witchhut] error:", err.message));

// ─── Management API client (authenticated with WitchHutBot's own token) ─────
async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${apiBase}/api/v1/witchhut${path}`, {
    method: options.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok || json.success === false) {
    const msg = (json.error as string) || (json.description as string) || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return json.data as T;
}

interface BotInfo {
  id: string;
  user_id: string;
  username: string;
  display_name: string;
  description: string;
  short_description: string;
  avatar_url: string;
  is_active: boolean;
  show_drops_balance: boolean;
  commands: Array<{ command: string; description: string; takes_args?: boolean }>;
  menu_button?: {
    type: "default" | "commands" | "web_app" | string;
    text?: string;
    web_app?: { url?: string };
  };
  web_app_allowed_domains?: string[];
}

type Flow =
  | { type: "create_username" }
  | { type: "set_name"; botId: string }
  | { type: "set_description"; botId: string }
  | { type: "set_short"; botId: string }
  | { type: "set_avatar"; botId: string }
  | { type: "set_commands"; botId: string }
  | { type: "set_webapp_url"; botId: string }
  | { type: "set_webapp_text"; botId: string; url: string }
  | { type: "set_webapp_domains"; botId: string };

const flows = new Map<string, Flow>();
const handledMessages = new Set<string>();

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function flowKey(ctx: MessageContext): string {
  return ctx.from.id;
}

function cb(act: string): string {
  return `w:${act}`;
}

function botButton(id: string, act: string): string {
  return `w:b:${id}:${act}`;
}

const mainMenu: InlineKeyboardMarkup = {
  inline_keyboard: [[
    { text: "➕ Создать бота", callback_data: cb("m:new") },
    { text: "🤖 Мои боты", callback_data: cb("m:list") },
  ]],
};

const helpText = [
  "<b>WitchHutBot</b> — хижина ведьмы, где рождаются боты.",
  "",
  "Команды:",
  "/new — создать нового бота",
  "/mybots — мои боты и управление",
  "/token @username — выпустить новый токен",
  "/delete @username — удалить бота",
  "/cancel — отменить текущее действие",
  "/help — эта справка",
  "",
  "Бот создаётся в личном чате и работает через Bot API. Токен показывается один раз — храни его в секрете.",
  "",
  "В карточке бота есть «Mini App»: включи Web App, укажи HTTPS-адрес и текст кнопки меню.",
].join("\n");

function cardText(info: BotInfo): string {
  const status = info.is_active ? "🟢 включён" : "🔴 выключен";
  const desc = info.description ? escapeHtml(info.description) : "—";
  const short = info.short_description ? escapeHtml(info.short_description) : "—";
  const cmds = info.commands?.length
    ? info.commands.map((c) => `/${c.command}${c.takes_args ? "*" : ""}`).join(" ")
    : "—";
  const webApp = info.menu_button?.type === "web_app" && info.menu_button.web_app?.url
    ? `включена · «${escapeHtml(info.menu_button.text || "Открыть")}» · ${escapeHtml(info.menu_button.web_app.url)}`
    : "выключена";
  return [
    `<b>@${escapeHtml(info.username)}</b> · ${status}`,
    `Имя: ${escapeHtml(info.display_name || info.username)}`,
    `Описание: ${desc}`,
    `Короткое описание: ${short}`,
    `Команды: ${cmds}`,
    `Mini App: ${webApp}`,
    `Домены Mini App: ${info.web_app_allowed_domains?.length ? info.web_app_allowed_domains.map(escapeHtml).join(", ") : "любые"}`,
    `Аватар: ${info.avatar_url ? "есть" : "нет"}`,
    `Баланс в профиле: ${info.show_drops_balance ? "показывается" : "скрыт"}`,
    `${info.id}`,
  ].join("\n");
}

function cardKeyboard(info: BotInfo): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: "Имя", callback_data: botButton(info.id, "name") },
        { text: "Описание", callback_data: botButton(info.id, "desc") },
      ],
      [
        { text: "Короткое описание", callback_data: botButton(info.id, "short") },
        { text: "Аватар", callback_data: botButton(info.id, "avatar") },
      ],
      [
        { text: "Команды", callback_data: botButton(info.id, "commands") },
        { text: "Mini App", callback_data: botButton(info.id, "webapp") },
      ],
      [
        { text: "Новый токен", callback_data: botButton(info.id, "token") },
      ],
      [
        {
          text: info.show_drops_balance ? "Скрыть баланс в профиле" : "Показать баланс в профиле",
          callback_data: botButton(info.id, "balance"),
        },
      ],
      [
        { text: info.is_active ? "Выключить" : "Включить", callback_data: botButton(info.id, "toggle") },
        { text: "Удалить", callback_data: botButton(info.id, "delete") },
      ],
      [
        { text: "К списку", callback_data: cb("m:list") },
        { text: "Обновить", callback_data: botButton(info.id, "refresh") },
      ],
    ],
  };
}

async function listBots(userId: string): Promise<BotInfo[]> {
  return api<BotInfo[]>(`/bots?user_id=${encodeURIComponent(userId)}`);
}

async function getBot(userId: string, botId: string): Promise<BotInfo> {
  return api<BotInfo>(`/bots/${botId}?user_id=${encodeURIComponent(userId)}`);
}

async function showList(ctx: CallbackContext, toast?: string): Promise<void> {
  await ctx.answer(toast);
  const bots = await listBots(ctx.from.id);
  const message = ctx.callbackQuery.message;
  if (bots.length === 0) {
    const text = "У тебя пока нет ботов. Создадим первого?";
    const kb: InlineKeyboardMarkup = { inline_keyboard: [[{ text: "➕ Создать бота", callback_data: cb("m:new") }]] };
    if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text, parse_mode: "HTML", reply_markup: kb });
    else await bot.sendMessage({ chat_id: ctx.chatId, text, parse_mode: "HTML", reply_markup: kb });
    return;
  }
  const rows = bots.map((b) => [{
    text: `${b.is_active ? "🟢" : "🔴"} @${b.username}`,
    callback_data: botButton(b.id, "refresh"),
  }]);
  rows.push([{ text: "➕ Создать бота", callback_data: cb("m:new") }]);
  const text = "<b>Мои боты</b>\nВыбери бота для управления:";
  const kb: InlineKeyboardMarkup = { inline_keyboard: rows };
  if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text, parse_mode: "HTML", reply_markup: kb });
  else await bot.sendMessage({ chat_id: ctx.chatId, text, parse_mode: "HTML", reply_markup: kb });
}

async function showCard(ctx: CallbackContext, userId: string, botId: string, toast?: string): Promise<void> {
  await ctx.answer(toast);
  const info = await getBot(userId, botId);
  const text = cardText(info);
  const kb = cardKeyboard(info);
  const message = ctx.callbackQuery.message;
  if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text, parse_mode: "HTML", reply_markup: kb });
  else await bot.sendMessage({ chat_id: ctx.chatId, text, parse_mode: "HTML", reply_markup: kb });
}

async function sendCard(chatId: string, userId: string, botId: string): Promise<void> {
  const info = await getBot(userId, botId);
  await bot.sendMessage({ chat_id: chatId, text: cardText(info), parse_mode: "HTML", reply_markup: cardKeyboard(info) });
}

async function startCreate(ctx: MessageContext): Promise<void> {
  flows.set(flowKey(ctx), { type: "create_username" });
  await ctx.reply(
    "Придумай username нового бота.\nЛатиница, цифры и «_», максимум 50 символов, должен заканчиваться на <b>bot</b>.\nНапример: my_cool_bot\n\n/cancel — отмена",
    { parse_mode: "HTML" },
  );
}

function hostAllowedByBot(hostname: string, allowed: string[] | undefined): boolean {
  if (!allowed || allowed.length === 0) return true;
  const host = hostname.toLowerCase();
  return allowed.some((entry) => {
    const domain = entry.toLowerCase();
    if (domain === host) return true;
    if (domain.startsWith("*.")) return host.endsWith("." + domain.slice(2));
    return false;
  });
}

function isValidWebAppUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.hash) return false;
    if (u.protocol === "https:") return Boolean(u.hostname);
    if (u.protocol === "http:") {
      const h = u.hostname.toLowerCase();
      return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
    }
    return false;
  } catch {
    return false;
  }
}

async function startWebAppUrlFlow(ctx: CallbackContext | MessageContext, botId: string, edit = false): Promise<void> {
  flows.set(flowKey(ctx as MessageContext), { type: "set_webapp_url", botId });
  const prompt = [
    "<b>Mini App (Web App)</b>",
    "",
    "Отправь адрес приложения. В продакшене — <b>https://</b> (для локальной разработки можно http://localhost/127.0.0.1).",
    "Например: <code>https://app.example.com/mini</code>",
    "",
    "После адреса спрошу текст кнопки меню. /cancel — отмена.",
  ].join("\n");
  if (edit && "callbackQuery" in ctx) {
    const message = ctx.callbackQuery.message;
    if (message) {
      await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text: prompt, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } });
      return;
    }
  }
  await bot.sendMessage({ chat_id: (ctx as MessageContext).chatId, text: prompt, parse_mode: "HTML" });
}

function findBotByUsername(bots: BotInfo[], raw: string): BotInfo | undefined {
  const username = raw.trim().replace(/^@/, "").toLowerCase();
  return bots.find((b) => b.username.toLowerCase() === username);
}

async function tokenFlow(ctx: MessageContext, rawArg: string): Promise<void> {
  const bots = await listBots(ctx.from.id);
  const info = findBotByUsername(bots, rawArg);
  if (!info) {
    await ctx.reply("Бот не найден. Укажи username: /token @my_bot");
    return;
  }
  await ctx.reply(
    `Выпустить новый токен для <b>@${escapeHtml(info.username)}</b>?\nСтарый токен сразу перестанет работать.`,
    {
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: "Да, новый токен", callback_data: botButton(info.id, "token_confirm") },
          { text: "Отмена", callback_data: botButton(info.id, "refresh") },
        ]],
      },
    },
  );
}

async function deleteFlow(ctx: MessageContext, rawArg: string): Promise<void> {
  const bots = await listBots(ctx.from.id);
  const info = findBotByUsername(bots, rawArg);
  if (!info) {
    await ctx.reply("Бот не найден. Укажи username: /delete @my_bot");
    return;
  }
  await ctx.reply(
    `Удалить бота <b>@${escapeHtml(info.username)}</b>? Это действие необратимо.`,
    {
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: "Удалить", callback_data: botButton(info.id, "delete_confirm") },
          { text: "Отмена", callback_data: botButton(info.id, "refresh") },
        ]],
      },
    },
  );
}

// ─── Commands ────────────────────────────────────────────────────────────────
bot.command("start", async (ctx) => {
  if (flows.has(ctx.from.id)) return;
  handledMessages.add(ctx.messageId);
  const arg = ctx.args.trim();
  if (arg === "new") {
    await startCreate(ctx);
    return;
  }
  await ctx.reply(
    "Привет! Я <b>WitchHutBot</b> — помогу создать бота и настроить его: имя, описание, аватар, команды, Mini App и токен.\n\nВыбери действие:",
    { parse_mode: "HTML", reply_markup: mainMenu },
  );
});

bot.command("help", async (ctx) => {
  if (flows.has(ctx.from.id)) return;
  handledMessages.add(ctx.messageId);
  await ctx.reply(helpText, { parse_mode: "HTML", reply_markup: mainMenu });
});

bot.command("new", async (ctx) => {
  if (flows.has(ctx.from.id)) return;
  handledMessages.add(ctx.messageId);
  await startCreate(ctx);
});

bot.command("mybots", async (ctx) => {
  if (flows.has(ctx.from.id)) return;
  handledMessages.add(ctx.messageId);
  const bots = await listBots(ctx.from.id);
  if (bots.length === 0) {
    await ctx.reply("У тебя пока нет ботов.", { reply_markup: mainMenu });
    return;
  }
  const rows = bots.map((b) => [{
    text: `${b.is_active ? "🟢" : "🔴"} @${b.username}`,
    callback_data: botButton(b.id, "refresh"),
  }]);
  rows.push([{ text: "➕ Создать бота", callback_data: cb("m:new") }]);
  await ctx.reply("<b>Мои боты</b>", { parse_mode: "HTML", reply_markup: { inline_keyboard: rows } });
});

bot.command("token", async (ctx) => {
  if (flows.has(ctx.from.id)) return;
  handledMessages.add(ctx.messageId);
  const arg = ctx.args.trim();
  if (!arg) {
    await ctx.reply("Использование: /token @username");
    return;
  }
  await tokenFlow(ctx, arg);
});

bot.command("delete", async (ctx) => {
  if (flows.has(ctx.from.id)) return;
  handledMessages.add(ctx.messageId);
  const arg = ctx.args.trim();
  if (!arg) {
    await ctx.reply("Использование: /delete @username");
    return;
  }
  await deleteFlow(ctx, arg);
});

bot.command("cancel", async (ctx) => {
  handledMessages.add(ctx.messageId);
  flows.delete(flowKey(ctx));
  await ctx.reply("Отменено.", { reply_markup: mainMenu });
});

// ─── Free-form flow input ────────────────────────────────────────────────────
bot.on("message", async (ctx) => {
  if (handledMessages.delete(ctx.messageId)) return;
  const key = flowKey(ctx);
  const flow = flows.get(key);
  if (!flow && ctx.command) return;
  if (!flow) {
    await ctx.reply("Я не понял. Используй /help или выбери действие.", { reply_markup: mainMenu });
    return;
  }
  const text = ctx.text.trim();

  if (flow.type === "create_username") {
    let username = text.replace(/^@/, "").trim().toLowerCase();
    if (!username) {
      await ctx.reply("Username не может быть пустым. Попробуй ещё раз или /cancel.");
      return;
    }
    if (!username.endsWith("bot")) {
      username = `${username}_bot`;
    }
    if (!/^[a-z0-9][a-z0-9_]*bot$/.test(username) || username.length > 50) {
      await ctx.reply("Некорректный username. Нужны латинские буквы, цифры и «_», окончание bot, до 50 символов.");
      return;
    }
    try {
      const created = await api<BotInfo & { token: string }>("/bots", {
        method: "POST",
        body: { user_id: ctx.from.id, username },
      });
      flows.delete(key);
      await ctx.reply(
        `Бот <b>@${escapeHtml(created.username)}</b> создан! 🧹\n\nТокен (показывается один раз, сохрани его):\n${escapeHtml(created.token)}\n\nДальше можно настроить бота:`,
        { parse_mode: "HTML", reply_markup: cardKeyboard(created) },
      );
    } catch (err) {
      await ctx.reply(`Не получилось: ${escapeHtml((err as Error).message)}`);
    }
    return;
  }

  try {
    if (flow.type === "set_name") {
      if (text.length < 1 || text.length > 64) {
        await ctx.reply("Имя должно быть от 1 до 64 символов. Попробуй ещё раз или /cancel.");
        return;
      }
      await api(`/bots/${flow.botId}`, { method: "PUT", body: { user_id: ctx.from.id, display_name: text } });
      flows.delete(key);
      await ctx.reply("Имя обновлено.");
      await sendCard(ctx.chatId, ctx.from.id, flow.botId);
      return;
    }
    if (flow.type === "set_description") {
      const description = text === "-" ? "" : text;
      if (description.length > 512) {
        await ctx.reply("Описание — максимум 512 символов. Попробуй ещё раз или /cancel.");
        return;
      }
      await api(`/bots/${flow.botId}`, { method: "PUT", body: { user_id: ctx.from.id, description } });
      flows.delete(key);
      await ctx.reply("Описание обновлено.");
      await sendCard(ctx.chatId, ctx.from.id, flow.botId);
      return;
    }
    if (flow.type === "set_short") {
      const short_description = text === "-" ? "" : text;
      if (short_description.length > 120) {
        await ctx.reply("Короткое описание — максимум 120 символов. Попробуй ещё раз или /cancel.");
        return;
      }
      await api(`/bots/${flow.botId}`, { method: "PUT", body: { user_id: ctx.from.id, short_description } });
      flows.delete(key);
      await ctx.reply("Короткое описание обновлено.");
      await sendCard(ctx.chatId, ctx.from.id, flow.botId);
      return;
    }
    if (flow.type === "set_avatar") {
      const image = ctx.attachments.find((a) => a.type === "image");
      if (!image) {
        await ctx.reply("Нужно именно фото (отправь картинку как фото). Попробуй ещё раз или /cancel.");
        return;
      }
      await api(`/bots/${flow.botId}/avatar`, {
        method: "POST",
        body: { user_id: ctx.from.id, attachment_id: image.file_id },
      });
      flows.delete(key);
      await ctx.reply("Аватар обновлён.");
      await sendCard(ctx.chatId, ctx.from.id, flow.botId);
      return;
    }
    if (flow.type === "set_commands") {
      const commands: Array<{ command: string; description: string; takes_args?: boolean }> = [];
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const m = line.match(/^\/?([A-Za-z0-9_]{1,32})(\*)?\s*[-—–:]\s*(.+)$/);
        if (!m) {
          await ctx.reply(`Не понял строку: «${escapeHtml(line)}».\nФормат: /command - Описание, для команд с аргументами: /echo* - Повторить.`);
          return;
        }
        commands.push({ command: m[1].toLowerCase(), description: m[3].trim(), takes_args: Boolean(m[2]) });
      }
      if (commands.length === 0) {
        await ctx.reply("Не вижу команд. Формат: /command - Описание. /cancel — отмена.");
        return;
      }
      await api(`/bots/${flow.botId}/commands`, { method: "PUT", body: { user_id: ctx.from.id, commands } });
      flows.delete(key);
      await ctx.reply(`Команды сохранены (${commands.length}).`);
      await sendCard(ctx.chatId, ctx.from.id, flow.botId);
      return;
    }
    if (flow.type === "set_webapp_domains") {
      const raw = text.trim();
      const clear = raw === "-" || raw.toLowerCase() === "сброс" || raw.toLowerCase() === "очистить";
      const domains = clear
        ? []
        : raw.split(/[\s,;]+/).map((entry) => entry.trim()).filter(Boolean);
      const saved = await api<{ web_app_allowed_domains: string[] }>(`/bots/${flow.botId}/webapp-domains`, {
        method: "PUT",
        body: { user_id: ctx.from.id, domains },
      });
      flows.delete(key);
      await ctx.reply(
        saved.web_app_allowed_domains.length
          ? `Домены Mini App сохранены: ${saved.web_app_allowed_domains.map(escapeHtml).join(", ")}.`
          : "Ограничение по доменам Mini App снято — разрешены любые валидные адреса.",
      );
      await sendCard(ctx.chatId, ctx.from.id, flow.botId);
      return;
    }
    if (flow.type === "set_webapp_url") {
      const url = text.trim();
      if (!isValidWebAppUrl(url)) {
        await ctx.reply("Некорректный адрес. Нужен https://… (или http://localhost/…) без #fragment и логина/пароля. Попробуй ещё раз или /cancel.");
        return;
      }
      const botInfo = await getBot(ctx.from.id, flow.botId);
      if (!hostAllowedByBot(new URL(url).hostname, botInfo.web_app_allowed_domains)) {
        await ctx.reply(`Домен ${new URL(url).hostname} не входит в разрешённый список этого бота — добавь его в «Домены Mini App» или отправь другой адрес. /cancel — отмена.`);
        return;
      }
      flows.set(key, { type: "set_webapp_text", botId: flow.botId, url });
      await ctx.reply(
        "Теперь отправь текст кнопки меню (1–64 символа).\nОтправь «-», чтобы использовать «Открыть». /cancel — отмена.",
      );
      return;
    }
    if (flow.type === "set_webapp_text") {
      const buttonText = text === "-" ? "Открыть" : text;
      if (buttonText.length < 1 || buttonText.length > 64) {
        await ctx.reply("Текст кнопки должен быть от 1 до 64 символов. Попробуй ещё раз или /cancel.");
        return;
      }
      await api(`/bots/${flow.botId}/menu-button`, {
        method: "PUT",
        body: {
          user_id: ctx.from.id,
          menu_button: {
            type: "web_app",
            text: buttonText,
            web_app: { url: flow.url },
          },
        },
      });
      flows.delete(key);
      await ctx.reply(`Mini App включена: кнопка «${escapeHtml(buttonText)}» → ${escapeHtml(flow.url)}.`);
      await sendCard(ctx.chatId, ctx.from.id, flow.botId);
      return;
    }
  } catch (err) {
    await ctx.reply(`Ошибка: ${escapeHtml((err as Error).message)}`);
  }
});

// ─── Callback buttons ────────────────────────────────────────────────────────
bot.on("callback_query", async (ctx) => {
  const data = ctx.data;
  try {
    if (data === cb("m:new")) {
      await ctx.answer();
      flows.set(ctx.from.id, { type: "create_username" });
      const message = ctx.callbackQuery.message;
      const text = "Придумай username нового бота.\nЛатиница, цифры и «_», максимум 50 символов, должен заканчиваться на <b>bot</b>.\n\n/cancel — отмена";
      if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } });
      else await bot.sendMessage({ chat_id: ctx.chatId, text, parse_mode: "HTML" });
      return;
    }
    if (data === cb("m:list")) {
      await showList(ctx);
      return;
    }
    if (!data.startsWith("w:b:")) {
      await ctx.answer("Неизвестная кнопка");
      return;
    }
    const rest = data.slice("w:b:".length);
    const sep = rest.lastIndexOf(":");
    if (sep < 0) {
      await ctx.answer("Неизвестная кнопка");
      return;
    }
    const botId = rest.slice(0, sep);
    const action = rest.slice(sep + 1);
    const userId = ctx.from.id;

    if (action === "refresh") {
      await showCard(ctx, userId, botId);
      return;
    }
    if (action === "toggle") {
      const result = await api<{ is_active: boolean }>(`/bots/${botId}/toggle`, { method: "POST", body: { user_id: userId } });
      await showCard(ctx, userId, botId, result.is_active ? "Бот включён" : "Бот выключен");
      return;
    }
    if (action === "balance") {
      const info = await getBot(userId, botId);
      const next = !info.show_drops_balance;
      await api(`/bots/${botId}`, {
        method: "PUT",
        body: { user_id: userId, show_drops_balance: next },
      });
      await showCard(
        ctx,
        userId,
        botId,
        next ? "Баланс показывается в профиле" : "Баланс скрыт из профиля",
      );
      return;
    }
    if (action === "token") {
      await ctx.answer();
      const info = await getBot(userId, botId);
      const text = `Выпустить новый токен для <b>@${escapeHtml(info.username)}</b>?\nСтарый токен сразу перестанет работать.`;
      const kb: InlineKeyboardMarkup = { inline_keyboard: [[
        { text: "Да, новый токен", callback_data: botButton(botId, "token_confirm") },
        { text: "Отмена", callback_data: botButton(botId, "refresh") },
      ]] };
      const message = ctx.callbackQuery.message;
      if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text, parse_mode: "HTML", reply_markup: kb });
      return;
    }
    if (action === "token_confirm") {
      const result = await api<{ token: string }>(`/bots/${botId}/regenerate-token`, { method: "POST", body: { user_id: userId } });
      const info = await getBot(userId, botId);
      await bot.sendMessage({
        chat_id: ctx.chatId,
        text: `Новый токен для <b>@${escapeHtml(info.username)}</b> (показывается один раз):\n${escapeHtml(result.token)}`,
        parse_mode: "HTML",
      });
      await showCard(ctx, userId, botId, "Новый токен готов");
      return;
    }
    if (action === "delete") {
      await ctx.answer();
      const info = await getBot(userId, botId);
      const text = `Удалить бота <b>@${escapeHtml(info.username)}</b>? Это действие необратимо.`;
      const kb: InlineKeyboardMarkup = { inline_keyboard: [[
        { text: "Удалить", callback_data: botButton(botId, "delete_confirm") },
        { text: "Отмена", callback_data: botButton(botId, "refresh") },
      ]] };
      const message = ctx.callbackQuery.message;
      if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text, parse_mode: "HTML", reply_markup: kb });
      return;
    }
    if (action === "delete_confirm") {
      await api(`/bots/${botId}?user_id=${encodeURIComponent(userId)}`, { method: "DELETE" });
      flows.delete(userId);
      await showList(ctx, "Бот удалён");
      return;
    }
    if (action === "webapp") {
      const info = await getBot(userId, botId);
      const wa = info.menu_button?.type === "web_app" ? info.menu_button : null;
      if (!wa?.web_app?.url) {
        await ctx.answer();
        await startWebAppUrlFlow(ctx, botId, true);
        return;
      }
      await ctx.answer();
      const domainsText = info.web_app_allowed_domains?.length
        ? info.web_app_allowed_domains.map(escapeHtml).join(", ")
        : "любые";
      const text = [
        "<b>Mini App включена</b>",
        "",
        `Кнопка меню: <b>${escapeHtml(wa.text || "Открыть")}</b>`,
        `URL: <code>${escapeHtml(wa.web_app.url)}</code>`,
        `Разрешённые домены: ${domainsText}`,
        "",
        "Mini App запускается из чата с этим ботом (кнопка меню у поля ввода).",
        "В чате WitchHutBot он получил бы контекст WitchHutBot, поэтому открой чат с ботом.",
        "",
        "Изменить адрес/текст, домены или выключить:",
      ].join("\n");
      const kb: InlineKeyboardMarkup = {
        inline_keyboard: [
          [
            { text: "Изменить URL", callback_data: botButton(botId, "webapp_edit") },
            { text: "Перейти в чат с ботом", url: `/messages?user=${encodeURIComponent(info.user_id)}` },
          ],
          [
            { text: "Домены Mini App", callback_data: botButton(botId, "webapp_domains") },
            { text: "Выключить Mini App", callback_data: botButton(botId, "webapp_disable") },
          ],
          [
            { text: "К боту", callback_data: botButton(botId, "refresh") },
          ],
        ],
      };
      const message = ctx.callbackQuery.message;
      if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text, parse_mode: "HTML", reply_markup: kb });
      else await bot.sendMessage({ chat_id: ctx.chatId, text, parse_mode: "HTML", reply_markup: kb });
      return;
    }
    if (action === "webapp_edit") {
      await ctx.answer();
      await startWebAppUrlFlow(ctx, botId, true);
      return;
    }
    if (action === "webapp_domains") {
      await ctx.answer();
      flows.set(userId, { type: "set_webapp_domains", botId });
      const info = await getBot(userId, botId);
      const current = info.web_app_allowed_domains?.length
        ? info.web_app_allowed_domains.map(escapeHtml).join(", ")
        : "сейчас разрешены любые домены";
      const prompt = [
        "<b>Домены Mini App</b>",
        "",
        `Текущий список: ${current}`,
        "",
        "Отправь домены через запятую/пробел: например <code>app.example.com, *.example.com</code>.",
        "«-» — снять ограничение (разрешить любые валидные адреса). /cancel — отмена.",
      ].join("\n");
      const message = ctx.callbackQuery.message;
      if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text: prompt, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } });
      else await bot.sendMessage({ chat_id: ctx.chatId, text: prompt, parse_mode: "HTML" });
      return;
    }
    if (action === "webapp_disable") {
      await api(`/bots/${botId}/menu-button`, {
        method: "PUT",
        body: { user_id: userId, menu_button: { type: "commands" } },
      });
      await showCard(ctx, userId, botId, "Mini App выключена");
      return;
    }
    if (["name", "desc", "short", "avatar", "commands"].includes(action)) {
      await ctx.answer();
      const message = ctx.callbackQuery.message;
      let prompt = "";
      let flow: Flow | null = null;
      if (action === "name") {
        flow = { type: "set_name", botId };
        prompt = "Отправь новое имя бота (1–64 символа). /cancel — отмена.";
      } else if (action === "desc") {
        flow = { type: "set_description", botId };
        prompt = "Отправь новое описание (до 512 символов). «-» — очистить. /cancel — отмена.";
      } else if (action === "short") {
        flow = { type: "set_short", botId };
        prompt = "Отправь короткое описание (до 120 символов). «-» — очистить. /cancel — отмена.";
      } else if (action === "avatar") {
        flow = { type: "set_avatar", botId };
        prompt = "Отправь фото для аватара бота. /cancel — отмена.";
      } else if (action === "commands") {
        flow = { type: "set_commands", botId };
        prompt = "Отправь список команд, по одной на строку:\n/start - Начать\n/help - Помощь\n/echo* - Повторить текст\n\nЗвёздочка после команды — команда ждёт аргументы. /cancel — отмена.";
      }
      if (flow) flows.set(userId, flow);
      if (message) await bot.editMessageText({ chat_id: message.chat.id, message_id: message.message_id, text: prompt, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } });
      else await bot.sendMessage({ chat_id: ctx.chatId, text: prompt, parse_mode: "HTML" });
      return;
    }
    await ctx.answer("Неизвестная кнопка");
  } catch (err) {
    await ctx.answer((err as Error).message.slice(0, 180), { show_alert: true });
  }
});

async function bootstrap(): Promise<void> {
  try {
    await bot.setMyName({ name: "WitchHutBot" });
    await bot.setMyShortDescription({ short_description: "Хижина ведьмы: создание и управление ботами" });
    await bot.setMyDescription({
      description: "WitchHutBot помогает создавать ботов в gomo6 и управлять ими: имя, описание, аватар, команды, Mini App и токены.",
    });
    await bot.setChatMenuButton({ menu_button: { type: "commands" } });
    await bot.setMyCommands({
      commands: [
        { command: "start", description: "Запустить WitchHutBot" },
        { command: "new", description: "Создать бота" },
        { command: "mybots", description: "Мои боты" },
        { command: "token", description: "Новый токен бота", takes_args: true },
        { command: "delete", description: "Удалить бота", takes_args: true },
        { command: "help", description: "Справка" },
        { command: "cancel", description: "Отменить действие" },
      ],
    });
  } catch (err) {
    console.error("[witchhut] bootstrap settings failed:", (err as Error).message);
  }
  console.log("[witchhut] polling started");
  await bot.startPolling({ timeout: 25 });
}

void bootstrap();
