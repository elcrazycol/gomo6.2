# Внедрение усиления мессенджера на VPS

Пошаговый runbook для уже работающего сервера `/root/gomo6.2` (тот же путь, что
ищет `scripts/restart-service.sh`). Все шаги идемпотентны; секреты не печатаются.

## Предварительно

1. Убедиться, что на VPS задеплоен образ backend с v3-шифрованием и утилитой
   `reencrypt-messenger` (появляется после обычного merge → deploy этого PR).
2. Сделать бэкап БД и `.env`:

```bash
ssh root@VPS 'cd /root/gomo6.2 && \
  docker compose exec -T postgres pg_dump -U gomo6 gomo6 > /root/gomo6_db_$(date +%Y%m%d).sql && \
  cp .env /root/gomo6_env_$(date +%Y%m%d).bak && \
  ls -lh /root/gomo6_db_*.sql /root/gomo6_env_*.bak | tail -2'
```

`MESSENGER_ENCRYPTION_KEY` из `.env` должен быть сохранён отдельно (без него
расшифровать историю невозможно).

## Шаг 1. Роль приложения для RLS + переменные

На VPS (из корня репозитория):

```bash
ssh root@VPS 'cd /root/gomo6.2 && bash scripts/vps-messenger-hardening.sh'
```

Скрипт:
- создаёт `.env.bak.<timestamp>`;
- вызывает `scripts/setup-db-role.sh` и создаёт/обновляет роль `gomo6_app`
  (`LOGIN NOSUPERUSER NOBYPASSRLS`) со случайным паролем;
- дописывает в `.env`:
  - `APP_DATABASE_URL=postgres://gomo6_app:<pass>@postgres:5432/gomo6?sslmode=disable`
  - `MIGRATION_DATABASE_URL=postgres://gomo6:<POSTGRES_PASSWORD>@postgres:5432/gomo6?sslmode=disable`
  - `REQUIRE_NON_SUPERUSER_DB=true`
  - `MESSENGER_E2E_EXPERIMENTAL=false`
  - `MESSENGER_ENCRYPTION_KEY_ID=k1`
  - `MESSENGER_ENCRYPTION_KEYS=k1=<текущий MESSENGER_ENCRYPTION_KEY>`
- проверяет `docker compose config`.

`docker-compose.yml` теперь подставляет `DATABASE_URL` из `APP_DATABASE_URL`
(если переменная не задана — старое поведение с `gomo6` сохраняется), а миграции
при наличии `MIGRATION_DATABASE_URL` идут отдельным owner-соединением.

## Шаг 2. Перезапуск backend и проверка RLS

```bash
ssh root@VPS 'cd /root/gomo6.2 && docker compose up -d --no-build backend && \
  sleep 5 && docker compose logs --tail=80 backend | grep -E "\[RLS\]|migration"'
```

Ожидаемо в логах:

```
[Routes] privileged system DB pool enabled
[RLS] database role "gomo6_app" is subject to RLS (defense-in-depth active)
```

Привилегированный пул (`MIGRATION_DATABASE_URL`) используется только для
фоновых/серверных путей (fan-out участников, push-получатели, bot-мост,
storage-прокси, Bot API/дропсы, WitchHut) и maintenance-команд; пользовательские
REST-пути мессенджера идут через `gomo6_app` с RLS-транзакцией на запрос.

Если видно `FATAL ... superuser` — значит `APP_DATABASE_URL` не подхватился
(проверить `docker compose config | grep DATABASE_URL`).

Проверка здоровья:

```bash
ssh root@VPS 'curl -fsS https://gomo6.wtf/api/v1/health || curl -fsS http://127.0.0.1:8080/health || true'
```

(эндпоинт `/health` смотрится на backend-контейнере; снаружи — через Caddy).

## Шаг 3. Перешифровка в v3-конверт (идемпотентно)

```bash
ssh root@VPS 'cd /root/gomo6.2 && docker compose run --rm -T backend ./reencrypt-messenger'
ssh root@VPS 'cd /root/gomo6.2 && docker compose run --rm -T backend ./reencrypt-messenger -attachments'
```

Первый прогон переведёт `chat_messages.content` и `last_message_preview` в
`gomo6enc3:<key_id>:<purpose>:...`, второй — объекты приватного бакета
`uploads` в объектный конверт `G6ENC3`. Notes/E2E-диалоги не трогаются.
Команду можно запускать повторно: уже перешифрованные строки пропускаются.

## Шаг 3b. Retention (регулярная чистка)

После деплоя можно раз в сутки чистить старые tombstones (маркеры удаления
старше 30 дней) и осиротевшие объекты `uploads/*/messenger/*`:

```bash
# dry-run (по умолчанию): только печатает, что будет удалено
docker compose run --rm -T backend ./messenger-retention
# боевой запуск
docker compose run --rm -T backend ./messenger-retention -apply
```

На VPS добавьте cron (например, `17 4 * * * cd /root/gomo6.2 && docker compose
run --rm -T backend ./messenger-retention -apply >>/var/log/gomo6-retention.log 2>&1`).
Окна настраиваются `-tombstone-days` / `-orphan-days` (по умолчанию 30/7).

## Шаг 4. Будущая ротация ключа (без простоя)

```bash
ssh root@VPS 'cd /root/gomo6.2'
NEW_KEY=$(openssl rand -hex 32)
# в .env: MESSENGER_ENCRYPTION_KEYS=old=<текущий>,new=$NEW_KEY
#        MESSENGER_ENCRYPTION_KEY_ID=new
docker compose up -d --no-build backend
docker compose run --rm -T backend ./reencrypt-messenger
docker compose run --rm -T backend ./reencrypt-messenger -attachments
# убедиться, что в логах нет ошибок decrypt/encrypt, и только потом убрать old=... из .env
```

Пока старый ключ остаётся в `MESSENGER_ENCRYPTION_KEYS`, старые строки читаются.
После удаления старого ключа из keyring они перестанут расшифровываться — это
ожидаемый fail-closed; запускать чистку только после успешного reencrypt.

## Откат

- Код: обычный `git revert` + деплой (или `TAG=sha-<commit> bash /tmp/gomo6-restart-service.sh backend`).
- `.env`: восстановить из `.env.bak.<timestamp>`.
- Ключи: использовать прежний `MESSENGER_ENCRYPTION_KEY` / keyring из бэкапа.
- Роль `gomo6_app`: можно не удалять; при откате просто убрать
  `APP_DATABASE_URL`/`MIGRATION_DATABASE_URL`/`REQUIRE_NON_SUPERUSER_DB` из `.env`.

## Чек-лист после внедрения

- [ ] `docker compose logs backend | grep '\[RLS\]'` показывает `subject to RLS`.
- [ ] `docker compose run --rm -T backend ./reencrypt-messenger` завершился с `errors=0`.
- [ ] `SELECT current_user` в backend-соединении = `gomo6_app`.
- [ ] Тексты сообщений и вложения читаются в вебе после перезапуска.
- [ ] `MESSENGER_E2E_EXPERIMENTAL=false`.
