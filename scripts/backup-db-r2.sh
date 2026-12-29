#!/usr/bin/env bash
# Daily encrypted PostgreSQL backup to Cloudflare R2.
#
# Installed on the VPS as /usr/local/sbin/gomo6-backup-db and run by
# gomo6-backup.timer. Config lives in /etc/gomo6-backup.env (chmod 600):
#
#   R2_ACCOUNT_ID=...
#   R2_BUCKET=gomo6-backups
#   R2_ACCESS_KEY_ID=...
#   R2_SECRET_ACCESS_KEY=...
#   AGE_PUBLIC_KEY=age1...
#
# The dump is encrypted on the VPS with age BEFORE it leaves the host, so the
# R2 credentials alone cannot read it — the private key stays offline.
#
# Writes node-exporter textfile metrics to /var/lib/gomo6-node-exporter/backups.prom
# (gomo6_backup_last_success_timestamp_seconds, ...) for the BackupStale /
# BackupFailed alert rules in observability/vmalert-rules.yml.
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

PG_CONTAINER="${PG_CONTAINER:-gomo62-postgres-1}"
PG_USER="${PG_USER:-gomo6}"
PG_DB="${PG_DB:-gomo6}"
LOCAL_DIR="${LOCAL_DIR:-/root/backups/r2}"
LOCAL_KEEP="${LOCAL_KEEP:-3}"
REMOTE_RETENTION_DAYS="${REMOTE_RETENTION_DAYS:-90}"
METRICS_FILE="${METRICS_FILE:-/var/lib/gomo6-node-exporter/backups.prom}"
REMOTE_PATH="${REMOTE_PATH:-db}"

TS="$(date -u +%Y-%m-%dT%H%M%SZ)"
NAME="gomo6-${TS}.dump.age"
REMOTE="r2:${R2_BUCKET}/${REMOTE_PATH}/${NAME}"
START="$(date +%s)"
TMP=""
METRICS_WRITTEN=0

# rclone remote "r2" defined purely through env vars — no config file with
# secrets on disk beyond /etc/gomo6-backup.env itself.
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
  failures="$(read_metric gomo6_backup_failures_total)"
  last_success="$(read_metric gomo6_backup_last_success_timestamp_seconds)"
  case "$ok" in
    1) last_success="$now" ;;
    *) failures=$((failures + 1)) ;;
  esac
  mkdir -p "$(dirname "$METRICS_FILE")"
  cat >"${METRICS_FILE}.tmp" <<EOF
# HELP gomo6_backup_last_attempt_success 1 if the last backup attempt succeeded, 0 otherwise.
# TYPE gomo6_backup_last_attempt_success gauge
gomo6_backup_last_attempt_success ${ok}
# HELP gomo6_backup_last_success_timestamp_seconds Unix time of the last successful backup.
# TYPE gomo6_backup_last_success_timestamp_seconds gauge
gomo6_backup_last_success_timestamp_seconds ${last_success}
# HELP gomo6_backup_last_duration_seconds Duration of the last backup attempt in seconds.
# TYPE gomo6_backup_last_duration_seconds gauge
gomo6_backup_last_duration_seconds ${dur}
# HELP gomo6_backup_last_size_bytes Encrypted dump size of the last backup attempt in bytes.
# TYPE gomo6_backup_last_size_bytes gauge
gomo6_backup_last_size_bytes ${size}
# HELP gomo6_backup_failures_total Total number of failed backup attempts.
# TYPE gomo6_backup_failures_total counter
gomo6_backup_failures_total ${failures}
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

# One backup at a time.
exec 9>/run/gomo6-backup.lock
if ! flock -n 9; then
  echo "gomo6-backup: another run is already in progress" >&2
  exit 0
fi

mkdir -p "$LOCAL_DIR"
TMP="$(mktemp "${LOCAL_DIR}/.${NAME}.XXXXXX")"

echo "gomo6-backup: dumping ${PG_DB} from ${PG_CONTAINER}..."
docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc -Z 9 \
  | age -r "$AGE_PUBLIC_KEY" >"$TMP"

SIZE="$(wc -c <"$TMP" | tr -d ' ')"
if [ "$SIZE" -lt 1024 ]; then
  echo "gomo6-backup: dump is suspiciously small (${SIZE} bytes)" >&2
  exit 1
fi

echo "gomo6-backup: uploading ${SIZE} bytes to ${REMOTE}..."
rclone copyto "$TMP" "$REMOTE" \
  --retries 5 --retries-sleep 10s --low-level-retries 10 \
  --contimeout 30s --timeout 5m

# Verify the object in R2 matches what we produced before counting it as a
# success (R2 egress is free; a dump is a couple of MB).
LOCAL_SHA="$(sha256sum "$TMP" | awk '{print $1}')"
REMOTE_SHA="$(rclone cat "$REMOTE" --retries 5 --low-level-retries 10 | sha256sum | awk '{print $1}')"
if [ "$LOCAL_SHA" != "$REMOTE_SHA" ]; then
  echo "gomo6-backup: sha256 mismatch after upload (local=${LOCAL_SHA} remote=${REMOTE_SHA})" >&2
  exit 1
fi

mv "$TMP" "${LOCAL_DIR}/${NAME}"
TMP=""

# Local retention (disk on the VPS is tight — keep only the last few).
ls -1t "${LOCAL_DIR}"/gomo6-*.dump.age 2>/dev/null \
  | tail -n +"$((LOCAL_KEEP + 1))" \
  | xargs -r rm -f

# Remote retention.
rclone delete "r2:${R2_BUCKET}/${REMOTE_PATH}" \
  --include "gomo6-*.dump.age" --min-age "${REMOTE_RETENTION_DAYS}d" \
  --retries 3 --low-level-retries 5 || true

DURATION=$(( $(date +%s) - START ))
write_metrics 1 "$SIZE" "$DURATION"
echo "gomo6-backup: ok ${NAME} size=${SIZE} duration=${DURATION}s"
