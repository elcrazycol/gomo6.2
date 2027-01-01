# @gomo6/bot

TypeScript SDK для ботов в социальной сети gomo6. Пакет содержит:

- **`Bot`** — современный Bot API (`/api/v1/bot/:method`): long polling,
  webhooks, команды, callback/inline, отправка текста, медиа, альбомов,
  стикеров, кастомных эмодзи (`entities`) и rich-сообщений.
- **`GomoBot`** — прежний WebSocket-клиент событий платформы (лайки, посты,
  треды, presence). Оставлен для совместимости.

Полный справочник API — [`docs/wiki/BOT_API.md`](../../docs/wiki/BOT_API.md),
онлайн-версия: [**docs.gomo6.wtf/bots**](https://docs.gomo6.wtf/bots).

## Установка

```bash
npm install @gomo6/bot
```

Требуется Node.js 18+ (или любой рантайм с `fetch`/`FormData`+`Blob`).

## Получение токена

1. Откройте `https://dev.gomo6.wtf/bots` и войдите.
2. Нажмите «Создать бота».
3. Username обязан оканчиваться на `bot` (`my_bot`), латиница/цифры/`_`,
   до 5 ботов на аккаунт.
4. Скопируйте токен `gomo6_bot_...` — он показывается **только один раз**.

Также можно создать бота через `POST /api/v1/bots` под своим user-JWT:

```http
POST /api/v1/bots
Authorization: Bearer <user_jwt>
Content-Type: application/json

{ "username": "my_bot", "display_name": "My Bot", "description": "Помощник" }
```

Токен действует только на `/api/v1/bot/:method` и `/api/v1/bot/file/:file_id`.
Не коммитьте его и не передавайте в браузерный код; храните в
`GOMO6_BOT_TOKEN`. При утечке — `POST /api/v1/bots/:id/regenerate-token`.

## Быстрый старт (Bot API, long polling)

```ts
import { Bot } from "@gomo6/bot";

const bot = new Bot({
  token: process.env.GOMO6_BOT_TOKEN!,
  baseUrl: process.env.GOMO6_BASE_URL ?? "https://gomo6.wtf", // dev: http://localhost:8080
});

bot.on("error", (err) => console.error("[bot]", err.message));

bot.command("start", async (ctx) => {
  await ctx.reply("Привет! Я бот Gomo6.");
});

bot.on("message", async (ctx) => {
  if (ctx.command) return;
  await ctx.sendChatAction("typing");
  await ctx.reply(`Эхо: ${ctx.text}`);
});

await bot.startPolling();
```

Бот работает только в личных 1:1 чатах; пользователь должен начать диалог
сам. `chat_id` — это `conversation_id` диалога.

## Webhook-режим

```ts
const bot = new Bot({ token: process.env.GOMO6_BOT_TOKEN! });

// Установить webhook (URL обязан быть https и резолвиться в публичный IP).
// Секрет можно задать свой; если не передать — сервер вернёт сгенерированный.
const { secret_token } = await bot.setWebhook({
  url: "https://bot.example.com/gomo6/webhook",
  allowed_updates: ["message", "callback_query", "inline_query", "message_reaction", "my_chat_member"],
});

// В обработчике HTTP-сервера (Fetch API Request → Response):
// SDK сам проверит X-Gomo6-Bot-Secret и продиспатчит update.
export async function POST(request: Request): Promise<Response> {
  return bot.handleWebhookRequest(request);
}
```

Дополнительно: `getWebhookInfo()`, `deleteWebhook({ drop_pending_updates? })`.
Если webhook активен, `getUpdates`/`startPolling` получат `409` — сначала
`deleteWebhook`. Обновления хранятся 72 часа.

## Обновления и контекст сообщения

```ts
bot.on("message", async (ctx) => {
  ctx.text;            // текст; кастомные эмодзи остаются токеном [e:<id>]
  ctx.caption;         // подпись медиа/стикера
  ctx.sticker;         // { id, pack_id, name, url, animated } для type: "sticker"
  ctx.attachments;     // вложения медиа/альбома
  ctx.chatId;          // = conversation_id
  ctx.from;            // { id, is_bot, username, first_name }
  ctx.messageId;
  ctx.command;         // "start" для "/start ..." (или null)
  ctx.args;            // "..." аргументы команды
  ctx.message.entities; // bold/italic/underline/strikethrough/spoiler/text_link/custom_emoji/bot_command
});
```

Обработчики событий Bot API:

- `message`, `edited_message`, `message_deleted`;
- `callback_query` → `CallbackContext` (`ctx.data`, `ctx.answer(text?, showAlert?)`, `ctx.reply(...)`, `ctx.edit(...)`);
- `inline_query` → `InlineQueryContext` (`ctx.query`, `ctx.answer(results, options?)`);
- `chosen_inline_result`, `message_reaction`, `my_chat_member`,
  `message_generation_stopped` (`ctx.draftId`), `drops_payment` (`ctx.payment`);
- `update` — сырой update; `error` — ошибки обработчиков/сети.

`ctx` у сообщения: `reply`, `send`, `replyWithPhoto`, `replyWithDocument`,
`replyWithVideo`, `replyWithSticker`, `replyWithMediaGroup`,
`replyWithRichMessage`, `sendRichMessage`, `edit`, `editRich`, `delete`,
`sendChatAction`.

## Rich-сообщения (Rich Messages)

Упрощённый аналог Telegram Rich Messages: заголовки, абзацы, списки и
чек-листы, цитаты, код, таблицы, картинки/галереи и **кнопки внутри тела**.
В `rich_message` передаётся **ровно одно** из `markdown`, `html`, `blocks`.

### Markdown

```ts
await ctx.replyWithRichMessage({
  markdown: [
    "# Итоги недели",
    "",
    "Привет **мир**, _курсив_, ~~старое~~, ==важно==, ||секрет||, `код`,",
    "[сайт](https://example.com) и [e:<emoji-uuid>]",
    "",
    "- пункт",
    "- [x] сделано",
    "- [ ] не сделано",
    "",
    "1. первый",
    "2. второй",
    "",
    "> цитата",
    "> вторая строка",
    "",
    "```go",
    'fmt.Println("hi")',
    "```",
    "",
    "---",
    "",
    '![Кот](https://example.com/cat.jpg "Подпись")',
    '![Второй](https://example.com/cat2.jpg)',
    "",
    "| A | B |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    '<g6-button-row align="center">',
    '  <g6-button type="url" style="success" url="https://example.com">Открыть</g6-button>',
    '  <g6-button type="callback_data" data="more">Ещё</g6-button>',
    "</g6-button-row>",
  ].join("\n"),
});
```

Сырой `<g6-button-row>` в Markdown должен начинаться с новой строки.

### HTML

```ts
await bot.sendRichMessage({
  chat_id: chatId,
  rich_message: {
    html: `
      <h2>Заголовок</h2>
      <p>Текст <b>жирный</b>, <i>курсив</i>, <u>подчёркнутый</u>,
      <s>зачёркнутый</s>, <mark>маркер</mark>, <g6-spoiler>спойлер</g6-spoiler>,
      <a href="https://example.com">ссылка</a>,
      <g6-emoji emoji-id="em-1">👍</g6-emoji></p>
      <ul><li>один</li><li><input type="checkbox" checked>готово</li></ul>
      <blockquote>Цитата<cite>Автор</cite></blockquote>
      <pre><code class="language-python">print(1)</code></pre>
      <hr/>
      <figure><img src="https://example.com/a.jpg"/><figcaption>Фото</figcaption></figure>
      <g6-collage>
        <img src="https://example.com/1.jpg"/><img src="https://example.com/2.jpg"/>
        <figcaption>Коллаж</figcaption>
      </g6-collage>
      <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td><b>2</b></td></tr></table>
      <g6-button-row align="center">
        <g6-button type="url" style="success" url="https://example.com">Сайт</g6-button>
        <g6-button type="copy_text" text="copy me">Копировать</g6-button>
      </g6-button-row>
    `,
  },
});
```

### Blocks (типизированные блоки)

```ts
await bot.sendRichMessage({
  chat_id: chatId,
  rich_message: {
    blocks: [
      { type: "heading", level: 2, text: "Заголовок" },
      { type: "paragraph", text: "Текст [b]жирный[/b] и [e:<emoji-uuid>]" },
      { type: "list", items: [{ text: "пункт" }, { text: "сделано", checked: true }] },
      { type: "quote", text: "Цитата", author: "Автор" },
      { type: "code", language: "ts", text: "console.log('hi')" },
      { type: "divider" },
      { type: "image", url: "https://example.com/a.jpg", caption: "Фото", credit: "Кредит" },
      { type: "gallery", images: [{ url: "https://example.com/1.jpg" }, { url: "https://example.com/2.jpg" }] },
      { type: "table", header: ["A", "B"], rows: [["1", "2"]] },
      {
        type: "buttons",
        align: "center",
        buttons: [
          { text: "Сайт", url: "https://example.com", style: "success" },
          { text: "Ещё", callback_data: "more" },
          { text: "Копировать", copy_text: "промокод", style: "link" },
          { text: "Поиск", switch_inline_query: "query" },
          { text: "Недоступно", disabled: true },
        ],
      },
    ],
  },
});
```

Тексты блоков используют проводной формат мессенджера: `[b]`, `[i]`, `[u]`,
`[s]`, `[mark]`, `[code]`, `[sub]`, `[sup]`, `[blur]` (спойлер), `[br]`,
`[url=https://…]…[/url]`, `[e:<uuid>]`.

Кнопки тела: ровно одно действие — `url` (http/https или корневой deep-link
`/…`), `callback_data` (≤64), `copy_text` (≤256), `switch_inline_query` (≤256)
или `drops_payment_id` (в `blocks`, кошелёк бота); `style`:
`primary`/`success`/`danger`/`link`; `disabled`. Нажатие `callback_data` шлёт
боту `callback_query` (валидируется сервером по телу сообщения).

Лимиты: 100 блоков, 12 000 символов текста, 24 медиа, 8 кнопок в ряду, 40
кнопок, таблица ≤8 колонок × 50 строк, JSON ≤30 000 символов. Rich-сообщение
редактируется на месте через `editMessageText({ chat_id, message_id,
rich_message })`; `forwardMessage`/`copyMessage` его сохраняют.

## Стикеры

Стикеры — отдельные сообщения/объекты, **не** кастомные эмодзи.

```ts
// Входящий стикер
bot.on("message", async (ctx) => {
  if (ctx.sticker) {
    console.log(ctx.sticker.id, ctx.sticker.name, ctx.sticker.url, ctx.sticker.animated);
    await ctx.replyWithSticker(ctx.sticker.id); // отправить тот же стикер
  }
});

// Отправить стикер из каталога по UUID
await bot.sendSticker({ chat_id: chatId, sticker: stickerId });
```

## Кастомные эмодзи и `entities`

Входящие кастомные эмодзи остаются в тексте токеном `[e:<id>]`, а в
`message.entities` приходит `{ type: "custom_emoji", offset, length, id }`.

```ts
// Отправка через entities (offset/length в UTF-16 code units)
await bot.sendMessage({
  chat_id: chatId,
  text: "Привет 😺",
  entities: [
    { type: "custom_emoji", offset: 7, length: 2, id: emojiId },
    { type: "bold", offset: 0, length: 6 },
  ],
});

// Или просто токеном в тексте
await bot.sendMessage({ chat_id: chatId, text: "Привет [e:" + emojiId + "]" });
```

Поддерживаемые типы `entities`: `custom_emoji`, `bold`, `italic`,
`underline`, `strikethrough`, `spoiler`, `code`, `mark`, `sub`, `sup`,
`text_link` (`bot_command` на входе игнорируется). `parse_mode` и `entities`
использовать вместе нельзя.

## Медиа и альбомы

```ts
await bot.sendPhoto({ chat_id: chatId, photo: "https://example.com/a.jpg", caption: "<b>Фото</b>", parse_mode: "HTML" });
await bot.sendDocument({ chat_id: chatId, document: new Blob(["hello"]), caption: "Файл" });
await bot.sendVideo({ chat_id: chatId, video: videoBlob });

// Альбом: 2..10 фото/видео/документов → одно сообщение с attachments[]
await bot.sendMediaGroup({
  chat_id: chatId,
  media: [
    { type: "photo", media: photoBlob1, caption: "Первый" },
    { type: "photo", media: "https://example.com/2.jpg", caption: "Второй" },
    { type: "document", media: pdfBlob },
  ],
});

const file = await bot.getFile({ file_id });
const bytes = await bot.downloadFile(file_id);
```

SDK сам отправляет `Blob`/`File` как `multipart/form-data` (для альбома —
`attach://file0`, `attach://file1`, …).

## Кнопки, callback и inline-режим

```ts
await ctx.reply("Выбери:", {
  reply_markup: {
    inline_keyboard: [[
      { text: "Пинг", callback_data: "ping" },
      { text: "Сайт", url: "https://example.com" },
      { text: "Поиск", switch_inline_query: "query" },
    ]],
  },
});

bot.on("callback_query", async (ctx) => {
  await ctx.answer(`Нажато: ${ctx.data}`);
});

bot.on("inline_query", async (ctx) => {
  await ctx.answer([
    {
      type: "article",
      id: "echo-1",
      title: `Эхо: ${ctx.query}`,
      description: "Отправить от бота",
      input_message_content: {
        message_text: `<b>Инлайн:</b> ${ctx.query}`,
        parse_mode: "HTML",
      },
    },
  ]);
});

// Меню команд
await bot.setMyCommands({
  commands: [
    { command: "start", description: "Начать" },
    { command: "help", description: "Помощь" },
    { command: "echo", description: "Повторить текст", takes_args: true },
  ],
});
```

Кнопки `switch_inline_query_current_chat` вставляют `@bot запрос` в композер
текущего чата. `reply_markup` также поддерживает `reply_keyboard`.

## Все методы `Bot`

`getMe`, `getUpdates` (+ `allowed_updates`), `setWebhook`, `deleteWebhook`,
`getWebhookInfo`, `sendMessage`, `sendRichMessage`, `sendMessageDraft`,
`sendRichMessageDraft`, `sendSticker`, `sendPhoto`, `sendDocument`, `sendVideo`,
`sendMediaGroup`, `forwardMessage`, `copyMessage`, `editMessageText`,
`editMessageReplyMarkup`, `editMessageCaption`, `editMessageMedia`,
`deleteMessage`, `deleteMessages`, `sendChatAction`, `getChat`, `getFile`,
`downloadFile`, `setMyCommands`, `getMyCommands`, `deleteMyCommands`,
`getMyName`/`setMyName`, `getMyDescription`/`setMyDescription`,
`getMyShortDescription`/`setMyShortDescription`,
`getChatMenuButton`/`setChatMenuButton`,
`getMyBalanceVisibility`/`setMyBalanceVisibility`,
`setMyProfilePhoto`/`removeMyProfilePhoto`, `answerCallbackQuery`,
`answerInlineQuery`, `handleUpdate`, `startPolling`, `stopPolling`,
`handleWebhookRequest`, а также кошелёк бота: `getDropsBalance`,
`createDropsPayment`, `getDropsPayment`, `cancelDropsPayment`,
`transferDrops`.

## Legacy: `GomoBot` (WebSocket-события платформы)

`GomoBot` — отдельный класс для прежних событий соцсети (лайки, посты, треды,
presence), не Bot API.

```ts
import { GomoBot } from "@gomo6/bot";

const bot = new GomoBot({ token: process.env.GOMO6_BOT_TOKEN! });

bot.on("ready", () => console.log("Бот запущен"));
bot.on("message", async (ctx) => {
  if (ctx.text === "/ping") await ctx.reply("Pong! 🏓");
});
bot.on("post_created", async (ctx) => {
  console.log(ctx.text, ctx.threadId, ctx.postId);
  await ctx.reply("Комментарий");
});
bot.on("send", async (ctx) => {
  await ctx.reply("Привет");
});

bot.start();
```

События: `ready`, `error`, `disconnected`, `reconnecting`, `message`,
`post_created`, `thread_created`, `like`, `unlike`, `user_online`,
`user_offline`. Прямой доступ через `bot.api` (треды, посты, мессенджер,
доски, лайки, профили) и подписки `subscribeToThread`/`subscribeToBoard`/
`subscribeToFeed`/`subscribeToChat`.

## Примеры

- [`examples/echo-bot.ts`](examples/echo-bot.ts) — демо-бот с rich-постами, чек-листом, таблицами, галереей, альбомом, стикером, кастомными эмодзи и inline-режимом (long polling).
- [`examples/rich-bot.ts`](examples/rich-bot.ts) — rich-сообщение с кнопками,
  стикером, кастомным эмодзи и альбомом.

## Лицензия

MIT

## Bot API 2.0: rich-редактирование, стриминг, клавиатуры и inline 2.0

Версия API: заголовок `X-Gomo6-Bot-Api-Version: 2.0`, `getMe().api_version`.
Всё ниже — только для личных 1:1 чатов (группы/GomoSub/Web App — позже).

### Rich-сообщения: правка, thinking, math, медиа

```ts
// Отправить и запомнить id
const msg = await bot.sendRichMessage({
  chat_id: chatId,
  rich_message: {
    blocks: [
      { type: "thinking", text: "Проверяю факты…" },
      { type: "paragraph", text: "Ответ готов" },
      { type: "code", language: "math", text: "\\frac{-b \\pm \\sqrt{D}}{2a}" },
      { type: "document", url: "g6://document?id=doc", name: "report.pdf", mime: "application/pdf" },
    ],
    media: [
      { id: "doc", type: "document", media: new Blob(["hello"], { type: "text/plain" }), name: "report.pdf" },
    ],
  },
});

// Правка на месте (editMessageText с rich_message)
await bot.editMessageText({
  chat_id: chatId,
  message_id: msg.message_id,
  rich_message: { markdown: "## Обновлено\n\nНовый текст и **жирный**." },
});

// Из CallbackContext (кнопка в rich-сообщении):
// ctx.richMessage — канонический документ из callback_query.message;
// ctx.replyMarkup — inline-клавиатура; ctx.editRich({ markdown: "…" }) — правка.
```

Медиа в rich: `rich_message.media[]` с `id`, `type: "photo"|"video"|"document"`,
`media` (URL / `file_id` / `Blob` → `attach://…`), ссылки в блоках/разметке —
`g6://photo?id=<id>`, `g6://video?id=<id>`, `g6://document?id=<id>`.
Блок `thinking` визуально показывает только анимированные точки; его `text`
используется как `aria-label`/tooltip и plain-fallback.
В `message.rich_message` бот получает канонический документ (в том числе в
`callback_query.message`).

### Draft-стриминг ответов

```ts
// Текстовый черновик (не сохраняется в историю)
await bot.sendMessageDraft({ chat_id: chatId, draft_id: "d1", text: "Печатаю…" });

// Rich-черновик с кнопкой «Стоп» → апдейт message_generation_stopped
await bot.sendRichMessageDraft({
  chat_id: chatId,
  draft_id: "d2",
  can_stop: true,
  rich_message: { blocks: [{ type: "thinking", text: "Думаю…" }] },
});

bot.on("message_generation_stopped", async (ctx) => {
  console.log("пользователь остановил генерацию", ctx.draftId);
  await ctx.bot.sendMessage({ chat_id: ctx.chatId, text: "Остановлено." });
});

// Финал — обычное сообщение; клиент сам убирает черновик.
await bot.sendMessage({ chat_id: chatId, text: "Готово!" });
```

### Клавиатуры v2

```ts
// Inline: copy_text, стили, disabled, deep-link
await bot.sendMessage({
  chat_id: chatId,
  text: "Кнопки",
  reply_markup: {
    inline_keyboard: [[
      { text: "Primary", callback_data: "a", style: "primary" },
      { text: "📋 Скопировать", copy_text: "PROMO-2027" },
      { text: "Disabled", disabled: true },
      { text: "🔗 /messages", url: "/messages" },
    ]],
  },
});

// force_reply + placeholder
await bot.sendMessage({
  chat_id: chatId,
  text: "Ответь на вопрос",
  reply_markup: { force_reply: true, input_field_placeholder: "Напиши ответ…" },
});

// reply-клавиатура: request_user + one_time_keyboard + placeholder
await bot.sendMessage({
  chat_id: chatId,
  text: "Выбери пользователя",
  reply_markup: {
    reply_keyboard: [[{ text: "👤 Выбрать", request_user: { request_id: "pick-1" } }]],
    one_time_keyboard: true,
    input_field_placeholder: "Выбери действие…",
  },
});

bot.on("message", async (ctx) => {
  if (ctx.usersShared?.users?.length) {
    console.log("выбран пользователь:", ctx.usersShared.users[0]);
  }
});
```

### Web Apps (Mini Apps)

```ts
// Кнопка в сообщении (inline / reply / rich-тело)
await bot.sendMessage({
  chat_id: chatId,
  text: "Открой приложение:",
  reply_markup: {
    inline_keyboard: [[
      { text: "🚀 Открыть", web_app: { url: "https://app.example.com/mini" } },
    ]],
  },
});

// Menu button у поля ввода
await bot.setChatMenuButton({
  menu_button: {
    type: "web_app",
    text: "🚀 App",
    web_app: { url: "https://app.example.com/mini" },
  },
});

// Бот получает данные из WebApp.sendData()
bot.on("message", async (ctx) => {
  if (!ctx.webAppData) return;
  console.log(ctx.webAppData.data, ctx.webAppData.button_text);
  await ctx.send("Получил: " + ctx.webAppData.data);
});
```

Страница Web App подключает `/webapp-sdk.js` (совместимое подмножество
`Gomo6.WebApp`; совместимый алиас `window.Telegram.WebApp` оставлен для
существующих Telegram Mini Apps), вызывает `ready()`/`expand()` и
отправляет данные через `Gomo6.WebApp.sendData()` (до 4096 байт).

SDK, типы и React-хуки также входят в `@gomo6/bot`:

```ts
import { getWebApp, getWebAppSdkUrl } from "@gomo6/bot/webapp";
import {
  useWebApp,
  useWebAppInitData,
  useWebAppTheme,
  useMainButton,
  useBackButton,
} from "@gomo6/bot/webapp/react";
```

Скрипт доступен как `/webapp-sdk.js` на Gomo6 или
`node_modules/@gomo6/bot/dist/webapp-sdk.js` (подпуть `@gomo6/bot/webapp-sdk.js`).
CloudStorage в Web App синхронизируется через сервер Gomo6 (per-bot + user):
ключ 1..128 символов `[A-Za-z0-9_-]`, значение ≤ 4096 байт, ≤ 1024 ключей. Для
inline/reply/menu `web_app`-кнопок используется подписанный `initData`
(`user`, `auth_date`, `exp` 15 мин, `aud` origin, `chat_instance`,
`start_param?`, `hash`, `jti`).

Проверка `initData` на сервере бота:

```ts
import { validateWebAppInitData } from "@gomo6/bot";

const data = validateWebAppInitData(rawInitData, process.env.GOMO6_BOT_TOKEN!, {
  expectedOrigin: "https://app.example.com",
  expectedBotUsername: "my_cool_bot", // защита от запуска приложения чужим ботом
});
console.log(data.user?.id, data.bot_username, data.chat_instance);
```

`initData` подписывается ключом, производным от `sha256(bot_token)`:
`HMAC_SHA256(HMAC_SHA256("WebAppData", sha256_hex(token)), data_check_string)`.

**Оплата дропсами внутри Web App.** Бот создаёт платёж через
`createDropsPayment()` и передаёт `payment.id` в приложение; внутри него:

```js
Gomo6.WebApp.openDropsPayment(paymentId, (status) => {
  // "paid" | "cancelled" | "failed"
});
// или через openInvoice с канонической ссылкой g6://:
Gomo6.WebApp.openInvoice(`g6://drops?id=${paymentId}`, (status) => {});
```

Хост открывает нативную шторку дропсов поверх Web App; после оплаты боту
приходит обычный update `drops_payment`, а в приложение — callback и событие
`invoiceClosed`.

Дополнительно хост-мост поддерживает: `setHeaderColor`/`setBackgroundColor`/
`setBottomBarColor`, `expand()`/`requestFullscreen()`/`exitFullscreen()`,
нативные `showAlert`/`showConfirm`/`showPopup` (кнопки `default`/`ok`/`close`/
`destructive`), `refreshInitData()`, `openTelegramLink()` для `g6://`/внутренних
ссылок, `readTextFromClipboard`, `downloadFile`, `shareToStory`,
`safeAreaInset`/`contentSafeAreaInset`. Полная спецификация, ограничения и
URL-политика — в [`docs/wiki/BOT_API.md`](../../docs/wiki/BOT_API.md) (раздел
«Web Apps»).

### Inline 2.0

`answerInlineQuery` принимает `article`, `rich`, `photo`, `video`, `document`,
`sticker`, плюс `switch_pm_text`/`switch_pm_parameter` (кнопка открытия чата с
ботом). Ответ доставляется через Redis pub/sub (до 8 секунд ожидания).

```ts
bot.on("inline_query", async (ctx) => {
  await ctx.answer([
    { type: "article", id: "a1", title: "Текст", input_message_content: { message_text: "Привет" } },
    { type: "rich", id: "r1", title: "Rich", input_message_content: {
        rich_message: { blocks: [{ type: "paragraph", text: "Rich из инлайна" }] },
    } },
    { type: "photo", id: "p1", title: "Фото", photo_url: "https://example.com/pic.jpg", caption: "Фото" },
    { type: "document", id: "d1", title: "PDF", document_url: "https://example.com/doc.pdf" },
    { type: "sticker", id: "s1", title: "Стикер", sticker: stickerId },
  ], { switch_pm_text: "Открыть бота", switch_pm_parameter: "inline" });
});
```

### Демо Echo Bot

`examples/echo-bot.ts` показывает каждую функцию: `/richv2` (правка rich на
месте + `callback_query.message.rich_message`), `/math`, `/richmedia`
(загрузка документа Blob), `/draft`, `/stream` (Стоп), `/keyboard`,
`/force`, `/request` (`request_user` + `users_shared`), `/webapp` (Web App:
кнопка + menu button, тема, `MainButton`/`BackButton`, `sendData` →
`web_app_data`), `/html`, `/buttons`, `/entities` (в т.ч. кликабельный
`[code]`), inline результаты всех типов и `switch_pm`.
