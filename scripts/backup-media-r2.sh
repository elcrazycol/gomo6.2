#!/usr/bin/env bash
# Daily incremental mirror of Garage S3 media buckets to Cloudflare R2.
#
# Installed on the VPS as /usr/local/sbin/gomo6-backup-media and run by
# gomo6-backup-media.timer. Uses the same /etc/gomo6-backup.env as the DB
# backup for R2 credentials; Garage S3 credentials come from the
# garage_keys volume (written by garage-init).
#
# Sync semantics:
#   * rclone sync mirrors prod -> encrypted crypt remote -> r2:g6-bucket/<crypt>/
#     (rclone crypt: AES-256-CTR + NaCl secretbox, filenames and directory
#     names encrypted too — R2 only ever sees ciphertext).
#   * files deleted in prod are NOT dropped immediately: --backup-dir moves
#     them to the encrypted garage-trash/<YYYY-MM-DD>/<bucket>, and trash
#     folders older than MEDIA_TRASH_RETENTION_DAYS (default 30) are purged.
#     So the backup size stays bounded (current media + 30 days of deletions).
#   * --size-only: media keys are content-addressed/immutable, so we do not
#     re-upload objects whose modtime drifted during the S3 copy.
set -euo pipefail

CONFIG_FILE="${GOMO6_BACKUP_ENV:-/etc/gomo6-backup.env}"
if [ -r "$CONFIG_FILE" ]; then
  # shellcheck disable=SC1090
  . "$CONFIG_FILE"
fi

: "${R2_ACCOUNT_ID:?R2_ACCOUNT_ID is required}"
: "${R2_BUCKET:?R2_BUCKET is required}"
: "${R2_ACCESS_KEY_ID:?R2_ACCESS_KEY_ID is required}"
: "${R2_SECRET_ACCESS_KEY:?R2_SECRET_ACCESS_KEY is required}"
: "${MEDIA_CRYPT_PASSWORD_OBSCURED:?MEDIA_CRYPT_PASSWORD_OBSCURED is required}"
: "${MEDIA_CRYPT_SALT_OBSCURED:?MEDIA_CRYPT_SALT_OBSCURED is required}"

GARAGE_KEYS_FILE="${GARAGE_KEYS_FILE:-/var/lib/docker/volumes/gomo62_garage_keys/_data/s3.env}"
GARAGE_S3_ENDPOINT="${GARAGE_S3_ENDPOINT:-http://127.0.0.1:3900}"
GARAGE_S3_REGION="${GARAGE_S3_REGION:-garage}"
GARAGE_BUCKETS="${GARAGE_BUCKETS:-content post-images avatars uploads emojis gift-layers gamification wall awards stories}"
MEDIA_TRASH_RETENTION_DAYS="${MEDIA_TRASH_RETENTION_DAYS:-30}"
METRICS_FILE="${MEDIA_METRICS_FILE:-/var/lib/gomo6-node-exporter/backups-media.prom}"

START="$(date +%s)"
TODAY="$(date -u +%F)"
METRICS_WRITTEN=0

[ -r "$GARAGE_KEYS_FILE" ] || { echo "gomo6-backup-media: missing $GARAGE_KEYS_FILE" >&2; exit 1; }
# shellcheck disable=SC1090
. "$GARAGE_KEYS_FILE"
: "${GARAGE_S3_ACCESS_KEY:?GARAGE_S3_ACCESS_KEY missing from $GARAGE_KEYS_FILE}"
: "${GARAGE_S3_SECRET_KEY:?GARAGE_S3_SECRET_KEY missing from $GARAGE_KEYS_FILE}"

export RCLONE_CONFIG_GARAGE_TYPE=s3
export RCLONE_CONFIG_GARAGE_PROVIDER=Other
export RCLONE_CONFIG_GARAGE_ENDPOINT="$GARAGE_S3_ENDPOINT"
export RCLONE_CONFIG_GARAGE_REGION="$GARAGE_S3_REGION"
export RCLONE_CONFIG_GARAGE_ACCESS_KEY_ID="$GARAGE_S3_ACCESS_KEY"
export RCLONE_CONFIG_GARAGE_SECRET_ACCESS_KEY="$GARAGE_S3_SECRET_KEY"
export RCLONE_CONFIG_GARAGE_FORCE_PATH_STYLE=true
export RCLONE_CONFIG_GARAGE_NO_CHECK_BUCKET=true

export RCLONE_CONFIG_R2_TYPE=s3
export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_R2_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
export RCLONE_CONFIG_R2_REGION=auto
export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true

# Encrypted view over the whole bucket: r2crypt:garage/... and
# r2crypt:garage-trash/... are stored in R2 as ciphertext with encrypted names.
export RCLONE_CONFIG_R2CRYPT_TYPE=crypt
export RCLONE_CONFIG_R2CRYPT_REMOTE="r2:${R2_BUCKET}"
export RCLONE_CONFIG_R2CRYPT_FILENAME_ENCRYPTION=standard
export RCLONE_CONFIG_R2CRYPT_DIRECTORY_NAME_ENCRYPTION=true
export RCLONE_CONFIG_R2CRYPT_PASSWORD="$MEDIA_CRYPT_PASSWORD_OBSCURED"
export RCLONE_CONFIG_R2CRYPT_PASSWORD2="$MEDIA_CRYPT_SALT_OBSCURED"

read_metric() {
  local key="$1"
  if [ -f "$METRICS_FILE" ]; then
    awk -v k="$key" '$1 == k {print $2; found=1} END {if (!found) print 0}' "$METRICS_FILE"
  else
    echo 0
  fi
}

write_metrics() {
  local ok="$1" size="$2" dur="$3"
  local now failures last_success
  now="$(date +%s)"
  failures="$(read_metric gomo6_backup_media_failures_total)"
  last_success="$(read_metric gomo6_backup_media_last_success_timestamp_seconds)"
  case "$ok" in
    1) last_success="$now" ;;
    *) failures=$((failures + 1)) ;;
  esac
  mkdir -p "$(dirname "$METRICS_FILE")"
  cat >"${METRICS_FILE}.tmp" <<EOF
# HELP gomo6_backup_media_last_attempt_success 1 if the last media backup succeeded, 0 otherwise.
# TYPE gomo6_backup_media_last_attempt_success gauge
gomo6_backup_media_last_attempt_success ${ok}
# HELP gomo6_backup_media_last_success_timestamp_seconds Unix time of the last successful media backup.
# TYPE gomo6_backup_media_last_success_timestamp_seconds gauge
gomo6_backup_media_last_success_timestamp_seconds ${last_success}
# HELP gomo6_backup_media_last_duration_seconds Duration of the last media backup attempt in seconds.
# TYPE gomo6_backup_media_last_duration_seconds gauge
gomo6_backup_media_last_duration_seconds ${dur}
# HELP gomo6_backup_media_last_size_bytes Total bytes stored under garage/ in R2 after the sync.
# TYPE gomo6_backup_media_last_size_bytes gauge
gomo6_backup_media_last_size_bytes ${size}
# HELP gomo6_backup_media_failures_total Total number of failed media backup attempts.
# TYPE gomo6_backup_media_failures_total counter
gomo6_backup_media_failures_total ${failures}
EOF
  mv "${METRICS_FILE}.tmp" "$METRICS_FILE"
  METRICS_WRITTEN=1
}

on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ "$METRICS_WRITTEN" -eq 0 ]; then
    write_metrics 0 0 "$(( $(date +%s) - START ))" || true
  fi
  exit "$rc"
}
trap on_exit EXIT

exec 9>/run/gomo6-backup-media.lock
if ! flock -n 9; then
  echo "gomo6-backup-media: another run is already in progress" >&2
  exit 0
fi

echo "gomo6-backup-media: syncing Garage -> encrypted r2crypt:garage/ (trash ${MEDIA_TRASH_RETENTION_DAYS}d)..."
for bucket in $GARAGE_BUCKETS; do
  echo "  - ${bucket}"
  rclone sync "garage:${bucket}" "r2crypt:garage/${bucket}" \
    --backup-dir "r2crypt:garage-trash/${TODAY}/${bucket}" \
    --size-only --fast-list --transfers 4 --checkers 8 \
    --retries 5 --retries-sleep 10s --low-level-retries 10 \
    --contimeout 30s --timeout 5m
done

# Purge trash folders older than MEDIA_TRASH_RETENTION_DAYS (folder names are
# UTC dates, so retention is based on the deletion date, not object mtime).
CUTOFF=$(( $(date +%s) - MEDIA_TRASH_RETENTION_DAYS * 86400 ))
while IFS= read -r entry; do
  day="${entry%/}"
  case "$day" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
    *) continue ;;
  esac
  day_epoch="$(date -u -d "$day" +%s 2>/dev/null || echo 0)"
  if [ "$day_epoch" -gt 0 ] && [ "$day_epoch" -lt "$CUTOFF" ]; then
    echo "  purging old trash garage-trash/${day}"
    rclone purge "r2crypt:garage-trash/${day}" --retries 3 --low-level-retries 5
  fi
done < <(rclone lsf --dirs-only "r2crypt:garage-trash" 2>/dev/null || true)

SIZE="$(rclone size "r2crypt:garage" --json --fast-list 2>/dev/null \
  | python3 -c 'import json,sys; print(int(json.load(sys.stdin).get("bytes", 0)))' 2>/dev/null || echo 0)"

DURATION=$(( $(date +%s) - START ))
write_metrics 1 "$SIZE" "$DURATION"
echo "gomo6-backup-media: ok size=${SIZE} bytes duration=${DURATION}s"
