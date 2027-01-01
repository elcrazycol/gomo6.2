# Bot API v2.0 — Gomo6

> **Нейминг Gomo6:** канонические ссылки — `g6://photo|video|document|emoji?id=…`,
> канонические rich-теги — `<g6-button-row>`, `<g6-button>`, `<g6-emoji>`,
> `<g6-spoiler>`, `<g6-thinking>`, `<g6-document>`, `<g6-collage>`,
> `<g6-slideshow>`, `<g6-time>`. Старые `tg://` и `<tg-*>` принимаются только
> как legacy-алиасы.

> **Bot API 2.0 (ветка `1jan2027`) — только личные 1:1 чаты.** Новое в 2.0:
> редактирование rich-сообщений, `sendMessageDraft`/`sendRichMessageDraft` +
> отмена генерации, блоки `thinking`, `document` и math-рендер, медиа внутри
> rich (`rich_message.media`), богатые inline-кнопки и reply-клавиатуры
> (`copy_text`, стили, `disabled`, deep-link, `force_reply`,
> `request_user`), Inline 2.0 (`rich/photo/video/document/sticker`,
> `switch_pm`, ответ через Redis pub/sub до 8 с), **Web Apps (Mini Apps)** —
> `web_app`-кнопки/меню, `initData` с HMAC и `web_app_data` — и заголовок
> версии `X-Gomo6-Bot-Api-Version: 2.0`. Группы и GomoSub — вне этого этапа.

Полное руководство по созданию и использованию ботов в Gomo6: токен и
аутентификация, получение обновлений (long polling и webhook), методы,
сообщения, стикеры, кастомные эмодзи, альбомы, отправка `entities`, rich-сообщения
(аналог Telegram Rich Messages), Web Apps (Mini Apps), команды, inline-кнопки,
callback/inline-режим и SDK `@gomo6/bot`.

Документ написан так, чтобы им могли пользоваться и люди, и AI-агенты. В конце
есть краткий **AI Quick Reference** со схемами и чек-листами.

Онлайн-версия этой страницы на сайте документации:
[**docs.gomo6.wtf/bots**](https://docs.gomo6.wtf/bots).

## 1. Создание бота и токен

Бот — отдельный аккаунт с username, оканчивающимся на `bot` (`my_bot`,
`witchhutbot`), и токеном вида `gomo6_bot_...`.

### Через @witchhutbot (быстрее всего)

Откройте чат с официальным ботом
[**@witchhutbot**](https://gomo6.wtf/messages?user=0ce5216b-3aba-4216-925c-76dca0b12d2a&start=new)
и отправьте `/new` (или `/start`). WitchHutBot спросит username, создаст
аккаунт бота и один раз покажет токен. Он же умеет менять имя, описание,
аватар, команды, перевыпускать токен и удалять бота — см.
[WITCHHUT_BOT.md](https://github.com/elcrazycol/gomo6.2/blob/main/docs/wiki/WITCHHUT_BOT.md).

### Через dev-дашборд

1. Откройте `https://dev.gomo6.wtf/bots` и войдите своим аккаунтом.
2. Нажмите «Создать бота».
3. Введите username (латиница, цифры, `_`, обязательно суффикс `bot`;
   regex: `^[a-zA-Z0-9][a-zA-Z0-9_]*bot$`), при желании — отображаемое имя и
   описание.
4. Скопируйте токен: он показывается **один раз**.

Ограничения: не более **5 ботов** на аккаунт; username уникален среди
пользователей.

### Через REST (под аккаунтом владельца)

```http
POST /api/v1/bots
Authorization: Bearer <user_jwt>
Content-Type: application/json

{ "username": "my_bot", "display_name": "My Bot", "description": "Помощник" }
```

Ответ `201`:

```json
{
  "success": true,
  "data": {
    "id": "uuid-бота",
    "owner_id": "uuid-владельца",
    "user_id": "uuid-аккаунта-бота",
    "username": "my_bot",
    "display_name": "My Bot",
    "is_active": true,
    "token": "gomo6_bot_..."
  }
}
```

Управление: `GET /api/v1/bots`, `GET /api/v1/bots/:id`,
`PUT /api/v1/bots/:id`, `POST /api/v1/bots/:id/toggle`,
`POST /api/v1/bots/:id/regenerate-token` (старый токен сразу становится
недействителен), `DELETE /api/v1/bots/:id`.

### Безопасность токена

- Токен действует **только** на `/api/v1/bot/:method` и `/api/v1/bot/file/:file_id`.
  Обычный REST его не принимает.
- Не вставляйте токен в клиентский код, репозиторий, логи и сообщения. Храните
  в секретах (`GOMO6_BOT_TOKEN`).
- Если токен утёк — сразу `regenerate-token`.
- Webhook-секрет (`X-Gomo6-Bot-Secret`) проверяйте на каждом запросе.

## 2. Базовый протокол Bot API

```
Authorization: Bearer gomo6_bot_<token>
```

Все методы доступны через `POST` или `GET` на `/api/v1/bot/<method>`.
Каждый ответ содержит заголовок `X-Gomo6-Bot-Api-Version: 2.0`, а `getMe`
возвращает поле `api_version`.
Параметры можно передавать:

- JSON-телом (`Content-Type: application/json`) — основной способ;
- query string (`?chat_id=...&text=...`);
- `multipart/form-data` — для загрузки файлов (`photo`, `document`, `video`,
  `audio`, `voice`, `media`, `photo` аватара и т. д.), поля-объекты передавайте
  JSON-строкой.

Успех:

```json
{ "ok": true, "result": { } }
```

Ошибка:

```json
{ "ok": false, "error_code": 400, "description": "chat_id is required" }
```

Лимит запросов: по умолчанию **600 запросов в минуту на бота**
(`BOT_API_RATE_LIMIT_PER_MINUTE`). При превышении — `429` с
`parameters.retry_after`.

Боты работают **только в личных 1:1 чатах**. Бот не может начать диалог
первым — пользователь должен сам открыть чат с ботом (например, через
`/messages?user=<user_id_бота>` или deep link). `chat_id` — это
`conversation_id` личного диалога.

## 3. Получение обновлений (updates)

Обновления хранятся **72 часа**. Типы:

`message`, `edited_message`, `message_deleted`, `my_chat_member`,
`callback_query`, `inline_query`, `chosen_inline_result`, `message_reaction`,
`drops_payment`, `message_generation_stopped`.

### Long polling

### Единый событийный слой (1:1)

Все обновления личных чатов проходят через одну очередь `bot_updates`
(`update_id` — монотонный BIGSERIAL, TTL 72 часа): `message`,
`edited_message`, `message_deleted`, `message_reaction`, `my_chat_member`,
`callback_query`, `inline_query`, `chosen_inline_result`, `drops_payment`,
`message_generation_stopped`. На каждый тип действует `allowed_updates`
(пустой список = все типы). Любой апдейт доставляется либо long polling
(`getUpdates`), либо webhook (не одновременно: при активном webhook
`getUpdates` отвечает `409`); webhook подписывается `X-Gomo6-Bot-Secret` и
повторяется до 5 раз с экспоненциальным backoff. Эфемерные draft-обновления
(`sendMessageDraft`/`sendRichMessageDraft`) идут отдельным WS-каналом клиента и
в очередь `bot_updates` не пишутся — их завершение фиксируется апдейтом
`message_generation_stopped`.

`getUpdates`: `offset?`, `limit?` (1..100, по умолчанию 100), `timeout?`
(0..50 сек, long poll), `allowed_updates?` (дополнительный фильтр типов на этот
вызов; пустой список = все разрешённые типы).

```http
POST /api/v1/bot/getUpdates
Authorization: Bearer gomo6_bot_...

{ "offset": 123, "limit": 100, "timeout": 25 }
```

`offset` подтверждает все обновления с `update_id < offset` и возвращает
следующие. Если установлен webhook, `getUpdates` вернёт `409` — сначала
`deleteWebhook`.

### Webhook

`setWebhook`: `url`, `secret_token?`, `allowed_updates?`,
`drop_pending_updates?`.

```json
{
  "url": "https://bot.example.com/gomo6/webhook",
  "secret_token": "my-long-random-secret",
  "allowed_updates": ["message", "callback_query"],
  "drop_pending_updates": true
}
```

Ответ: `{ "url": "...", "secret_token": "..." }` (если секрет не передан,
сервер сгенерирует его).

- URL обязан быть `https://` и резолвиться в публичный IP.
- На каждый `POST` сервер шлёт JSON-объект update и заголовок
  `X-Gomo6-Bot-Secret: <secret_token>`. Отвечайте `2xx` быстро; ошибка — до 5
  попыток с экспоненциальным backoff (1, 2, 4, 8 с).
- `getWebhookInfo` → URL, `pending_update_count`, последние ошибки и доставка,
  `allowed_updates`.
- `deleteWebhook`: `drop_pending_updates?`.

SDK: `bot.handleWebhookRequest(request)` (Fetch API `Request` → `Response`) сам
проверяет секрет и диспатчит update.

### Пример update

```json
{
  "update_id": 123,
  "message": {
    "message_id": "uuid",
    "conversation_id": "uuid",
    "date": 1798115200,
    "chat": {
      "id": "uuid",
      "type": "private",
      "user": { "id": "uuid", "is_bot": false, "username": "alice", "first_name": "alice" }
    },
    "from": { "id": "uuid", "is_bot": false, "username": "alice", "first_name": "alice" },
    "text": "Привет",
    "type": "text"
  }
}
```

### Объект Message

Нормализован под Telegram-подобный вид, но короче:

| Поле | Описание |
|---|---|
| `message_id` | UUID сообщения |
| `conversation_id` | UUID диалога (совпадает с `chat.id`) |
| `date` | Unix-время отправки |
| `chat` | `{ id, type: "private", user }` |
| `from` | `{ id, is_bot, username, first_name }` |
| `type` | `text`, `photo`, `video`, `document`, `audio`, `voice`, `sticker`, `rich` |
| `text` | Текст (`text`/`rich` — читаемый plain-text fallback; для медиа — подпись-дубль) |
| `caption` | Подпись медиа/стикера (пустые поля не добавляются) |
| `entities` | Форматирование и кастомные эмодзи (UTF-16 `offset`/`length`) |
| `sticker` | Компактный стикер `{ id, pack_id, name, url, animated }` |
| `attachments` | Вложения медиа/альбома: `file_id`, `type`, `name`, `size`, `mime` |
| `photo[]` / `video` / `document` / `audio` / `voice` | Telegram-подобные медиа-объекты (плюс прежний `attachments`) |
| `reply_to_message_id` / `reply_to_message` | Ответ на сообщение; вложенное сообщение сохраняет стикеры/эмодзи |
| `edited_at` | Время редактирования |
| `reply_markup` | Кнопки (если есть) |
| `rich_message` | Канонический rich-документ `{v, blocks}` (для `type: "rich"`, в т.ч. в `callback_query.message`) |
| `users_shared` | Ответ на reply-кнопку `request_user`: `{request_id?, users: [{id, username, is_bot}]}` |
| `web_app_data` | Данные из Web App (`sendData`): `{data, button_text}` (тип сообщения `web_app_data`, приходит в update `message`) |

Типы `entities`: `bold`, `italic`, `underline`, `strikethrough`, `spoiler`,
`code`, `mark`, `sub`, `sup`, `text_link`, `bot_command`, `custom_emoji`
(с полем `id`).

## 4. Методы

### Информация и обновления

| Метод | Параметры / описание |
|---|---|
| `getMe` | Информация о боте (`id`, `is_bot`, `username`, `first_name`, `description`, `api_version`, `supports_inline_queries`; группы отключены) |
| `getUpdates` | `offset?`, `limit?`, `timeout?`, `allowed_updates?` — long polling |
| `setWebhook` | `url`, `secret_token?`, `allowed_updates?`, `drop_pending_updates?` |
| `deleteWebhook` | `drop_pending_updates?` |
| `getWebhookInfo` | Состояние webhook |

### Сообщения

| Метод | Параметры / описание |
|---|---|
| `sendMessage` | `chat_id`, `text`, `parse_mode?: "HTML"` **или** `entities?`, `reply_to_message_id?`, `client_id?`, `reply_markup?` |
| `sendRichMessage` | `chat_id`, `rich_message` (`{markdown}` / `{html}` / `{blocks}` — ровно одно, плюс `media[]` для `g6://photo?id=…` / `g6://video?id=…` / `g6://document?id=…`), `reply_to_message_id?`, `reply_markup?`, `client_id?` |
| `sendMessageDraft` | `chat_id`, `draft_id`, `text?`, `parse_mode?`/`entities?`, `can_stop?`, `reply_to_message_id?` — эфемерный черновик (не сохраняется в историю) |
| `sendRichMessageDraft` | `chat_id`, `draft_id`, `rich_message`, `can_stop?`, `reply_to_message_id?` — эфемерный rich-черновик |
| `sendSticker` | `chat_id`, `sticker` (UUID из каталога или `message.sticker.id`), `reply_to_message_id?`, `reply_markup?`, `client_id?` |
| `sendPhoto` | `chat_id`, `photo` (URL, `file_id` или multipart-файл), `caption?`, `parse_mode?` или `caption_entities?`, `reply_to_message_id?`, `reply_markup?`, `client_id?` |
| `sendDocument` | то же с `document` |
| `sendVideo` | то же с `video` |
| `sendMediaGroup` | `chat_id`, `media[]` (2..10: `{type: "photo"\|"video"\|"document", media, caption?, parse_mode? или caption_entities?}`), `reply_to_message_id?`, `reply_markup?`, `client_id?` |
| `forwardMessage` | `chat_id`, `from_chat_id`, `message_id` — пересылка с заголовком «Переслано от» |
| `copyMessage` | `chat_id`, `from_chat_id`, `message_id`, `reply_markup?` — копия без заголовка |
| `editMessageText` | `chat_id`, `message_id`, `text` + `parse_mode?`/`entities?` **или** `rich_message` (правка rich на месте), `reply_markup?` |
| `editMessageReplyMarkup` | `chat_id`, `message_id`, `reply_markup?` (пустой/без клавиатуры — убрать) |
| `editMessageCaption` | `chat_id`, `message_id`, `caption?`, `parse_mode?` или `caption_entities?`, `reply_markup?` |
| `editMessageMedia` | `chat_id`, `message_id`, `media` (`{type, media, caption?, parse_mode?}`; URL, `file_id` или multipart `attach://file`), `reply_markup?` |
| `deleteMessage` | `chat_id`, `message_id` |
| `deleteMessages` | `chat_id`, `message_ids[]` (1..100 сообщений бота) |
| `sendChatAction` | `chat_id`, `action` (`typing`, `upload_photo`, `record_video`, `upload_video`, `record_voice`, `upload_voice`, `upload_document`, `choose_sticker`, `find_location`, `record_video_note`, `upload_video_note`) |
| `getChat` | `chat_id` → приватный чат и собеседник |
| `getFile` | `file_id` → метаданные и `file_path`; байты: `GET /api/v1/bot/file/:file_id` с Bearer-токеном |

### Настройки и меню

| Метод | Параметры / описание |
|---|---|
| `setMyCommands` | `commands: [{command, description, takes_args?}]` (до 100) |
| `getMyCommands` / `deleteMyCommands` | Меню команд |
| `getMyName` / `setMyName` | Имя бота (`name?`) |
| `getMyDescription` / `setMyDescription` | Описание (до 512 символов) |
| `getMyShortDescription` / `setMyShortDescription` | Короткое описание (до 120 символов) |
| `getChatMenuButton` / `setChatMenuButton` | `{type: "default" \| "commands" \| "web_app", text?, web_app?: {url}}` |
| `setMyProfilePhoto` / `removeMyProfilePhoto` | Аватар: multipart `photo`, URL или `file_id` |
| `getMyBalanceVisibility` / `setMyBalanceVisibility` | Показ баланса бота в профиле и карточке чата: `{ show_drops_balance: boolean }` (по умолчанию выключен) |

### Callback и inline

| Метод | Параметры / описание |
|---|---|
| `answerCallbackQuery` | `callback_query_id`, `text?`, `show_alert?`, `url?` |
| `answerInlineQuery` | `inline_query_id`, `results[]`, `cache_time?`, `is_personal?`, `next_offset?` |

### Дропсы (кошелёк бота)

У бота есть кошелёк в дропсах (аккаунт `bots.user_id`). Бот не печатает дропсы:
он получает их только через подтверждённые пользователем запросы и может
выплачивать обратно.

| Метод | Параметры / описание |
|---|---|
| `getDropsBalance` | Баланс кошелька бота: `{ drops, currency }` |
| `createDropsPayment` | `chat_id`, `amount`, `description?`, `payload?`, `idempotency_key?`, `expires_in?` (по умолчанию 600 сек) → pending-запрос |
| `getDropsPayment` | `payment_id` → статус запроса (`pending`, `paid`, `declined`, `expired`, `cancelled`) |
| `cancelDropsPayment` | `payment_id` — отменить pending-запрос |
| `transferDrops` | `chat_id`, `amount`, `description?`, `idempotency_key` (обязателен) — выплата пользователю из баланса бота |

Чтобы пользователь оплатил запрос, отправьте сообщение с inline-кнопкой:

```json
{
  "inline_keyboard": [[{
    "text": "Играть за 50 дропсов",
    "drops_payment_id": "uuid-созданного-запроса"
  }]]
}
```

При нажатии откроется шторка подтверждения; списание произойдёт только после
явного согласия пользователя. Ту же шторку можно открыть из Web App через
`Gomo6.WebApp.openDropsPayment(payment_id, callback)` — см. раздел «Web Apps». После оплаты/отказа/истечения боту приходит
обновление `drops_payment` (если оно разрешено в `allowed_updates`; пустой
список = все типы). Выплата `transferDrops` идемпотентна по `idempotency_key`:
повторный вызов с тем же ключом возвращает исходную операцию без второго
списания. Выплачивать можно только участнику личного чата с ботом и не больше
баланса бота.

## 5. Отправка сообщений и форматирование

### `parse_mode: "HTML"`

`sendMessage`, подписи медиа и `editMessageText`/`editMessageCaption`
поддерживают HTML-теги:

- `<b>`, `<strong>` — жирный;
- `<i>`, `<em>` — курсив;
- `<u>` — подчёркнутый;
- `<s>`, `<strike>`, `<del>` — зачёркнутый;
- `<code>` — моноширинный фрагмент (клик по нему копирует текст в буфер);
- `<mark>` — маркер, `<sub>` / `<sup>` — нижний/верхний индекс;
- `<g6-spoiler>` — спойлер (`<tg-spoiler>`, `<spoiler>` и
  `<span class="tg-spoiler">` приняты как алиасы);
- `<g6-emoji emoji-id="…">👍</g6-emoji>` — кастомный эмодзи (`<tg-emoji>`
  принят как алиас; можно также `[e:<id>]` или entity `custom_emoji`);
- `<a href="...">` — ссылка (`http`, `https`, `mailto`, `tel`);
- `<br>` — перенос строки.

### `entities` (вместо `parse_mode`)

Можно передать компактные сущности. `entities` и `parse_mode` **взаимоисключающие**.
Поддерживаются типы: `custom_emoji`, `bold`, `italic`, `underline`,
`strikethrough`, `spoiler`, `code`, `mark`, `sub`, `sup`, `text_link`
(`bot_command` на входе игнорируется).
`offset`/`length` — в UTF-16 code units.

```json
{
  "chat_id": "uuid",
  "text": "Привет 😺 мир",
  "entities": [
    { "type": "custom_emoji", "offset": 7, "length": 2, "id": "em-1" },
    { "type": "bold", "offset": 10, "length": 3 }
  ]
}
```

Для `custom_emoji` сервер сам заменяет диапазон на токен `[e:<id>]`; можно
также писать `[e:<id>]` прямо в тексте. Для `text_link` укажите `url`.

### Кнопки `reply_markup`

Inline-клавиатура (до 10 рядов, 1..8 кнопок в ряду, до 100 кнопок всего, текст
1..64 символа, `callback_data` до 64 байт):

```json
{
  "inline_keyboard": [[
    { "text": "Нажми", "callback_data": "ping" },
    { "text": "Сайт", "url": "https://example.com" }
  ]]
}
```

Типы кнопок: `callback_data`, `url` (http/https **или** корневой deep-link
Gomo6, например `/messages?user=…`), `web_app` (`{"url": "https://…"}` —
открывает Web App), `copy_text` (до 256 символов), `switch_inline_query`,
`switch_inline_query_current_chat` (до 256 символов), `drops_payment_id`. Оформление: `style` (`primary|success|danger|link`),
`disabled: true` — неактивная кнопка без действия. Ровно одно действие на
кнопку (у `disabled` действия нет). Пустой `inline_keyboard: []` убирает
клавиатуру.

Reply-клавиатура:

```json
{
  "reply_keyboard": [[
    { "text": "👤 Выбрать пользователя", "request_user": { "request_id": "pick-1" } },
    { "text": "Да" }
  ]],
  "resize_keyboard": true,
  "one_time_keyboard": true,
  "input_field_placeholder": "Выбери действие…"
}
```

Она показывается над композером; нажатие обычной кнопки отправляет её текст
как сообщение. `one_time_keyboard` скрывает клавиатуру после первого нажатия.
`request_user` открывает поиск пользователей, после выбора приходит сообщение с
`users_shared` (`request_id`, `users[]`). Кнопка может быть и `web_app`
(`{"text": "Открыть", "web_app": {"url": "https://…"}}`) — открывает Web App.
Убрать — `{ "remove_keyboard": true }`.

`force_reply` (отдельный вид разметки, без кнопок):

```json
{ "force_reply": true, "input_field_placeholder": "Напиши ответ боту…" }
```

Поле ввода получает плейсхолдер и фокус для ответа; после первого сообщения
пользователя подсказка снимается.

## 6. Стикеры и кастомные эмодзи

Стикеры — отдельные объекты (паки/каталог), **не** кастомные эмодзи. Кастомный
эмодзи — inline-токен в тексте.

### Входящие стикеры

Стикер приходит отдельным сообщением с `type: "sticker"` и компактным объектом
`sticker`:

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

`url` — относительный путь к картинке в публичном бакете `emojis`.
`forwardMessage`/`copyMessage` сохраняют стикер и его payload.

### Отправка стикера

```json
{ "chat_id": "uuid", "sticker": "30000000-0000-0000-0000-000000000001" }
```

`sticker` — UUID из каталога или `message.sticker.id`. Сервер сам подставляет
канонический payload с учётом видимости пака.

### Входящие кастомные эмодзи

В тексте остаётся токен `[e:<id>]` (его можно вернуть в `sendMessage` — клиент
отрисует эмодзи), а в `entities` добавляется сущность:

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

### Отправка кастомных эмодзи

1. Через `entities` с `type: "custom_emoji"` (см. выше).
2. Через `[e:<id>]` прямо в тексте (включая `parse_mode` и rich-сообщения).
3. В rich-разметке: `![👍](g6://emoji?id=<uuid>)` или `<g6-emoji emoji-id="<uuid>">👍</g6-emoji>`.

## 7. Медиа, альбомы и файлы

- `sendPhoto` / `sendDocument` / `sendVideo`: `media` можно передать как URL,
  `file_id` или загрузить multipart-файлом (SDK сам шлёт `Blob`/`File`).
- `sendMediaGroup` принимает **2..10** элементов `photo`/`video`/`document`
  (URL, `file_id` или multipart). Альбом возвращается **одним сообщением** с
  `attachments[]`; подписи элементов склеиваются через `\n\n` и становятся общей
  подписью. Входящие альбомы бот получает так же — одним сообщением.
- Для multipart-альбома используйте `attach://file0`, `attach://file1`, … —
  имена полей совпадают (`file0`, `file1`, …). SDK делает это автоматически:

```ts
await bot.sendMediaGroup({
  chat_id: chatId,
  media: [
    { type: "photo", media: await fetch(url).then((r) => r.blob()), caption: "Первый" },
    { type: "photo", media: "https://example.com/2.jpg" },
  ],
});
```

- `getFile({ file_id })` возвращает метаданные и `file_path`;
  `bot.downloadFile(file_id)` скачивает байты с Bearer-токеном.

## 8. Rich-сообщения (Gomo6 Rich Messages)

Упрощённый аналог Telegram Rich Messages: структурированный пост с заголовками,
абзацами, списками/чек-листами, цитатами, кодом, таблицами, картинками/галереей
и **кнопками внутри тела сообщения**.

### Метод

`sendRichMessage`:

```json
{
  "chat_id": "uuid",
  "rich_message": { "markdown": "# Заголовок\n\nТекст **жирный**" },
  "reply_to_message_id": "uuid-необязательно",
  "reply_markup": { "inline_keyboard": [[{ "text": "Ещё", "callback_data": "more" }]] },
  "client_id": "uuid-необязательно"
}
```

`rich_message` — объект ровно с одним из полей:

| Поле | Тип | Описание |
|---|---|---|
| `markdown` | string | Упрощённый Markdown (см. ниже) |
| `html` | string | Упрощённый HTML (см. ниже), парсится `x/net/html` |
| `blocks` | array \| object | Канонические блоки: `[{type:"paragraph",...}]` или `{v:1,blocks:[...]}` |

Возвращается обычное сообщение с `type: "rich"` и `text` = читаемый plain-text
fallback. Внутренний канонический JSON хранится в зашифрованном `content`
сообщения (как остальные сообщения серверного чата); в plaintext `payload` он
не попадает. Превью чата, push и цитата используют plain-text fallback.

### Блоки (`blocks` / результат компиляции `markdown`/`html`)

Каждый блок — объект с `type`. Поддерживаются 12 типов:

| `type` | Поля | Описание |
|---|---|---|
| `heading` | `level` (1..6, по умолчанию 2), `text` | Заголовок |
| `paragraph` | `text` | Абзац |
| `list` | `ordered` (bool), `items: [{text, checked?}]*` | Список; `checked` (bool) делает список чек-листом |
| `quote` | `text`, `author?` | Цитата с необязательным автором |
| `code` | `language?`, `text` | Блок кода (plain text, без разметки); у блока есть кнопка «Копировать», клик по тексту тоже копирует |
| `divider` | — | Горизонтальная линия |
| `image` | `url` (http/https), `caption?`, `credit?` | Одно изображение |
| `gallery` | `images: [{url, caption?, credit?}]*` | Галерея изображений (2+ обычно) |
| `table` | `header?: string[]`, `rows?: string[][]` | Таблица; все строки одной ширины, 1..8 колонок |
| `buttons` | `align?` (`left`\|`center`\|`right`), `buttons: [{text, ...}]*` | Ряд кнопок в теле сообщения |
| `thinking` | `text?` | Индикатор «бот думает»: в пузыре видны только три анимированные точки; `text` уходит в `aria-label`/`title` и plain-fallback |
| `document` | `url` (http(s) или `/storage/…`), `name?`, `mime?`, `size?`, `caption?`, `credit?` | Карточка файла-вложения в теле rich |

`text` во всех текстовых блоках, ячеек таблицы, подписей и кнопок использует
проводной формат мессенджера (BBCode-подобные теги):
`[b]…[/b]`, `[i]…[/i]`, `[u]…[/u]`, `[s]…[/s]`, `[mark]…[/mark]`,
`[code]…[/code]`, `[sub]…[/sub]`, `[sup]…[/sup]`, `[blur]…[/blur]`
(спойлер), `[br]`, `[url=https://…]текст[/url]`, `[e:<emoji-uuid>]`.

#### Кнопки в теле (`buttons`)

```json
{
  "type": "buttons",
  "align": "center",
  "buttons": [
    { "text": "Открыть", "url": "https://example.com", "style": "success" },
    { "text": "Ещё", "callback_data": "more" },
    { "text": "Копировать", "copy_text": "промокод", "style": "link" },
    { "text": "Поиск", "switch_inline_query": "query" },
    { "text": "Недоступно", "disabled": true }
  ]
}
```

- Ровно одно действие: `url` (http/https или корневой deep-link `/…`),
  `web_app` (`{"url": "https://…"}` — открывает Web App), `callback_data` (до
  64 символов), `copy_text` (до 256 символов — копирует текст в буфер), либо
  `switch_inline_query` (до 256 символов — открывает inline-режим бота).
- В `blocks` (JSON) дополнительно доступен `drops_payment_id` — кнопка оплаты
  из кошелька бота (см. раздел «Дропсы»).
- `style`: `primary`, `success`, `danger`, `link` (или пусто).
- `disabled: true` — кнопка показывается неактивной (действие не требуется).
- `callback_data` из rich-кнопок валидируется сервером по сохранённому
  содержимому сообщения: нажатие присылает боту `callback_query` с `message`
  (у него `type: "rich"`, `text` — plain fallback) и `data`. Ответ — обычный
  `answerCallbackQuery`.

### Markdown

Поддерживается упрощённый набор:

- заголовки `#`..`######`;
- абзацы; пустая строка разделяет блоки;
- инлайн: `**жирный**`, `__жирный__`, `*курсив*`, `_курсив_`, `~~зачёркнуто~~`,
  `==маркер==`, `||спойлер||`, `` `код` ``;
- ссылки `[текст](https://…)`, картинки `![alt](https://… "подпись")`;
- кастомные эмодзи `![👍](g6://emoji?id=<uuid>)` и `[e:<uuid>]`;
- маркированный список `- `, `* `, `+ `; нумерованный `1. `;
  чек-лист `- [x] сделано`, `- [ ] не сделано`;
- цитаты строками `> `;
- блок кода ```` ```язык ```` … ```` ``` ````; блок математики `$$…$$`
  компилируется в `code` с `language: "math"`;
- горизонтальная линия `---` / `***` / `___`;
- таблицы `| A | B |` + разделитель `|---|---|`;
- consecutive-картинки на отдельных строках → `gallery`;
- сырой HTML-ряд кнопок — **с новой строки**:
  `<g6-button-row align="center"><g6-button type="callback_data" data="more">Ещё</g6-button></g6-button-row>`;
- инлайн-HTML-теги `<b>`, `<i>`, `<u>`, `<s>`, `<code>`, `<mark>`, `<sub>`,
  `<sup>`, `<g6-spoiler>`, `<br>`, `<g6-emoji emoji-id="…">`, `<a href="…">`.

### HTML

Поддерживаются теги:

- `<h1>`..`<h6>`, `<p>`, `<div>`, `<section>`, `<article>`, `<header>`, `<footer>`;
- `<b>/<strong>`, `<i>/<em>`, `<u>/<ins>`, `<s>/<strike>/<del>`, `<code>`,
  `<mark>`, `<sub>`, `<sup>`, `<g6-spoiler>`/`<spoiler>`, `<br>`;
- `<g6-emoji emoji-id="<uuid>">👍</g6-emoji>`, `<a href="https://…">`,
  `<g6-time>`;
- `<ul>`/`<ol>`/`<li>` с чекбоксом `<input type="checkbox" checked>`;
- `<blockquote>…<cite>Автор</cite></blockquote>`;
- `<pre><code class="language-go">…</code></pre>`;
- `<hr>`, `<img src="…" alt="…">`, `<figure><img><figcaption>…<cite>кредит</cite></figcaption></figure>`;
- `<g6-collage>` / `<g6-slideshow>` с `<img>` внутри и общим `<figcaption>`;
- `<table>` с `<tr><th>/<td>`;
- `<g6-button-row align="…"><g6-button …>…</g6-button></g6-button-row>` внутри
  `body`/`<p>`/любого блочного тега.

`<g6-button>`: `type` = `url` (`url`), `web_app` (`url`), `callback_data`
(`data`), `copy_text` (`text`), `switch_inline_query` /
`switch_inline_query_current_chat` (`query`), `disabled`; `style` =
`primary`/`success`/`danger`/`link`.
`<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`, `<details>` и
небезопасные `href` (`javascript:`, `data:` и т. п.) отклоняются.

### Пример: Markdown

```json
{
  "chat_id": "uuid",
  "rich_message": {
    "markdown": "# Итоги недели\n\nПривет **мир** и [сайт](https://example.com)\n\n- [x] сделано\n- [ ] не сделано\n\n> цитата\n\n```go\nfmt.Println(\"hi\")\n```\n\n![Кот](https://example.com/cat.jpg \"Подпись\")\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<g6-button-row align=\"center\"><g6-button type=\"url\" style=\"success\" url=\"https://example.com\">Открыть</g6-button><g6-button type=\"callback_data\" data=\"more\">Ещё</g6-button></g6-button-row>"
  }
}
```

### Пример: HTML

```html
<h2>Заголовок</h2>
<p>Текст <b>жирный</b>, <i>курсив</i>, <a href="https://example.com">ссылка</a>,
<g6-emoji emoji-id="em-1">👍</g6-emoji></p>
<ul><li>один</li><li><input type="checkbox" checked>готово</li></ul>
<blockquote>Цитата<cite>Автор</cite></blockquote>
<pre><code class="language-python">print(1)</code></pre>
<hr/>
<figure><img src="https://example.com/a.jpg"/><figcaption>Фото<cite>Кредит</cite></figcaption></figure>
<g6-collage><img src="https://example.com/1.jpg"/><img src="https://example.com/2.jpg"/><figcaption>Коллаж</figcaption></g6-collage>
<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td><b>2</b></td></tr></table>
<g6-button-row align="right">
  <g6-button type="url" style="danger" url="https://example.com">Сайт</g6-button>
  <g6-button type="copy_text" text="copy me">Копировать</g6-button>
</g6-button-row>
```

### Лимиты rich-сообщений

| Ограничение | Значение |
|---|---|
| Блоков | 100 |
| Суммарный текст (без разметки) | 12 000 символов |
| Медиа (image + gallery) | 24 |
| Кнопок в одном ряду | 8 |
| Кнопок всего | 40 |
| Колонок в таблице | 8 |
| Строк в таблице | 50 |
| Уровень заголовка | 1..6 |
| Текст кнопки | 1..64 символа |
| `callback_data` | 64 символа |
| `copy_text` | 256 символов |
| `url` | 2048 символов |
| URL изображений | только `http://`, `https://` или корневой `/storage/…` |
| URL кнопок | `http://`, `https://` или корневой deep-link `/…` |
| Канонический JSON сообщения | 30 000 символов |

### Поведение rich-сообщений

- Отображается в мессенджере нативными блоками; ссылки безопасны
  (`rel="noopener noreferrer"`, только http/https), картинки — обычные `<img>`
  с внешних http(s)-URL.
- Кнопки в теле работают так же, как inline-кнопки: `callback_data` → update
  `callback_query`, `copy_text` копирует текст, `switch_inline_query` открывает
  inline-режим, `url` открывает ссылку.
- `editMessageText` с `rich_message` редактирует rich-сообщение **на месте**;
  `editMessageReplyMarkup` меняет его inline-клавиатуру. `deleteMessage`
  работает как обычно.
- В `callback_query.message` бот получает `type: "rich"`, `text` (plain
  fallback) **и** `rich_message` (канонический документ), а также
  `reply_markup` — нажатия можно валидировать по разметке.
- `me`/обычные чаты: rich-сообщения отправляются только ботом
  (`POST .../messages` с `type: "rich"` от пользователя отклоняется).
- **Math:** блок `code` с `language: "math"` (или Markdown `$$…$$`)
  рендерится клиентом как формула (fractions, roots, superscripts, greek,
  operators; без внешних зависимостей).
- **Медиа внутри rich:** `rich_message.media` описывает
  `{ id?, type: "photo"|"video"|"document", media, name?, mime? }`, где `media`
  — http(s)-URL, `file_id` или `attach://fileN` (multipart). В блоках и
  разметке на медиа ссылаются как `g6://photo?id=<id>`,
  `g6://video?id=<id>`, `g6://document?id=<id>`. Загруженные файлы кладутся в
  публичный bucket `emojis` (`/storage/v1/object/emojis/rich/…`). В HTML также
  работает `<g6-document src="g6://document?id=doc" name="report.pdf">…</g6-document>`
  и `<g6-thinking>…</g6-thinking>`.
- **Стримининг (drafts):** `sendMessageDraft` и `sendRichMessageDraft`
  (наше расширение: принимают и `reply_to_message_id`, чтобы цитата была видна
  с первого кадра стрима; в Telegram Bot API этого параметра у drafts нет)
  публикуют эфемерный WS-событие `bot_message_draft` (в историю не
  сохраняется; без обновлений черновик исчезает через 30 секунд); при
  `can_stop: true` клиент показывает кнопку «Стоп», нажатие
  очищает черновик и присылает боту апдейт `message_generation_stopped`
  (`chat`, `user`, `draft_id`, `date`). Финальный ответ — обычный
  `sendMessage`/`sendRichMessage` (черновик исчезает сам).

## 9. Команды, callback, inline-режим

### Команды

`setMyCommands` сохраняет меню; мессенджер показывает его при вводе `/` в чате
с ботом. `takes_args: false` (по умолчанию) — клик сразу отправляет
`/command`; `takes_args: true` — подставляет `/command ` и ждёт аргументы.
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

### Callback

Нажатие `callback_data` (inline-клавиатура или кнопка в rich-теле) создаёт
update `callback_query` (`id`, `from`, `message`, `chat_instance`, `data`). Бот
отвечает `answerCallbackQuery` — пользователь видит toast/alert в реальном
времени; можно передать `url` (http/https).

### Inline-режим

Пользователь печатает `@username_bot запрос` в композере (только личные 1:1
чаты); бот получает `inline_query` (`id`, `from`, `query`, `offset`) и отвечает
`answerInlineQuery` (до 50 результатов). Клиент показывает подсказки над
композером; выбор отправляет результат в чат от имени бота и присылает
`chosen_inline_result` (`result_id`, `from`, `query`, `message_id`,
`conversation_id`). При непустом `next_offset` в меню есть «Показать ещё»;
ответы кэшируются на `cache_time` секунд для того же пользователя/запроса.
Ответ доставляется клиенту через Redis pub/sub (до 8 секунд ожидания).

**Типы результатов:**

- `article` — `title`, `description?`, `thumb_url?`,
  `input_message_content: {message_text, parse_mode?}`, `reply_markup?`;
- `rich` — `input_message_content: {rich_message}` (Markdown/HTML/blocks);
- `photo` — `photo_url` (или `photo`), `caption?`, `title?`, `thumb_url?`;
- `video` — `video_url` (или `video`), `caption?`;
- `document` — `document_url` (или `document`), `caption?`;
- `sticker` — `sticker` (UUID стикера из каталога).

Все типы поддерживают `title` (для медиа генерируется автоматически),
`description`, `thumb_url` (http/https) и `reply_markup`.

**`switch_pm`:** передайте `switch_pm_text` (до 64 символов) и
`switch_pm_parameter` (`[A-Za-z0-9_-]{0,64}`) в `answerInlineQuery` — под
результатами появится кнопка, открывающая чат с ботом и отправляющая
`/start <parameter>`. В ответе клиенту приходят `bot_user_id`, `bot_username` и
сами поля `switch_pm_*`.

```json
{
  "type": "article",
  "id": "echo-1",
  "title": "Эхо: привет",
  "description": "Отправить от бота",
  "input_message_content": { "message_text": "<b>Инлайн:</b> привет", "parse_mode": "HTML" }
}
```

```json
{
  "type": "photo",
  "id": "p1",
  "title": "Фото: привет",
  "photo_url": "https://example.com/pic.jpg",
  "caption": "📷 Инлайн-фото"
}
```

## 10. Deep links

Ссылка `/messages?user=<user_id_бота>&start=<payload>` открывает чат с ботом и
один раз отправляет `/start <payload>` (payload до 64 символов). Например,
`/messages?user=<id>&start=new` для WitchHutBot сразу запускает создание бота.

## 11. SDK `@gomo6/bot`

```bash
npm install @gomo6/bot
```

Два класса:

- **`Bot`** — современный Bot API (`/api/v1/bot/:method`): long polling или
  webhook, команды, callback/inline, все методы отправки. Именно он нужен для
  новых ботов.
- **`GomoBot`** — прежний WebSocket-клиент событий платформы (лайки, посты,
  треды, presence). Остаётся для совместимости.

```ts
import { Bot } from "@gomo6/bot";

const bot = new Bot({
  token: process.env.GOMO6_BOT_TOKEN!,
  baseUrl: "https://gomo6.wtf", // для локального dev: http://localhost:8080
});

bot.command("start", (ctx) => ctx.reply("Привет!"));
bot.on("message", async (ctx) => {
  await ctx.sendChatAction("typing");
  await ctx.reply(`Эхо: ${ctx.text}`);
});

await bot.startPolling();
```

Webhook (например, в Fetch-совместимом рантайме / Express-адаптере):

```ts
await bot.setWebhook({ url: "https://bot.example.com/gomo6/webhook" });

// Request → Response
export async function POST(request: Request) {
  return bot.handleWebhookRequest(request);
}
```

Основные возможности SDK:

```ts
// Rich-сообщение (markdown / html / blocks)
await ctx.replyWithRichMessage({
  markdown: "# Привет\n\nТекст **жирный**\n\n<g6-button-row><g6-button type=\"callback_data\" data=\"more\">Ещё</g6-button></g6-button-row>",
});
await bot.sendRichMessage({ chat_id: chatId, rich_message: { blocks: [
  { type: "heading", level: 2, text: "Заголовок" },
  { type: "paragraph", text: "Привет [b]мир[/b]" },
  { type: "buttons", buttons: [{ text: "Сайт", url: "https://example.com" }] },
] } });

// Стикер и альбом
await ctx.replyWithSticker(stickerId);
await bot.sendSticker({ chat_id: chatId, sticker: stickerId });
await ctx.replyWithMediaGroup([
  { type: "photo", media: "https://example.com/1.jpg", caption: "Первый" },
  { type: "photo", media: "https://example.com/2.jpg" },
]);

// Кастомный эмодзи через entities
await bot.sendMessage({
  chat_id: chatId,
  text: "Привет 😺",
  entities: [{ type: "custom_emoji", offset: 7, length: 2, id: emojiId }],
});

// Callback от кнопки в rich-теле
bot.on("callback_query", async (ctx) => {
  await ctx.answer("Нажато!");
  await ctx.reply(`Ты нажал: ${ctx.data}`);
});
```

Подробные рецепты и legacy-события `GomoBot` — в
[`packages/bot-sdk/README.md`](../../packages/bot-sdk/README.md), рабочий пример
— [`packages/bot-sdk/examples/rich-bot.ts`](../../packages/bot-sdk/examples/rich-bot.ts).

## 12. Ограничения

- Только личные 1:1 чаты; группы, GomoSub, каналы не поддерживаются.
- Бот не может инициировать диалог.
- Web Apps покрывают базовый сценарий (кнопки/меню, `initData`, тема,
  `MainButton`/`SecondaryButton`/`BackButton`, `sendData` → `web_app_data`).
  Поддерживаются оплаты дропсами внутри Web App (`openDropsPayment` /
  `openInvoice("g6://drops?id=…")`), синхронизируемый CloudStorage и прямые
  ссылки `/messages?user=<bot>&startapp=…`. Вне первого этапа: inline-mode
  Mini Apps, `answerWebAppQuery`/`query_id`, attachment menu, внешние платёжные
  провайдеры/Telegram Stars, биометрия/датчики/геолокация, полноценный мост для
  сайтов, запрещающих iframe (сейчас — кнопка открытия в новой вкладке).
- Голосовые/аудио-отправка, платежи провайдеров, игры и управление
  стикер-паками — вне scope (входящие голосовые/аудио приходят, отправка медиа —
  фото/видео/документ/альбом; экономика — дропсы).
- HTML-форматирование — только перечисленные теги; произвольный HTML
  отклоняется.
- `parse_mode` и `entities` несовместимы; для медиа действует та же пара для
  `caption_entities`.
- `rich_message` в `editMessageText` заменяет rich-сообщение целиком; для
  обычного текстового сообщения используйте `text`/`entities`.
- `editMessageCaption` для rich возвращает `400` (у rich нет отдельной
  подписи; правьте `rich_message`).

## 13. AI Quick Reference

**Как создать бота:** `POST /api/v1/bots` с user-JWT (или dev-дашборд
`/bots`) → `{username: "foo_bot"}` → сохранить `token` (`gomo6_bot_...`).
Username: `^[a-zA-Z0-9][a-zA-Z0-9_]*bot$`, максимум 5 ботов на аккаунт.

**Как отправить запрос:** `POST {baseUrl}/api/v1/bot/<method>`,
`Authorization: Bearer gomo6_bot_...`, JSON-тело. Ответ `{ok:true,result}` или
`{ok:false,error_code,description}`.

**Как получать обновления:** либо `getUpdates` (long polling; `offset =
update_id + 1`), либо `setWebhook` (https, публичный IP; проверять
`X-Gomo6-Bot-Secret`). Одновременно нельзя: webhook → `getUpdates` = 409.

**Ключевые значения:**

- `chat_id` = `conversation_id` личного чата (UUID). Бот не может написать
  первым.
- `parse_mode: "HTML"` ⟂ `entities` / `caption_entities`.
- `sendRichMessage`: `rich_message` содержит **ровно одно** из `markdown`,
  `html`, `blocks`.
- Rich-блоки: `heading`, `paragraph`, `list`, `quote`, `code`, `divider`,
  `image`, `gallery`, `table`, `buttons`, `thinking`, `document`.
- Rich-кнопки: одно из `url` (http/https) / `callback_data` (≤64) /
  `copy_text` (≤256) / `switch_inline_query` (≤256) (+ `drops_payment_id` в
  `blocks`); стили `primary`, `success`, `danger`, `link`; `disabled`.
- Кастомный эмодзи: `[e:<uuid>]` в тексте или entity `custom_emoji` с `id`;
  в rich-разметке `![👍](g6://emoji?id=<uuid>)`.
- Стикер — отдельное сообщение `type:"sticker"` с `sticker.id`; отправить:
  `sendSticker({chat_id, sticker: sticker.id})`.
- Альбом: `sendMediaGroup` 2..10 элементов → одно сообщение с `attachments[]`.
- Rich-лимиты: 100 блоков, 12 000 символов текста, 24 медиа, 8 кнопок/ряд,
  40 кнопок, таблица ≤8×50, JSON ≤30 000 символов.
- Rich редактируется на месте: `editMessageText({chat_id, message_id, rich_message})`;
  `callback_query.message` содержит `rich_message` и `reply_markup`;
  `forwardMessage`/`copyMessage` сохраняют rich целиком.
- Draft-стриминг: `sendMessageDraft` / `sendRichMessageDraft` с `draft_id` и
  `can_stop: true`; стоп → `message_generation_stopped` (`draft_id`), финал —
  обычное сообщение.
- Rich-блоки v2: `thinking` (`text?` — только tooltip/ARIA, визуально три
  точки), `document` (`url,name?,mime?,size?,caption?`), math — `code` с
  `language:"math"`. Медиа в rich: `rich_message.media` +
  `g6://photo?id=` / `g6://video?id=` / `g6://document?id=`.
- Inline 2.0: типы `article|rich|photo|video|document|sticker`, `switch_pm_text`/
  `switch_pm_parameter`, ожидание ответа до 8 с через Redis pub/sub.
- Web Apps: `web_app: {url}` в inline/reply/rich-кнопках и `menu_button` (`type:"web_app"`); запуск через `POST /api/v1/messenger/conversations/:id/webapp/launch` → `init_data`; SDK `/webapp-sdk.js`; `sendData` → сервисное сообщение `web_app_data` и update `message.web_app_data` (`{data, button_text}`); проверка на сервере — `validateWebAppInitData(initData, botToken, {expectedOrigin})`; `exp` 15 мин, `aud` = origin, данные ≤4096 байт.
- Клавиатуры v2: inline-кнопки `copy_text`, `style` (primary/success/danger/link),
  `disabled`, deep-link `url: "/messages"`; `force_reply` с
  `input_field_placeholder`; reply-кнопка `request_user` → сообщение с
  `users_shared`; `one_time_keyboard` скрывает клавиатуру после нажатия.
- Версия API: заголовок `X-Gomo6-Bot-Api-Version: 2.0` и `api_version` в `getMe`.
- Rate limit: 600 запросов/мин на бота; 429 → `parameters.retry_after`.

**Типичные ошибки:**

| Ошибка | Причина / решение |
|---|---|
| `400 chat_id is required` | Не передан `chat_id` |
| `400 exactly one of markdown, html, blocks is allowed` | В `rich_message` несколько/ноль полей |
| `400 one of markdown, html, blocks is required` | `rich_message` пустой |
| `400 image url must be http(s)` | Относительный/небезопасный URL картинки |
| `400 button must have exactly one action` | У кнопки несколько/нет действий |
| `400 rich messages must be edited with rich_message` | Попытка `editMessageText` с `text` для rich — передайте `rich_message` |
| `400 unknown rich media id "…"` | Ссылка `g6://…?id=…` на несуществующий элемент `rich_message.media` |
| `400 button must have exactly one of …` | У кнопки несколько/нет действий (или `disabled` с действием) |
| `402`/`403`/`404` при отправке | Бот не в этом чате / не приватный 1:1 / нет доступа |
| `409 webhook is active` | Сначала `deleteWebhook` |
| `429` | Ждать `parameters.retry_after` |

**Минимальный rich-рецепт (SDK):**

```ts
await bot.sendRichMessage({
  chat_id: chatId,
  rich_message: {
    markdown: [
      "## Итоги",
      "",
      "Текст **жирный** и `код`",
      "",
      "- [x] готово",
      "- [ ] в работе",
      "",
      "| A | B |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      '<g6-button-row align="center"><g6-button type="callback_data" data="ok">Ок</g6-button></g6-button-row>',
    ].join("\n"),
  },
});
```

**Чек-лист безопасности бота:** токен только в env/секретах; webhook-секрет
обязателен; не доверяйте `from`/`chat_id` без проверки; проверяйте `callback_data`
по белому списку; не логируйте токены и содержимое личных сообщений; при утечке
— `regenerate-token`.

## 14. Web Apps (Mini Apps)

Боты могут открывать интерактивные веб-приложения прямо в чате — аналог Telegram
Mini Apps, но с собственным мостом и подписанным контекстом Gomo6.

### Где можно открыть

- Inline-кнопка: `{"text": "Открыть", "web_app": {"url": "https://app.example.com/mini"}}`.
- Reply-кнопка: `{"text": "Открыть", "web_app": {"url": "https://app.example.com/mini"}}`.
- Кнопка меню бота: `setChatMenuButton` → `{ "menu_button": { "type": "web_app", "text": "Открыть", "web_app": { "url": "https://…" } } }`.
  В веб-клиенте появляется кнопка в композере; `getChatMenuButton` возвращает
  сохранённую конфигурацию, `GetConversationBotInfo` — поле `menu_button`.
- Кнопка в rich-сообщении (`blocks` / HTML / Markdown).

Кроме кнопок, приложение бота можно открыть прямой ссылкой:

```
/messages?user=<user_id_бота>&startapp=<параметр>
```

Клиент откроет чат с ботом и (если у бота `menu_button: web_app`) запустит его
Web App, добавив `?startapp=<параметр>` к URL. В `initData` придёт `start_param`
и в hash — `g6WebAppStartParam`. Если у бота включён `menu_button: web_app`,
кнопка с его текстом также появляется в композере и справа в карточке чата в
списке диалогов (под временем последнего сообщения).

Политика URL:

- production — только `https://`;
- `http://localhost` / `127.0.0.1` разрешён для локальной разработки
  (или `BOT_WEBAPP_ALLOW_HTTP=true` для LAN-теста);
- без credentials и `#fragment`;
- origin самого Gomo6 запрещён для сторонних ботов (кроме доверенных
  внутренних страниц вроде `/webapp-demo.html` — иначе same-origin iframe смог
  бы читать UI приложения).

### Как открывается

1. Фронтенд вызывает `POST /api/v1/messenger/conversations/:id/webapp/launch`
   с `{ "url": "https://…" }` под сессией пользователя.
2. Бэкенд проверяет, что это приватный 1:1-чат с активным ботом, и возвращает
   `{ init_data, aud, start_param, bot_username, bot_display_name }`.
3. Клиент открывает iframe в оверлее (sandbox, видимый домен, тема Gomo6) и
   передаёт в hash: `g6WebAppData`, `g6WebAppVersion`, `g6WebAppPlatform`,
   `g6WebAppThemeParams`, `g6WebAppStartParam`. Старые ключи `tgWebApp*`
   принимаются SDK только как входные алиасы.
4. Страница подключает `<script src="https://<gomo6>/webapp-sdk.js"></script>` —
   SDK создаёт канонический `window.Gomo6.WebApp` (и совместимый алиас
   `window.Telegram.WebApp` для существующих Telegram Mini Apps). В новом коде,
   документации и примерах используйте только `Gomo6.WebApp`.

### initData и проверка на сервере бота

`initData` — query-строка с полями:

- `user` — JSON `{id, first_name, username, is_bot:false}`;
- `auth_date` — Unix-время выдачи;
- `exp` — срок действия (Gomo6: 15 минут);
- `jti` — уникальный id запуска;
- `aud` — origin Web App (защита от переноса на другой домен);
- `bot_id`, `bot_username` — в чате какого бота открыто приложение
  (приложение может проверить, что запущено именно его ботом);
- `chat_instance` — `conversation_id`, `chat_type: "private"`;
- `start_param?` — параметр `?startapp=…` из URL;
- `hash` — HMAC-SHA256.

Алгоритм подписи (отличается от Telegram тем, что мы не храним токен бота в
открытом виде, а используем его SHA-256):

```text
tokenHash = sha256_hex(bot_token)
secret    = HMAC_SHA256(key = "WebAppData", data = tokenHash)
hash      = hex(HMAC_SHA256(key = secret, data = data_check_string))
```

Где `data_check_string` — все поля `key=value`, кроме `hash`, отсортированные
по ключу и склеенные через `\n`. В SDK `@gomo6/bot` есть готовая проверка:

```ts
import { validateWebAppInitData } from "@gomo6/bot";

bot.on("message", async (ctx) => {
  if (!ctx.webAppData) return;
  // На сервере Web App проверяйте initData, который приложение получило
  // в launch-параметрах:
  const data = validateWebAppInitData(rawInitData, process.env.GOMO6_BOT_TOKEN!, {
    expectedOrigin: "https://app.example.com",
  });
  console.log(data.user, data.chat_instance);
});
```

`initData`, пришедший от клиента в `initDataUnsafe`, без проверки не доверять.
Проверяйте `exp`/возраст, `aud` (ожидаемый origin), `bot_username`/`bot_id`
(что приложение запущено своим ботом) и при необходимости используйте
`chat_instance` для привязки к чату.

**Защита от чужого бота-подделки.** Канонический URL Web App
(`scheme://host/path`, без query/fragment) закрепляется за владельцем при
настройке `menu_button`, отправке кнопки/rich-сообщения или запуске. Другой
владелец не сможет указать тот же URL в `web_app`-кнопке/меню/черновике:
API вернёт `400/403 web_app url is already used by another bot`. Один владелец
может использовать один URL в нескольких своих ботах. Дополнительно в шапке
Web App всегда показываются домен и `@username` бота, в чате которого открыто
приложение, а `initData` содержит `bot_id`/`bot_username` (см. выше) — так
приложение может отличить запуск из чата своего бота от подделки.

### Возврат данных боту (`sendData`)

В Web App:

```js
Gomo6.WebApp.sendData(JSON.stringify({ action: "order", id: 42 }));
```

- Данные — строка до **4096 байт**; при превышении — ошибка.
- Клиент вызывает `POST /api/v1/messenger/conversations/:id/webapp/data` с
  `{ data, button_text }`.
- Бэкенд сохраняет сервисное сообщение типа `web_app_data` («Данные Web App
  отправлены боту»), закрывает приложение и ставит боту update `message` с
  полем `web_app_data: { data, button_text }`.
- В SDK: `ctx.webAppData` (`{ data, button_text }`); бот может ответить
  обычным `sendMessage`/`ctx.reply()` (сервисное сообщение имеет настоящий
  `message_id`).
- В отличие от Telegram, `sendData` разрешён для любого способа запуска
  (inline/reply/menu/rich), а не только reply-кнопки.

### SDK Web App (`/webapp-sdk.js`)

Канонический `window.Gomo6.WebApp` (совместимый алиас
`window.Telegram.WebApp` оставлен для существующих Telegram Mini Apps):

- поля: `initData`, `initDataUnsafe`, `version`, `platform`, `colorScheme`,
  `themeParams`, `viewportHeight`, `viewportStableHeight`, `isExpanded`,
  `isFullscreen`, `isActive`, `safeAreaInset`, `contentSafeAreaInset`,
  `MainButton`, `SecondaryButton`, `BackButton`, `HapticFeedback`;
- методы: `ready()`, `expand()`, `close()`, `requestFullscreen()`,
  `exitFullscreen()`, `sendData(data)`, `openLink(url)`, `openTelegramLink(url)`,
  `showAlert`, `showConfirm`, `showPopup`, `setHeaderColor`,
  `setBackgroundColor`, `setBottomBarColor`, `enableClosingConfirmation` /
  `disableClosingConfirmation`, `refreshInitData()`,
  `readTextFromClipboard(cb)`, `downloadFile(params, cb)` / `shareToStory(url, params)`,
  `onEvent`/`offEvent`;
- `MainButton` / `SecondaryButton`: `setText`, `onClick`, `offClick`, `show`,
  `hide`, `enable`, `disable`, `showProgress`, `hideProgress`, `setParams`;
- `BackButton`: `show`, `hide`, `onClick`, `offClick`;
- `CloudStorage`: `getItem`, `getItems`, `setItem`, `removeItem`, `removeItems`,
  `getKeys` — реальная синхронизация между устройствами для пары бот+пользователь;
  лимиты: ключ `1..128` (`A-Za-z0-9_-`), значение `≤ 4096` байт, `≤ 1024` ключей;
- `openInvoice("g6://drops?id=…", cb)` / `openDropsPayment(paymentId, cb)` —
  нативная оплата дропсами (см. ниже);
- CSS-переменные: `--g6-theme-*`, `--g6-color-scheme`,
  `--g6-viewport-height`, `--g6-viewport-stable-height` (алиасы `--tg-*` для
  совместимости);
- события: `themeChanged`, `viewportChanged`, `fullscreenChanged`,
  `initDataRefreshed`, `activated`, `deactivated`, `mainButtonClicked`,
  `secondaryButtonClicked`, `backButtonClicked`, `invoiceClosed`, `popupClosed`;
- **Хост-мост**: `setHeaderColor`/`setBackgroundColor`/`setBottomBarColor`
  реально меняют шапку/фон/нижнюю панель окна; `expand()` и
  `requestFullscreen()` разворачивают окно, `exitFullscreen()` возвращает его;
  `showAlert`/`showConfirm`/`showPopup` и подтверждение закрытия показываются
  нативными themed-диалогами Gomo6 (кнопки `default`/`ok`/`close`/`destructive`,
  любое число кнопок в `showPopup`); `refreshInitData()` перевыпускает свежий
  `initData` через `POST …/webapp/refresh`, если форма открыта дольше 15 минут;
- `openTelegramLink()` открывает внутренние Gomo6-ссылки как SPA-переход
  (`/…`, `g6://profile/<username>`, `g6://g/<slug>`,
  `g6://g/<slug>/thread/<id>`, `g6://thread/<id>`, `g6://messages?user=<id>`,
  `https://gomo6.wtf/…`; legacy `tg://` и `https://t.me/<username>` приняты как
  алиасы), остальные http(s)-ссылки — в новой вкладке;
- `safeAreaInset`/`contentSafeAreaInset` приходят из хоста в `viewport_changed`;
- `readTextFromClipboard`, `downloadFile` и `shareToStory` работают через мост
  хоста (в отдельной вкладке — браузерные fallback);
- `CloudStorage` синхронизируется через хост и сервер Gomo6 (per-bot + user):
  ключ `1..128` символов `[A-Za-z0-9_-]`, значение до `4096` байт, до `1024`
  ключей; вне хоста (отдельная вкладка) — локальный fallback.

### Окно Web App в веб-клиенте

- На ПК — плавающее портретное окно (по умолчанию ~448×780), можно двигать за
  шапку и менять размер за края/углы; кнопка «Развернуть» / двойной клик по
  шапке разворачивает на весь экран.
- Позиция и размер запоминаются **отдельно для каждого бота**
  (`localStorage: gomo6:webapp-window:v2:<username>`).
- В шапке всегда есть «Открыть в новой вкладке» (полезно для отладки и сайтов,
  которые запрещают iframe).
- При первом открытии незнакомого домена показывается предупреждение
  «Открыть внешний сайт?» с доменом и `@username` бота; после «Продолжить»
  домен запоминается (`localStorage: gomo6:webapp-trusted-origins:v1`).
- У бота может быть задан allowlist доменов Mini App (через WitchHutBot):
  `web_app_allowed_domains` — точные хосты или `*.example.com`; если список
  непустой, URL вне списка отклоняется (`web_app url domain is not allowed for
  this bot`).
- Если приложение не загрузилось за 12 секунд, показывается понятная ошибка с
  кнопками «Повторить» и «В новой вкладке» (частые причины:
  `X-Frame-Options: DENY` или `Content-Security-Policy: frame-ancestors`).
- На мобильных — полноэкранный режим с `safe-area`; при изменении размера окна
  хост шлёт `viewport_changed`, SDK обновляет `viewportHeight`, `safeAreaInset`
  и CSS-переменные.
- Нативные попапы/подтверждения рендерятся силами Gomo6 поверх оверлея (без
  `window.alert/confirm`).

### SDK в npm (`@gomo6/bot`)

Браузерный скрипт `/webapp-sdk.js` доступен и в npm-пакете:

```html
<!-- вариант через Gomo6 -->
<script src="https://gomo6.wtf/webapp-sdk.js"></script>
<!-- или из установленного @gomo6/bot -->
<script src="/node_modules/@gomo6/bot/dist/webapp-sdk.js"></script>
```

Для TypeScript/React-приложений в `@gomo6/bot` есть типы и хуки:

```ts
import { getWebApp, hasWebApp, getWebAppSdkUrl } from "@gomo6/bot/webapp";
import { useWebApp, useWebAppInitData, useWebAppTheme, useMainButton, useBackButton } from "@gomo6/bot/webapp/react";

const webApp = getWebApp();
webApp.ready();
webApp.expand();

function PaymentButton() {
  const webApp = useWebApp();
  useMainButton({
    text: "Оплатить 5 дропсов",
    onClick: () => webApp.openDropsPayment(paymentId, (status) => console.log(status)),
  });
  useBackButton({ visible: true, onClick: () => webApp.close() });
  return null;
}
```

Подпути пакета: `@gomo6/bot/webapp`, `@gomo6/bot/webapp/react`,
`@gomo6/bot/webapp-sdk.js`.

Демо-страница платформы: [`/webapp-demo.html`](../../apps/web/public/webapp-demo.html)
(исходник SDK: [`apps/web/public/webapp-sdk.js`](../../apps/web/public/webapp-sdk.js)).

### Пример бота (SDK)

```ts
await bot.sendMessage({
  chat_id: chatId,
  text: "Открой Web App:",
  reply_markup: {
    inline_keyboard: [[
      { text: "🚀 Открыть", web_app: { url: "https://app.example.com/mini" } },
    ]],
  },
});

await bot.setChatMenuButton({
  menu_button: {
    type: "web_app",
    text: "🚀 App",
    web_app: { url: "https://app.example.com/mini" },
  },
});

bot.on("message", async (ctx) => {
  if (ctx.webAppData) {
    await ctx.send("Получил данные: " + ctx.webAppData.data);
  }
});
```

### Оплата дропсами внутри Web App

Бот может принимать дропсы прямо в Mini App — открывается та же нативная шторка
подтверждения Gomo6 (свайп вправо), которая уже используется для
`drops_payment_id`-кнопок.

1. Бот-сервер создаёт платёж через Bot API:

```ts
const payment = await bot.createDropsPayment({
  chat_id: chatId,
  amount: 50,
  description: "Подписка на месяц",
  payload: { action: "subscribe" },
  idempotency_key: "sub:user-42:2027-01",
  expires_in: 900,
});
```

2. Передаёт `payment.id` в Web App (например, через `?pay=<id>` или
   `?startapp=pay_<id>`) — сам `payment_id` не секрет, платить может только
   пользователь-адресат из этого чата.
3. В Web App:

```js
// Gomo6 extension (рекомендуется)
Gomo6.WebApp.openDropsPayment(payment.id, (status) => {
  // status: "paid" | "cancelled" | "failed"
  if (status === "paid") showSuccess();
});

// Совместимый openInvoice с канонической Gomo6-ссылкой
Gomo6.WebApp.openInvoice(`g6://drops?id=${payment.id}`, (status) => {});
```

4. Хост открывает нативную шторку поверх Web App. При свайпе-подтверждении
   бэкенд списывает дропсы (идемпотентно), шлёт боту обычный update
   `drops_payment` (`paid` / `declined` / `expired` / `cancelled`) и возвращает
   статус в Web App: callback `openInvoice` + событие `invoiceClosed`
   (`{ url, status }`).

Статусы callback:

- `paid` — оплачено (включая случай, когда счёт уже был оплачен);
- `cancelled` — пользователь закрыл/отклонил шторку или платёж отменён ботом;
- `failed` — счёт истёк/не найден или не загрузился.

Дополнительно `openLink`/`invoice` работают только для платежей, созданных
этим ботом через `createDropsPayment`; `getBotPayment`/`confirm`/`decline`
проверяют, что плательщик — текущий пользователь.

### Ограничения первого этапа

- Нет inline-mode Mini Apps, `answerWebAppQuery`/`query_id`, attachment menu.
- Нет внешних платёжных провайдеров/Telegram Stars, геолокации, биометрии,
  датчиков.
- Сайты, запрещающие встраивание (`X-Frame-Options: DENY` /
  `Content-Security-Policy: frame-ancestors`), не откроются в iframe — окно
  покажет ошибку и кнопку «Открыть в новой вкладке» (там будут доступны
  `initData`/тема, но без моста `sendData`/MainButton/CloudStorage-синка).
- `openTelegramLink` не умеет открывать чаты/ботов по username (в Gomo6 чат
  открывается по id, deep links только для профиля/бордов/тредов/сообщений).

## 15. WitchHutBot

См. [WITCHHUT_BOT.md](WITCHHUT_BOT.md) — первый бот платформы (аналог BotFather).


## 16. Демо Echo Bot — как проверить все новинки 2.0

Исходник: [`packages/bot-sdk/examples/echo-bot.ts`](../../packages/bot-sdk/examples/echo-bot.ts).

```bash
GOMO6_BOT_TOKEN=gomo6_bot_... GOMO6_BASE_URL=http://localhost:8080 \
  npx tsx packages/bot-sdk/examples/echo-bot.ts
```

Откройте чат с ботом (он ответит на `/start`) и проверьте:

| Команда / действие | Что должно произойти |
|---|---|
| `/richv2` → кнопка **✏️ Обновить на месте** | Rich-сообщение меняется in-place (ревизия v1 → v2), `editMessageText` с `rich_message`; нижняя inline-клавиатура (`reply_markup`) сохраняется |
| `/richv2` → **🔍 Что видит бот** | Alert: `callback_query.message` пришёл с `rich_message` (блоки и body-кнопки) и `reply_markup` |
| `/richv2` → **⌨️ reply_markup сохранён** | Inline-кнопка из `reply_markup` отвечает тостом — разметка пережила правку rich |
| `/math` | Три формулы отрендерены (дроби, корни, степени, Σ, lim) |
| `/richmedia` | Rich с фото и карточкой документа `demo-report.txt` (загружен Blob → `attach://`) |
| `/draft` | Черновик `sendMessageDraft` обновляется по словам, затем финальное сообщение с тем же текстом |
| `/stream` | Rich-черновик с `can_stop` в обычном пузыре; текст плавно фиксируется без «Ответ готов» и кнопок; нажми **Стоп** в композере — приходит `message_generation_stopped` |
| `/keyboard` | Inline-кнопки: стили, `copy_text` (тост «Скопировано»), `disabled`, deep-link `/messages` |
| `/force` | В поле ввода плейсхолдер «Напиши ответ боту…» (`force_reply`) |
| `/request` | Reply-клавиатура `one_time_keyboard`; кнопка **👤 Выбрать пользователя** открывает поиск → бот получает `users_shared` |
| `/webapp` | Открывает **Gomo6 Web App Demo** (кнопка + menu button «🚀 Web App»): тема, `MainButton`/`BackButton`, `sendData` → `web_app_data`, и оплата **5 дропсов** через `openDropsPayment()` → бот получает `drops_payment` и отвечает |
| `@ваш_бот любой текст` в композере | Inline 2.0: article, rich, фото, документ, видео, стикер + кнопка **Открыть Demo Echo Bot** (`switch_pm`) |
| Reply-кнопки «🎨 Rich-пост», «🔄 Rich v2», «📝 Draft», «🧮 Math», «📎 Rich-медиа», «🎬 Стрим», «⌨️ Клавиатуры», «✅ Задачи», «📊 Таблица», «🖼 Галерея», «🎛 Кнопки», «🎬 Альбом», «🕒 Время», «❓ Помощь» | Те же демо без ввода команд |
