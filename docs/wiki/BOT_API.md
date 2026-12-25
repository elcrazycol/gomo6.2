# Bot API v1 — Gomo6

Боты — отдельные аккаунты с username, оканчивающимся на `bot` (`my_bot`, `witchhutbot`), и токеном `gomo6_bot_...`.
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
| `sendMessage` | `chat_id`, `text`, `parse_mode?: "HTML"` или `entities?`, `reply_to_message_id?`, `client_id?`, `reply_markup?` |
| `sendSticker` | `chat_id`, `sticker` (UUID стикера из каталога или `message.sticker.id`), `reply_to_message_id?`, `reply_markup?`, `client_id?` |
| `sendPhoto` | `chat_id`, `photo` (URL, `file_id` или multipart-файл), `caption?`, `parse_mode?` или `caption_entities?`, `reply_markup?` |
| `sendDocument` | `chat_id`, `document` (URL, `file_id` или multipart-файл), `caption?`, `parse_mode?` или `caption_entities?`, `reply_markup?` |
| `sendVideo` | `chat_id`, `video` (URL, `file_id` или multipart-файл), `caption?`, `parse_mode?` или `caption_entities?`, `reply_markup?` |
| `sendMediaGroup` | `chat_id`, `media[]` (2..10 элементов `{type: "photo"\|"video"\|"document", media, caption?, parse_mode? или caption_entities?}`), `reply_to_message_id?`, `reply_markup?`, `client_id?` |
| `forwardMessage` | `chat_id`, `from_chat_id`, `message_id` — переслать сообщение (с заголовком «Переслано от») |
| `copyMessage` | `chat_id`, `from_chat_id`, `message_id`, `reply_markup?` — скопировать без заголовка пересылки |
| `editMessageText` | `chat_id`, `message_id`, `text`, `parse_mode?` или `entities?`, `reply_markup?` |
| `editMessageReplyMarkup` | `chat_id`, `message_id`, `reply_markup?` (пустой/без поля — убрать клавиатуру) |
| `editMessageCaption` | `chat_id`, `message_id`, `caption?`, `parse_mode?` или `caption_entities?`, `reply_markup?` — подпись к медиа |
| `editMessageMedia` | `chat_id`, `message_id`, `media` (`{type, media, caption?, parse_mode?}`; URL, `file_id` или multipart `attach://file`), `reply_markup?` |
| `deleteMessage` | `chat_id`, `message_id` |
| `deleteMessages` | `chat_id`, `message_ids[]` (1..100, сообщения бота) |
| `sendChatAction` | `chat_id`, `action` (`typing`, `upload_photo`, `record_video`, `upload_video`, `record_voice`, `upload_voice`, `upload_document`, `choose_sticker`, `find_location`, `record_video_note`, `upload_video_note`) |
| `getChat` | `chat_id` → приватный чат и собеседник |
| `getFile` | `file_id` → метаданные файла и `file_path` (`GET /api/v1/bot/file/:file_id` с Bearer-токеном отдаёт байты) |
| `setMyCommands` | `commands: [{command, description, takes_args?}]` (до 100) — меню команд |
| `getMyCommands` | Текущее меню команд |
| `deleteMyCommands` | Очистить меню команд |
| `getMyName` / `setMyName` | Имя бота (`{name}` / `name?`) |
| `getMyDescription` / `setMyDescription` | Описание (до 512 символов) |
| `getMyShortDescription` / `setMyShortDescription` | Короткое описание (до 120 символов) |
| `getChatMenuButton` / `setChatMenuButton` | Кнопка меню: `{type: "default" \| "commands", text?}` |
| `setMyProfilePhoto` / `removeMyProfilePhoto` | Аватар бота: multipart-поле `photo`, URL или `file_id` |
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

Типы: `message`, `edited_message`, `message_deleted`, `my_chat_member`, `callback_query`, `inline_query`,
`chosen_inline_result`, `message_reaction`.
Хранятся 72 часа.

Объект `Message` нормализован под Telegram-подобный вид, но короче:
- `type`: `text`, `photo`, `video`, `document`, `audio`, `voice`, `sticker`;
- у медиа есть `caption`, а также поля `photo[]`, `video`, `document`, `audio`/`voice` (плюс прежний массив `attachments`); пустые `text`/`caption` не добавляются;
- `entities` для форматирования (`bold`, `italic`, `underline`, `strikethrough`, `spoiler`, `text_link`, `bot_command`) и кастомных эмодзи (`custom_emoji`) с UTF-16 offset/length;
- `sticker` для стикер-сообщений;
- `reply_to_message` — вложенный объект сообщения (для ответов; стикер и кастомные эмодзи внутри сохраняются так же);
- `reply_to_message_id` и `edited_at` сохранены для совместимости.

### Стикеры

Стикер приходит отдельным сообщением с `type: "sticker"` и компактным объектом
`sticker` (без пустых `text`/`caption`):

```json
{
  "type": "sticker",
  "sticker": {
    "id": "30000000-0000-0000-0000-000000000001",
    "pack_id": "40000000-0000-0000-0000-000000000001",
    "name": "Кот",
    "url": "/storage/v1/object/emojis/u1/pack/cat.webp",
    "animated": false
  }
}
```

Короче, чем в Telegram: `id`/`pack_id`/`name`/`url`/`animated` вместо
`file_id`/`file_unique_id`/`set_name`/`is_animated` и обёрток. `url` —
относительный путь к картинке в публичном бакете `emojis` (как у клиента).
`forwardMessage`/`copyMessage` сохраняют стикер и его payload.

### Кастомные эмодзи

В тексте кастомный эмодзи остаётся компактным токеном `[e:<id>]` (его можно
просто вернуть в `sendMessage` — клиент отрисует эмодзи), а в `entities`
добавляется сущность с `id` (короче Telegram-овского `custom_emoji_id`):

```json
{
  "text": "Привет [e:30000000-0000-0000-0000-000000000001]",
  "entities": [
    {
      "type": "custom_emoji",
      "offset": 7,
      "length": 40,
      "id": "30000000-0000-0000-0000-000000000001"
    }
  ]
}
```

`offset`/`length` считаются в UTF-16 code units, как в Telegram.

### Отправка кастомных эмодзи

В `sendMessage` / `editMessageText` (и `caption_entities` у медиа) можно передать
`entities` вместо `parse_mode` — бот пишет обычный текст с плейсхолдером, а
сервер сам заменяет диапазон на `[e:<id>]`:

```json
{
  "chat_id": "uuid",
  "text": "Привет 😺",
  "entities": [
    { "type": "custom_emoji", "offset": 7, "length": 2, "id": "30000000-0000-0000-0000-000000000001" }
  ]
}
```

Поддерживаются `custom_emoji`, `bold`, `italic`, `underline`,
`strikethrough`, `spoiler`, `text_link`; `parse_mode` и `entities` вместе
использовать нельзя. Обычный `[e:<id>]` в тексте тоже работает.

### Отправка стикеров и альбомов

```json
{ "chat_id": "uuid", "sticker": "30000000-0000-0000-0000-000000000001" }
```

`sendMediaGroup` принимает 2..10 фото/видео/документов (URL, `file_id` или
`attach://file0` + multipart; SDK сам отправляет `Blob` как multipart).
Альбом возвращается одним сообщением с `attachments[]`; подписи элементов
склеиваются через пустую строку и становятся общей подписью (входящие альбомы
бот тоже получает одним сообщением с `attachments[]`). Для multipart можно
использовать `attach://file0`, `attach://file1` — имена полей совпадают.

`message_reaction` приходит, когда пользователь ставит/убирает реакцию на сообщение
в чате с ботом: `chat`, `message_id`, `user`, `date`, `old_reaction`, `new_reaction`.
`my_chat_member` приходит, когда пользователь начинает или покидает чат с ботом
(`old_chat_member`/`new_chat_member` со статусом `left`/`member`).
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

## Deep links

Ссылка вида `/messages?user=<user_id_бота>&start=<payload>` открывает чат с ботом
и один раз отправляет `/start <payload>` (payload до 64 символов). Например,
`/messages?user=<id>&start=new` для WitchHutBot сразу запускает создание бота.

## Rate limit

Bot API ограничен per-bot: по умолчанию 600 запросов в минуту
(`BOT_API_RATE_LIMIT_PER_MINUTE`). При превышении — `429` с
`parameters.retry_after`.

## Ограничения

- Только личные 1:1 чаты; группы и каналы не поддерживаются.
- Голосовые/аудио, платежи, игры, мини-приложения и стикер-паки — вне scope.
- HTML-форматирование: `b/strong`, `i/em`, `u`, `s/strike/del`, `tg-spoiler`, `a[href]`, `br`.

## WitchHutBot

См. [WITCHHUT_BOT.md](WITCHHUT_BOT.md) — первый бот платформы (аналог BotFather).
