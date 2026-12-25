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

Требуется Node.js 18+ (или любой рантайм с `fetch`/`FormData`/`FormData`+`Blob`).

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

Токен действует только на `/api/v1/bot/:method`. Не коммитьте его и не
передавайте в браузерный код; храните в `GOMO6_BOT_TOKEN`. При утечке —
`POST /api/v1/bots/:id/regenerate-token`.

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
- `chosen_inline_result`, `message_reaction`, `my_chat_member`;
- `update` — сырой update; `error` — ошибки обработчиков/сети.

`ctx` у сообщения: `reply`, `send`, `replyWithPhoto`, `replyWithDocument`,
`replyWithVideo`, `replyWithSticker`, `replyWithMediaGroup`,
`replyWithRichMessage`, `sendRichMessage`, `edit`, `delete`,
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
    '<tg-button-row align="center">',
    '  <tg-button type="url" style="success" url="https://example.com">Открыть</tg-button>',
    '  <tg-button type="callback_data" data="more">Ещё</tg-button>',
    "</tg-button-row>",
  ].join("\n"),
});
```

Сырой `<tg-button-row>` в Markdown должен начинаться с новой строки.

### HTML

```ts
await bot.sendRichMessage({
  chat_id: chatId,
  rich_message: {
    html: `
      <h2>Заголовок</h2>
      <p>Текст <b>жирный</b>, <i>курсив</i>, <u>подчёркнутый</u>,
      <s>зачёркнутый</s>, <mark>маркер</mark>, <tg-spoiler>спойлер</tg-spoiler>,
      <a href="https://example.com">ссылка</a>,
      <tg-emoji emoji-id="em-1">👍</tg-emoji></p>
      <ul><li>один</li><li><input type="checkbox" checked>готово</li></ul>
      <blockquote>Цитата<cite>Автор</cite></blockquote>
      <pre><code class="language-python">print(1)</code></pre>
      <hr/>
      <figure><img src="https://example.com/a.jpg"/><figcaption>Фото</figcaption></figure>
      <tg-collage>
        <img src="https://example.com/1.jpg"/><img src="https://example.com/2.jpg"/>
        <figcaption>Коллаж</figcaption>
      </tg-collage>
      <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td><b>2</b></td></tr></table>
      <tg-button-row align="center">
        <tg-button type="url" style="success" url="https://example.com">Сайт</tg-button>
        <tg-button type="copy_text" text="copy me">Копировать</tg-button>
      </tg-button-row>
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

Кнопки тела: ровно одно действие — `url` (http/https), `callback_data` (≤64),
`copy_text` (≤512) или `switch_inline_query` (≤256); `style`:
`primary`/`success`/`danger`/`link`; `disabled`. Нажатие `callback_data` шлёт
боту `callback_query` (валидируется сервером по телу сообщения).

Лимиты: 100 блоков, 12 000 символов текста, 24 медиа, 8 кнопок в ряду, 40
кнопок, таблица ≤8 колонок × 50 строк, JSON ≤30 000 символов. Rich-сообщение
нельзя редактировать (`editMessageText` → 400); `forwardMessage`/`copyMessage`
его сохраняют.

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
`underline`, `strikethrough`, `spoiler`, `text_link` (`bot_command` на входе
игнорируется). `parse_mode` и `entities` использовать вместе нельзя.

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

`getMe`, `getUpdates`, `setWebhook`, `deleteWebhook`, `getWebhookInfo`,
`sendMessage`, `sendRichMessage`, `sendSticker`, `sendPhoto`, `sendDocument`,
`sendVideo`, `sendMediaGroup`, `forwardMessage`, `copyMessage`,
`editMessageText`, `editMessageReplyMarkup`, `editMessageCaption`,
`editMessageMedia`, `deleteMessage`, `deleteMessages`, `sendChatAction`,
`getChat`, `getFile`, `downloadFile`, `setMyCommands`, `getMyCommands`,
`deleteMyCommands`, `getMyName`/`setMyName`,
`getMyDescription`/`setMyDescription`,
`getMyShortDescription`/`setMyShortDescription`,
`getChatMenuButton`/`setChatMenuButton`,
`setMyProfilePhoto`/`removeMyProfilePhoto`, `answerCallbackQuery`,
`answerInlineQuery`, `handleUpdate`, `startPolling`, `stopPolling`,
`handleWebhookRequest`.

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
