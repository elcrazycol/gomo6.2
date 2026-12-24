# Bot API v1 — Gomo6

Боты — отдельные аккаунты (`username_bot`) с токеном `gomo6_bot_...`.
Токен действителен **только** для `/api/v1/bot/:method`; общий REST его не
принимает.

## Аутентификация

```
Authorization: Bearer gomo6_bot_<token>
```

Все методы принимают `GET` или `POST`. Параметры можно передавать в JSON-теле
или query string. Ответы:

```json
{ "ok": true, "result": ... }
{ "ok": false, "error_code": 400, "description": "..." }
```

## Методы (фаза 1)

| Метод | Описание |
|---|---|
| `getMe` | Информация о боте |
| `getUpdates` | Long polling (`offset`, `limit` 1..100, `timeout` 0..50 сек) |
| `setWebhook` | `url` (только https, публичный IP), `secret_token?`, `allowed_updates?`, `drop_pending_updates?` |
| `deleteWebhook` | `drop_pending_updates?` |
| `getWebhookInfo` | URL, очередь, последние ошибки/доставка |
| `sendMessage` | `chat_id`, `text`, `parse_mode?: "HTML"`, `reply_to_message_id?`, `client_id?`, `reply_markup?` |
| `sendPhoto` | `chat_id`, `photo` (URL, `file_id` или multipart-файл), `caption?`, `parse_mode?`, `reply_markup?` |
| `sendDocument` | `chat_id`, `document` (URL, `file_id` или multipart-файл), `caption?`, `parse_mode?`, `reply_markup?` |
| `sendVideo` | `chat_id`, `video` (URL, `file_id` или multipart-файл), `caption?`, `parse_mode?`, `reply_markup?` |
| `forwardMessage` | `chat_id`, `from_chat_id`, `message_id` — переслать сообщение (с заголовком «Переслано от») |
| `copyMessage` | `chat_id`, `from_chat_id`, `message_id`, `reply_markup?` — скопировать без заголовка пересылки |
| `editMessageText` | `chat_id`, `message_id`, `text`, `parse_mode?`, `reply_markup?` |
| `editMessageReplyMarkup` | `chat_id`, `message_id`, `reply_markup?` (пустой/без поля — убрать клавиатуру) |
| `editMessageCaption` | `chat_id`, `message_id`, `caption?`, `parse_mode?`, `reply_markup?` — подпись к медиа |
| `editMessageMedia` | `chat_id`, `message_id`, `media` (`{type, media, caption?, parse_mode?}`; URL, `file_id` или multipart `attach://file`), `reply_markup?` |
| `deleteMessage` | `chat_id`, `message_id` |
| `deleteMessages` | `chat_id`, `message_ids[]` (1..100, сообщения бота) |
| `sendChatAction` | `chat_id`, `action: "typing"` |
| `getChat` | `chat_id` → приватный чат и собеседник |
| `getFile` | `file_id` → метаданные файла и `file_path` (`GET /api/v1/bot/file/:file_id` с Bearer-токеном отдаёт байты) |
| `setMyCommands` | `commands: [{command, description}]` (до 100) — меню команд |
| `getMyCommands` | Текущее меню команд |
| `deleteMyCommands` | Очистить меню команд |
| `answerCallbackQuery` | `callback_query_id`, `text?`, `show_alert?`, `url?` — ответ на нажатие inline-кнопки |
| `answerInlineQuery` | `inline_query_id`, `results[]`, `cache_time?`, `is_personal?`, `next_offset?` — ответ на `@bot запрос` |

`chat_id` — id личного диалога (`conversation_id`). Боты работают только в
1:1-чатах; создать диалог с пользователем первым бот не может — пользователь
должен начать переписку сам.

## Обновления (updates)

```json
{
  "update_id": 123,
  "message": {
    "message_id": "uuid",
    "conversation_id": "uuid",
    "date": 1798115200,
    "chat": { "id": "uuid", "type": "private", "user": { "id": "uuid", "is_bot": false, "username": "alice", "first_name": "alice" } },
    "from": { "id": "uuid", "is_bot": false, "username": "alice", "first_name": "alice" },
    "text": "Привет",
    "type": "text"
  }
}
```

Типы: `message`, `edited_message`, `message_deleted`, `callback_query`, `inline_query`,
`chosen_inline_result` (бот узнаёт, какой inline-результат выбрал пользователь).
Хранятся 72 часа.
`getUpdates` с `offset` подтверждает все обновления с `update_id < offset`.
Если установлен webhook, `getUpdates` возвращает `409` — сначала
`deleteWebhook`.

Webhook получает JSON-объект update на `POST`, заголовок
`X-Gomo6-Bot-Secret: <secret_token>`, ждёт 2xx; при ошибке — до 3 попыток с
backoff, ошибки видны в `getWebhookInfo`. URL обязан быть `https://` и
резолвиться в публичный IP.

## Команды

`setMyCommands` сохраняет меню; мессенджер показывает его пользователю при вводе
`/` в чате с ботом. `takes_args: false` (по умолчанию) — клик сразу отправляет
`/command`; `takes_args: true` — подставляет `/command ` и ждёт аргументы
(стрелки/Enter/Tab работают так же).
Входящие сообщения с командой содержат entity:

```json
"entities": [{ "type": "bot_command", "offset": 0, "length": 6 }]
```

```ts
await bot.setMyCommands({
  commands: [
    { command: "start", description: "Начать" },
    { command: "help", description: "Помощь" },
    { command: "echo", description: "Повторить текст", takes_args: true },
  ],
});
```

## Кнопки и callback

`sendMessage` принимает `reply_markup`:

```json
{
  "inline_keyboard": [[
    { "text": "Нажми", "callback_data": "ping" },
    { "text": "Сайт", "url": "https://example.com" }
  ]]
}
```

Кнопки поддерживают `callback_data`, `url`, `switch_inline_query` и
`switch_inline_query_current_chat` (вставка `@bot запрос` в композер текущего
чата; в 1:1-режиме оба варианта работают как текущий чат).

Нажатие `callback_data` создаёт боту update `callback_query` (`id`, `from`,
`message`, `data`). Бот отвечает `answerCallbackQuery` — пользователь видит
toast/alert в реальном времени. Reply-клавиатура:

```json
{ "reply_keyboard": [[{ "text": "Да" }, { "text": "Нет" }]], "resize_keyboard": true }
```

Она показывается над композером; нажатие отправляет текст кнопки обычным
сообщением. Убрать — `{ "remove_keyboard": true }`.

## Inline-режим

Пользователь печатает `@username_bot запрос` в композере; бот получает update
`inline_query` (`id`, `from`, `query`, `offset`) и отвечает `answerInlineQuery`
с `article`-результатами. Клиент показывает подсказки над композером; выбор
отправляет `input_message_content.message_text` в чат от имени бота и присылает
боту update `chosen_inline_result` (`result_id`, `from`, `query`, `message_id`,
`conversation_id`). При непустом `next_offset` в меню есть «Показать ещё»;
ответы кэшируются на `cache_time` секунд для того же пользователя/запроса.

```json
{
  "type": "article",
  "id": "echo-1",
  "title": "Эхо: привет",
  "description": "Отправить от бота",
  "input_message_content": { "message_text": "<b>Инлайн:</b> привет", "parse_mode": "HTML" }
}
```

## Форматирование

`parse_mode: "HTML"` поддерживает `b/strong`, `i/em`, `u`, `s/strike/del`,
`tg-spoiler`, `a[href]` (http/https/mailto/tel), `br`. Входящие сообщения боту
приходят читаемым текстом.

## SDK

```ts
import { Bot } from "@gomo6/bot";

const bot = new Bot({ token: process.env.GOMO6_BOT_TOKEN!, baseUrl: "http://localhost:8080" });

bot.command("start", (ctx) => ctx.reply("Привет!"));
bot.on("message", async (ctx) => {
  await ctx.sendChatAction("typing");
  await ctx.reply(`Эхо: ${ctx.text}`);
});

await bot.startPolling();
```

Webhook-режим: `bot.handleWebhookRequest(request)` (Fetch API `Request` →
`Response`), секрет проверяется по `X-Gomo6-Bot-Secret`.

## Ограничения фазы 1

- Только текст + HTML-форматирование, ответы, редактирование, удаление.
- Только личные 1:1 чаты; группы, inline-режим, клавиатуры и callback-кнопки —
  следующие фазы.
