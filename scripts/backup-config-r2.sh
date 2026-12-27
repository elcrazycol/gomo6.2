#!/usr/bin/env bash
# Daily encrypted archive of the deployment's config and secrets to R2.
#
# Installed on the VPS as /usr/local/sbin/gomo6-backup-config and run by
# gomo6-backup-config.timer. The tar.gz is encrypted with the same age public
# key as the DB dump (private key lives on the Mac, not on the VPS):
#   .env, .garage.toml, garage_keys/s3.env, observability/alertmanager.yml,
#   Caddyfile, docker-compose.yml
#
# Restoring the DB alone is not enough without .env (JWT_SECRET,
# MESSENGER_ENCRYPTION_KEY, POSTGRES_PASSWORD) and Garage credentials — that's
# why these are archived alongside it.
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
: "${AGE_PUBLIC_KEY:?AGE_PUBLIC_KEY is required}"

APP_DIR="${APP_DIR:-/root/gomo6.2}"
GARAGE_KEYS_FILE="${GARAGE_KEYS_FILE:-/var/lib/docker/volumes/gomo62_garage_keys/_data/s3.env}"
LOCAL_DIR="${CONFIG_LOCAL_DIR:-/root/backups/r2-config}"
LOCAL_KEEP="${CONFIG_LOCAL_KEEP:-3}"
REMOTE_RETENTION_DAYS="${CONFIG_RETENTION_DAYS:-30}"
METRICS_FILE="${CONFIG_METRICS_FILE:-/var/lib/gomo6-node-exporter/backups-config.prom}"

TS="$(date -u +%Y-%m-%dT%H%M%SZ)"
NAME="gomo6-config-${TS}.tar.gz.age"
REMOTE="r2:${R2_BUCKET}/config/${NAME}"
START="$(date +%s)"
TMP=""
METRICS_WRITTEN=0

export RCLONE_CONFIG_R2_TYPE=s3
export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_R2_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
export RCLONE_CONFIG_R2_REGION=auto
export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true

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
  failures="$(read_metric gomo6_backup_config_failures_total)"
  last_success="$(read_metric gomo6_backup_config_last_success_timestamp_seconds)"
  case "$ok" in
    1) last_success="$now" ;;
    *) failures=$((failures + 1)) ;;
  esac
  mkdir -p "$(dirname "$METRICS_FILE")"
  cat >"${METRICS_FILE}.tmp" <<EOF
# HELP gomo6_backup_config_last_attempt_success 1 if the last config backup succeeded, 0 otherwise.
# TYPE gomo6_backup_config_last_attempt_success gauge
gomo6_backup_config_last_attempt_success ${ok}
# HELP gomo6_backup_config_last_success_timestamp_seconds Unix time of the last successful config backup.
# TYPE gomo6_backup_config_last_success_timestamp_seconds gauge
gomo6_backup_config_last_success_timestamp_seconds ${last_success}
# HELP gomo6_backup_config_last_duration_seconds Duration of the last config backup attempt in seconds.
# TYPE gomo6_backup_config_last_duration_seconds gauge
gomo6_backup_config_last_duration_seconds ${dur}
# HELP gomo6_backup_config_last_size_bytes Encrypted config archive size in bytes.
# TYPE gomo6_backup_config_last_size_bytes gauge
gomo6_backup_config_last_size_bytes ${size}
# HELP gomo6_backup_config_failures_total Total number of failed config backup attempts.
# TYPE gomo6_backup_config_failures_total counter
gomo6_backup_config_failures_total ${failures}
EOF
  mv "${METRICS_FILE}.tmp" "$METRICS_FILE"
  METRICS_WRITTEN=1
}

on_exit() {
  local rc=$?
  if [ -n "$TMP" ]; then
    rm -f "$TMP"
  fi
  if [ "$rc" -ne 0 ] && [ "$METRICS_WRITTEN" -eq 0 ]; then
    write_metrics 0 0 "$(( $(date +%s) - START ))" || true
  fi
  exit "$rc"
}
trap on_exit EXIT

exec 9>/run/gomo6-backup-config.lock
if ! flock -n 9; then
  echo "gomo6-backup-config: another run is already in progress" >&2
  exit 0
fi

FILES=(
  "${APP_DIR}/.env"
  "${APP_DIR}/.garage.toml"
  "${APP_DIR}/observability/alertmanager.yml"
  "${APP_DIR}/Caddyfile"
  "${APP_DIR}/docker-compose.yml"
  "${GARAGE_KEYS_FILE}"
)
TAR_ARGS=()
for f in "${FILES[@]}"; do
  if [ ! -f "$f" ]; then
    echo "gomo6-backup-config: missing required file ${f}" >&2
    exit 1
  fi
  TAR_ARGS+=("${f#/}")
done

mkdir -p "$LOCAL_DIR"
TMP="$(mktemp "${LOCAL_DIR}/.${NAME}.XXXXXX")"

echo "gomo6-backup-config: archiving ${#FILES[@]} files..."
tar -czf - -C / "${TAR_ARGS[@]}" | age -r "$AGE_PUBLIC_KEY" >"$TMP"

SIZE="$(wc -c <"$TMP" | tr -d ' ')"
if [ "$SIZE" -lt 64 ]; then
  echo "gomo6-backup-config: archive is suspiciously small (${SIZE} bytes)" >&2
  exit 1
fi

echo "gomo6-backup-config: uploading ${SIZE} bytes to ${REMOTE}..."
rclone copyto "$TMP" "$REMOTE" \
  --retries 5 --retries-sleep 10s --low-level-retries 10 \
  --contimeout 30s --timeout 5m

LOCAL_SHA="$(sha256sum "$TMP" | awk '{print $1}')"
REMOTE_SHA="$(rclone cat "$REMOTE" --retries 5 --low-level-retries 10 | sha256sum | awk '{print $1}')"
if [ "$LOCAL_SHA" != "$REMOTE_SHA" ]; then
  echo "gomo6-backup-config: sha256 mismatch after upload" >&2
  exit 1
fi

mv "$TMP" "${LOCAL_DIR}/${NAME}"
TMP=""

ls -1t "${LOCAL_DIR}"/gomo6-config-*.tar.gz.age 2>/dev/null \
  | tail -n +"$((LOCAL_KEEP + 1))" \
  | xargs -r rm -f

rclone delete "r2:${R2_BUCKET}/config" \
  --include "gomo6-config-*.tar.gz.age" --min-age "${REMOTE_RETENTION_DAYS}d" \
  --retries 3 --low-level-retries 5 || true

DURATION=$(( $(date +%s) - START ))
write_metrics 1 "$SIZE" "$DURATION"
echo "gomo6-backup-config: ok ${NAME} size=${SIZE} duration=${DURATION}s"
