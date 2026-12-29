# Безопасность мессенджера Gomo6 (server-trusted mode)

> Текущая поддерживаемая модель — **server-trusted**: сервер хранит ключи и может
> читать содержимое переписки. Серверное шифрование защищает дампы БД, бэкапы и
> объектное хранилище от пассивной утечки, но **не от оператора сервера**.
> Клиентское E2E для 1:1 заморожено за флагом `MESSENGER_E2E_EXPERIMENTAL`
> (по умолчанию выключено); заметки («Заметки») — отдельный рабочий E2E-путь.

## 1. Шифрование at-rest (v3)

- Алгоритм: AES-256-GCM, случайный 12-байтный nonce (`crypto/rand`), тег GCM.
- Keyring: один или несколько 256-битных мастер-ключей.
  - `MESSENGER_ENCRYPTION_KEYS="old=<hex>,new=<hex>"` + `MESSENGER_ENCRYPTION_KEY_ID=new`
  - совместимость: одиночный `MESSENGER_ENCRYPTION_KEY` (или `ENCRYPTION_KEY`),
    id активного ключа = `MESSENGER_ENCRYPTION_KEY_ID` или `k1`;
  - в production отсутствие/невалидность активного ключа — fatal (`crypto.Init`).
- Вывод ключа: HKDF-SHA256 из мастер-ключа, отдельно для каждого назначения и
  диалога:
  `HKDF(master, salt="gomo6-messenger-hkdf-v3", info=purpose + 0x00 + conversation_id)`.
  Назначения (`purpose`): `message` и `preview` — разные ключи.
- Конверт: `gomo6enc3:<key_id>:<purpose>:<base64(nonce || ciphertext || tag)>`.
  Каждый шифротекст привязан через AAD: `gomo6:v3:<purpose>:<key_id>:<conversation_id>:<field>`.
  Подмена диалога/назначения/поля/ключа отклоняется GCM.
- Старые форматы (v2 HKDF, v1 HMAC, master-key) расшифровываются только на чтение
  (legacy fallback, перебор ключей keyring для ротации). Новые записи всегда v3.
- Ротация ключа:
  1. добавить новый ключ в `MESSENGER_ENCRYPTION_KEYS`, выставить `MESSENGER_ENCRYPTION_KEY_ID`;
  2. перешифровать строки: `go run ./cmd/reencrypt-messenger` (idempotent; opaque
     notes/E2E не трогает);
  3. вложения: `go run ./cmd/reencrypt-messenger -attachments`;
  4. убрать старый ключ из keyring, когда счётчики/лог показывают 0 ошибок.
- Вложения (`uploads`): объектный формат
  `magic("G6ENC3\\x00\\x01") || key_id_len || key_id || nonce || ciphertext+tag`,
  per-object ключ `HKDF(master, salt="gomo6-attachment-hkdf-v3", info=bucket || 0x00 || object_key)`,
  AAD `gomo6:attachment:v3:<key_id>:<bucket>:<object_key>`.
  **Fallback на отдачу сырых байтов удалён**: невалидный/нерасшифровываемый объект → ошибка,
  не 200. Legacy-объекты (старый `EncryptBytes`) читаются только если GCM-тег сходится.
- Мастер-ключи должны быть одинаковыми на всех инстансах и храниться в secret
  manager. Дампы БД/бэкапы должны шифроваться отдельным ключом, не совпадающим с
  `MESSENGER_ENCRYPTION_KEY`.

## 2. Аутентификация и транспорт

- Браузерная сессия: HttpOnly + Secure + `SameSite=Strict` cookies
  (`gomo6_access_token`, `gomo6_refresh_token`), JWT access 1 час, refresh opaque
  с ротацией и SHA-256-хешем в Redis, blacklist по `jti`.
- CSRF: double-submit (`gomo6_csrf` cookie + `X-CSRF-Token`) проверяется в
  `AuthCacheMiddleware` для cookie-auth мутаций; Bearer-клиенты (API) не затронуты.
- `?token=` в query запрещён глобально middleware.
- WebSocket `/ws`: аутентификация первым фреймом `auth` (или HttpOnly cookie),
  проверка `Origin` по `ALLOWED_ORIGINS`, pre-auth лимит 20 upgrade/IP/мин
  (fail-closed при ошибке Redis), 60 сообщений/мин на пользователя, подписка на
  `chat_<conversationID>` только после проверки членства; при выходе/удалении
  участника — принудительный unsubscribe.
- 2FA (TOTP), recovery codes, passkeys, device trust — на уровне аккаунта.

## 3. Авторизация и лимиты

- Явные проверки членства (`loadAccess`/`requireMember`) обязательны во всех
  ручках; RLS — defense-in-depth, а не единственный барьер.
- Блокировки (`user_blocks`) и `privacy_settings.visibility->>'dm_policy'`
  проверяются на создании диалога и на каждом write-пути (send/edit/reaction/
  pin/voice), блокировка невидима заблокированной стороне.
- Rate limiting messenger: чтение 300/мин, запись 120/мин на пользователя.
- Вложения: ключ только `<userID>/messenger/...`, проверка существования объекта,
  `preview_key == url + ".preview.jpg"`, выдача только участнику переписки через
  `message_attachments`, `safeContentHeaders`, `nosniff`, `CSP: sandbox`.
- Валидация: контент ≤ 4000 рун, HTML-теги запрещены, лимиты `payload`/rich/
  notes-meta, ≤ 10 вложений, ≤ 50 МБ на объект.

## 4. RLS и роль БД

RLS-политики (`ENABLE` + `FORCE ROW LEVEL SECURITY`) есть на всех таблицах
мессенджера (миграция `209_messenger_rls_complete.sql` добавляет FORCE на
`message_reactions`, `message_voice_listens`, `chat_pinned_messages` и полный
набор SELECT/INSERT/UPDATE/DELETE-политик через SECURITY DEFINER helper-функции,
чтобы обычная роль не упиралась в отсутствие политики). Миграции `210`–`212`
добавляют SECURITY DEFINER для `find_or_create_conversation` /
`find_or_create_notes_conversation`, разрешают создателю видеть только что
созданную группу (`RETURNING id`) и разрешают member-обновление `chat_members`
для пересчёта unread/clear-history. Всё это проверено на реальном PostgreSQL
интеграционным тестом (`TestMessengerRLSRealTables`). Но **superuser и роли с
`BYPASSRLS` их обходят**. Дефолтный
`POSTGRES_USER` в docker-compose — superuser, поэтому для реальной работы RLS
нужна отдельная роль приложения:

```bash
APP_DB_PASSWORD='...' scripts/setup-db-role.sh
# затем в окружении backend:
# DATABASE_URL=postgres://gomo6_app:<pass>@postgres:5432/gomo6?sslmode=disable
# MIGRATION_DATABASE_URL=postgres://gomo6:<pass>@postgres:5432/gomo6?sslmode=disable
# REQUIRE_NON_SUPERUSER_DB=true
```

`database.InitDB` проверяет `pg_roles` для `current_user`:
- не-superuser/NOBYPASSRLS → `[RLS] ... defense-in-depth active`;
- superuser/BYPASSRLS → громкий warning; при `REQUIRE_NON_SUPERUSER_DB=true`
  (и без `ALLOW_SUPERUSER_DB=true`) — fatal на старте.
Миграции при `MIGRATION_DATABASE_URL` выполняются отдельным owner-соединением,
а runtime-роль остаётся least-privileged.

### 4.1. Привилегированный системный пул (только для фоновых/серверных путей)

Когда приложение работает под `gomo6_app`, RLS не даёт делать межпользовательские
служебные выборки (список участников для fan-out, получатели push, бот-мост,
проверка ссылок на вложения, storage-прокси, Bot API/дропсы, WitchHut). Для них
`routes.SetupRoutes` поднимает отдельный bounded-пул из `MIGRATION_DATABASE_URL`
(или `SYSTEM_DATABASE_URL`), а пользовательские REST-пути мессенджера остаются на
`gomo6_app` с RLS-транзакцией на запрос. На системном пуле явные проверки членства
в Go всё равно обязательны — RLS там является не барьером, а runtime-путём для
обычных запросов. В dev/тестах без admin-URL оба пула совпадают.

## 5. Как это работает в рантайме

- `SendMessage` пишет шифротекст в БД и в preview; plaintext никогда не
  публикуется в Redis (в `realtime:chat` идёт `encrypted_content`), hub
  расшифровывает его в памяти перед WSS-доставкой. Для opaque-диалогов
  (notes/E2E) сервер пересылает клиентский ciphertext как есть.
- Push для server-mode содержит текст сообщения (Web Push шифрует payload до
  браузера; для E2E/notes — generic body).
- Поиск по сообщениям server-mode расшифровывает ограниченное окно (до 2000
  последних сообщений) на сервере; для opaque-диалогов поиск локальный.
- Удаление сообщения: soft-delete-маркер для delta-sync (`deleted_at`) +
  очистка content/payload/enc_*, каскад attachments/reactions/receipts/pins,
  удаление объектов S3. В 1:1/E2E-чате удалить сообщение **для всех может только
  автор** (получатель получает 403 — чужую переписку стереть нельзя); в группах
  и service-thread правило мягче. История/диалог (`ClearHistory`/
  `DeleteConversation`) удаляются для всех участников, но API требует явный
  `?scope=all` (иначе 400) — случайное/неявное стирание чужой переписки исключено.
- Retention: `cmd/messenger-retention` чистит tombstones старше 30 дней и
  осиротевшие объекты `uploads/*/messenger/*` старше 7 дней (dry-run по
  умолчанию, `-apply` для удаления).

## 6. Известные ограничения и остаточные риски

1. Сервер/админ/компрометация мастер-ключа читает переписку — свойство модели.
2. Метаданные (кто с кем, время, реакции, вложения, read/delivery) не шифруются.
3. XSS/расширение/чужое устройство: сессия в HttpOnly, но действия от имени
   пользователя и локальные данные (IndexedDB-кэш, outbox, ключи заметок в
   localStorage) доступны скрипту в origin. CSP настроен в `Caddyfile`.
4. 1:1 E2E (`e2e1:` / `messenger_device_keys`) — экспериментальная заготовка:
   без верификации ключей/мультидевайса/шифрования медиа и с односторонним
   переключением режима; endpoint'ы возвращают 403, пока не задан
   `MESSENGER_E2E_EXPERIMENTAL=1`. Не рекламируется как E2E.
5. Ротация ключей требует запуска `reencrypt-messenger`; без прогона старые
   строки продолжают читаться, пока их key id есть в keyring.
6. `REQUIRE_NON_SUPERUSER_DB` по умолчанию не fatal, чтобы обновление бинаря
   не ломало существующие деплои; включайте после `scripts/setup-db-role.sh`.

## 7. Отчёт об уязвимости

Не создавайте публичный issue. Свяжитесь с разработчиками напрямую и дайте
время на исправление до раскрытия.
