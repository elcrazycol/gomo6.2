# WitchHutBot — BotFather для gomo6

`@witchhutbot` — первый официальный бот платформы, «хижина ведьмы», в которой
пользователи создают ботов и управляют ими прямо в чате. Это аналог Telegram
BotFather, работающий целиком через публичный Bot API + внутренний management
API.

## Что умеет

- `/start` — приветствие и меню.
- `/new` — создать бота: WitchHutBot спросит username (можно без `_bot`,
  окончание `bot` обязательно), создаст аккаунт бота и один раз покажет токен
  `gomo6_bot_...`.
- `/mybots` — список ботов; у каждого карточка с кнопками:
  - **Имя** — `display_name` (обновляет и профиль бота);
  - **Описание** — длинное описание (до 512 символов, `-` очищает);
  - **Короткое описание** — до 120 символов (`-` очищает);
  - **Аватар** — следующим сообщением отправить фото;
  - **Команды** — список строк `/start - Начать`, `/echo* - Повторить`
    (звёздочка = `takes_args: true`);
  - **Mini App** — включить Web App: спросит HTTPS-адрес (localhost по HTTP
    разрешён для разработки) и текст кнопки меню; можно изменить URL, выключить
    Mini App или перейти в чат с ботом (Mini App запускается из его меню —
    в чате WitchHutBot контекст принадлежал бы WitchHutBot); рядом кнопка
    **Домены Mini App** — опциональный allowlist хостов (`app.example.com`,
    `*.example.com`, `-` снимает ограничение);
  - **Новый токен** — подтверждение и перевыпуск (старый сразу гаснет);
  - **Показать/скрыть баланс в профиле** — `show_drops_balance` (по умолчанию скрыт; баланс дропсов бота виден в профиле и карточке чата);
  - **Выключить/Включить** — `is_active`;
  - **Удалить** — подтверждение и удаление бота вместе с аккаунтом.
- `/token @username` — перевыпуск токена.
- `/delete @username` — удаление бота.
- `/cancel` — отменить текущий шаг.
- Deep link `/messages?user=<id_witchhutbot>&start=new` сразу запускает создание.

## Архитектура

```
пользователь ──чат──▶ @witchhutbot (apps/witchhut-bot, Node + @gomo6/bot)
                         │  Bearer WITCHHUT_BOT_TOKEN
                         ▼
            /api/v1/bot/*        (сообщения, правки, клавиатуры)
            /api/v1/witchhut/*   (управление ботами от имени user_id)
                         │
                         ▼
                   backend-go (bots, messenger, storage)
```

- `apps/witchhut-bot` — long-polling процесс на `@gomo6/bot` SDK.
- Management API `/api/v1/witchhut/*` защищён `BotAuthMiddleware` +
  `RequireBotUsername("witchhutbot")` (env `WITCHHUT_BOT_USERNAME`): токен
  любого другого бота получает `403`. Все методы принимают `user_id`
  пользователя из чата и проверяют, что бот принадлежит именно ему.
- Mini App: `PUT /api/v1/witchhut/bots/:id/menu-button` (`user_id`,
  `menu_button: {type:"web_app", text, web_app:{url}}` или `{type:"commands"}`);
  валидация URL — общая с Bot API (`https`, либо `http` для localhost/dev).
- Аватар: пользователь отправляет фото в чат; WitchHutBot передаёт
  `attachment_id` в `POST /api/v1/witchhut/bots/:id/avatar`; backend проверяет,
  что вложение лежит в чате с WitchHutBot, снимает метаданные и кладёт
  картинку в `post-images/<bot_user_id>/avatar_<ts>.<ext>`.

## Запуск на проде

1. Задеплоить образ `ghcr.io/elcrazycol/gomo6-witchhut-bot` (workflow
   `deploy.yml` собирает и выкатывает сервис `witchhut-bot` из
   `apps/witchhut-bot/Dockerfile`; в `docker-compose.yml` он зависит от
   `backend`).
2. На VPS создать бота и токен (идемпотентно; дописывает
   `WITCHHUT_BOT_TOKEN` в `.env`):

   ```bash
   cd /root/gomo6.2
   bash scripts/seed-witchhut-bot.sh .env
   docker compose up -d --no-build witchhut-bot
   ```

   Если токен уже есть в `.env` и совпадает с хэшем в БД, скрипт ничего не
   ротирует. После создания/проверки бота скрипт перестраивает поисковый индекс
   (`backend ./reindex`), чтобы `@witchhutbot` находился в глобальном поиске
   (можно пропустить через `SKIP_REINDEX=1`). Пока токена нет, контейнер
   завершается с кодом 0 и не мешает остальному стеку.

## Локальная разработка

```bash
bash scripts/seed-witchhut-bot.sh .dev.env
npm run dev --workspace @gomo6/witchhut-bot
```

`Procfile.dev` подхватывает процесс `witchhut-bot` автоматически, если
`WITCHHUT_BOT_TOKEN` задан в `.dev.env`.

## Env

| Переменная | Значение |
|---|---|
| `WITCHHUT_BOT_TOKEN` | токен `@witchhutbot` (обязателен для процесса) |
| `GOMO6_API_BASE` | адрес backend (в compose `http://backend:8080`) |
| `WITCHHUT_BOT_USERNAME` | username, которому разрешён management API (по умолчанию `witchhutbot`) |

## Домены Mini App (allowlist)

В экране Mini App есть кнопка **«Домены Mini App»** — можно задать список
разрешённых хостов (через запятую/пробел), например:

```
app.example.com, *.example.com
```

- точный хост совпадает с хостом URL (порт игнорируется);
- `*.example.com` разрешает поддомены (сам `example.com` нужно указать
  отдельно);
- `-` в ответе снимает ограничение (разрешены любые валидные адреса);
- если список непустой, бот не сможет отправить `web_app`-кнопку/меню/rich с
  URL вне списка (`web_app url domain is not allowed for this bot`), а запуск
  такого URL будет отклонён.

Backend: `PUT /api/v1/witchhut/bots/:id/webapp-domains`
(`{ user_id, domains: string[] }`), поле `web_app_allowed_domains` есть в
`GET /api/v1/witchhut/bots/:id` и списке ботов.
