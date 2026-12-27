# Бэкапы (PostgreSQL + медиа + конфиги → Cloudflare R2)

Три ежедневных задания на VPS складывают в приватный бакет Cloudflare R2:

| Что | Источник | В R2 | Шифрование | Retention |
|---|---|---|---|---|
| **БД** | `pg_dump -Fc -Z 9` из `gomo62-postgres-1` | `db/gomo6-<UTC>.dump.age` | `age` (pubkey на VPS) | 90 дней + 3 локально |
| **Медиа** | Garage S3 (все бакеты) через `rclone sync` | `r2crypt:garage/<bucket>/...` (в R2 — шифротекст с зашифрованными именами) | `rclone crypt` (AES-256-CTR + NaCl secretbox) | зеркало прода; удалённое уезжает в `garage-trash/<дата>/` и чистится через 30 дней |
| **Конфиги** | `.env`, `.garage.toml`, `garage_keys/s3.env`, `observability/alertmanager.yml`, `Caddyfile`, `docker-compose.yml` | `config/gomo6-config-<UTC>.tar.gz.age` | `age` (тот же pubkey) | 30 дней + 3 локально |

Всё шифруется **на VPS** до отправки: дамп и конфиги — `age` (на VPS только
публичный ключ, приватный хранится вне VPS), медиа — `rclone crypt` (в R2
попадает только шифротекст, имена файлов и папок тоже зашифрованы). Ключи
доступа R2 сами по себе ничего прочитать не могут. У `rclone crypt` пароль
симметричный, поэтому он лежит в `/etc/gomo6-backup.env` на VPS (без него
ежедневный инкрементальный бэкап невозможен) и продублирован на Mac в
`~/.config/gomo6-backup/media-crypt.txt` — если VPS скомпрометирован целиком,
медиа-бэкап расшифровать можно; от утечки R2-бакета/ключей это защищает.

## Что где лежит

| Что | Где |
|---|---|
| Скрипты | `scripts/backup-{db,media,config}-r2.sh` → `/usr/local/sbin/gomo6-backup-{db,media,config}` |
| Конфиг (секреты, chmod 600) | `/etc/gomo6-backup.env` на VPS |
| Таймеры | `gomo6-backup.timer` 03:30 UTC, `gomo6-backup-config.timer` 03:40 UTC, `gomo6-backup-media.timer` 03:45 UTC (`Persistent=true`) |
| Локальные копии | `/root/backups/r2/` (БД, 3 шт.), `/root/backups/r2-config/` (3 шт.) |
| Метрики | `/var/lib/gomo6-node-exporter/backups*.prom` → `gomo6_backup_*`, `gomo6_backup_media_*`, `gomo6_backup_config_*` |
| Приватный ключ age | **только на Mac**: `~/.config/gomo6-backup/age-key.txt` (копия в Proton Pass) |
| Пароль rclone crypt для медиа | `/etc/gomo6-backup.env` (`MEDIA_CRYPT_PASSWORD_OBSCURED` / `MEDIA_CRYPT_SALT_OBSCURED`) + plain-копия **на Mac**: `~/.config/gomo6-backup/media-crypt.txt` (сохранить в Proton Pass) |

## Ёмкость R2 (бесплатные 10 ГБ)

Оценка на сейчас (27.12.2026):

- БД: ~2.3 МБ/день × 90 = ~0.21 ГБ;
- медиа: 243 МБ в Garage + до 30 дней удалённого в `garage-trash`;
- конфиги: десятки КБ × 30.

Итого ~0.5 ГБ из 10 ГБ — запас ~20×. Рост ограничен retention-политиками:
`BackupStale`/`MediaBackupStale`/`ConfigBackupStale` следят за свежестью, а
`garage-trash` чистится по дате папки (не по mtime объекта — иначе только что
удалённый старый файл сносился бы сразу). Если медиа вырастет так, что
упрёмся в 10 ГБ — уменьшить `MEDIA_TRASH_RETENTION_DAYS` / `CONFIG_RETENTION_DAYS`
в `/etc/gomo6-backup.env` или перейти на платный R2 ($0.015/ГБ-мес).

## Первичная настройка

1. Cloudflare Dashboard → **R2 Object Storage** → bucket `g6-bucket`
   (приватный, public access выключен).
2. **R2 → Manage R2 API Tokens** → Create API token:
   - Permissions: **Object Read & Write**;
   - Specify bucket: `g6-bucket`;
   - TTL: forever (или с ротацией раз в год).
3. Прописать `/etc/gomo6-backup.env` на VPS (chmod 600):

   ```bash
   R2_ACCOUNT_ID=<account id>
   R2_BUCKET=g6-bucket
   R2_ACCESS_KEY_ID=<access key id>
   R2_SECRET_ACCESS_KEY=<secret access key>
   AGE_PUBLIC_KEY=age1...
   ```

   `AGE_PUBLIC_KEY` — из `age-keygen -y ~/.config/gomo6-backup/age-key.txt`.
   Приватный ключ (`AGE-SECRET-KEY-1...`) на VPS не кладём.

4. Garage S3 проброшен на loopback (`127.0.0.1:3900`) в `docker-compose.yml` —
   нужен для `backup-media` и ручных восстановлений. Креды Garage-скрипт читает
   из тома `gomo62_garage_keys` (`/var/lib/docker/volumes/gomo62_garage_keys/_data/s3.env`).

5. Установить скрипты и юниты:

   ```bash
   install -m 755 scripts/backup-db-r2.sh /usr/local/sbin/gomo6-backup-db
   install -m 755 scripts/backup-media-r2.sh /usr/local/sbin/gomo6-backup-media
   install -m 755 scripts/backup-config-r2.sh /usr/local/sbin/gomo6-backup-config
   cp observability/gomo6-backup*.service observability/gomo6-backup*.timer /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now gomo6-backup.timer gomo6-backup-config.timer gomo6-backup-media.timer
   systemctl start gomo6-backup.service gomo6-backup-config.service gomo6-backup-media.service
   journalctl -u gomo6-backup -u gomo6-backup-media -u gomo6-backup-config -n 30 --no-pager
   ```

   На VPS нужен свежий `rclone` (≥1.66; стоит 1.76 в `/usr/local/bin/rclone`):
   rclone 1.60 после PUT делает `HEAD ?versionId=...`, на что R2 отвечает 501.

## Проверка восстановления (раз в месяц)

На машине с приватным ключом `age` (Mac), **не в прод**:

```bash
KEY=~/.config/gomo6-backup/age-key.txt

# 1) БД: последний дамп → тестовый Postgres
FILE=$(rclone lsf r2:g6-bucket/db/ | sort | tail -1)
rclone cat "r2:g6-bucket/db/$FILE" | age -d -i "$KEY" > /tmp/gomo6-test.dump
docker run --rm -d --name gomo6-restore-test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_USER=gomo6 -e POSTGRES_DB=gomo6 postgres:18
sleep 5
docker exec -i gomo6-restore-test pg_restore -U gomo6 -d gomo6 --no-owner --no-acl < /tmp/gomo6-test.dump
docker exec gomo6-restore-test psql -U gomo6 -d gomo6 -c 'select count(*) from users;'
docker rm -f gomo6-restore-test

# 2) Конфиги: распаковать архив и посмотреть содержимое
CFG=$(rclone lsf r2:g6-bucket/config/ | sort | tail -1)
rclone cat "r2:g6-bucket/config/$CFG" | age -d -i "$KEY" | tar -tzf -

# 3) Медиа: посмотреть размеры и список бакетов через crypt-remote
rclone size r2crypt:garage --json
rclone lsf --dirs-only r2crypt:garage
rclone lsf r2crypt:garage/avatars -R | head
```

Для медиа нужен второй rclone-remote поверх R2 — `r2crypt` (тип `crypt`,
remote `r2:g6-bucket`, filename encryption `standard`, directory name
encryption `true`, пароль и salt из `~/.config/gomo6-backup/media-crypt.txt`).
Настраивается интерактивно `rclone config`: New remote → имя `r2crypt` → тип
`crypt` → remote `r2:g6-bucket` → password/salt из файла → остальное по
умолчанию. После этого `rclone copy r2crypt:garage/<bucket> garage:<bucket>`
вернёт медиа в Garage в расшифрованном виде.

Восстановление медиа в чистый Garage: поднять Garage, создать бакеты (compose
`garage-init`), затем `rclone copy r2crypt:garage/<bucket> garage:<bucket>`
с теми же ключами. Полное восстановление с нуля: конфиги → `docker compose up -d`
→ БД → медиа.

## Метрики и алерты

Каждый скрипт пишет свой textfile в `/var/lib/gomo6-node-exporter/`:

- `backups.prom` → `gomo6_backup_{last_attempt_success,last_success_timestamp_seconds,last_duration_seconds,last_size_bytes,failures_total}`;
- `backups-media.prom` → `gomo6_backup_media_*` (тот же набор, size = байты под `garage/`);
- `backups-config.prom` → `gomo6_backup_config_*`.

Правила в `observability/vmalert-rules.yml` (группа `backup`), все critical:

- `BackupFailed` / `BackupStale`, `MediaBackupFailed` / `MediaBackupStale`,
  `ConfigBackupFailed` / `ConfigBackupStale` — попытка упала (5m) или нет
  успеха >26 ч / метрика пропала (10m).

## Ротация и восстановление ключей

- Сменить ключ R2: выпустить новый токен, обновить `/etc/gomo6-backup.env`,
  прогнать все три `systemctl start gomo6-backup*.service`, старый токен отозвать.
- Потеря приватного ключа `age` = БД и конфиги не расшифровать. Держи копию в
  Proton Pass + второе плечо (Keychain/бумага).
- Потеря пароля/salt `rclone crypt` (`~/.config/gomo6-backup/media-crypt.txt`) =
  медиа-бэкап не расшифровать. Храни его в Proton Pass вместе с `age`-ключом.
- Для новой пары ключей обнови `AGE_PUBLIC_KEY` — старые объекты останутся под
  старым ключом.
