#!/usr/bin/env bash
# =============================================================================
# vps-messenger-hardening.sh — one-time hardening of an existing VPS stack.
# Run ON the VPS from the repo root (/root/gomo6.2 or /home/*/gomo6.2):
#
#   bash scripts/vps-messenger-hardening.sh
#
# What it does (idempotent):
#   1. backs up .env to .env.bak.<timestamp>;
#   2. creates/refreshes the least-privilege DB role gomo6_app
#      (NOSUPERUSER NOBYPASSRLS) and grants DML rights via
#      scripts/setup-db-role.sh;
#   3. writes APP_DATABASE_URL / MIGRATION_DATABASE_URL / REQUIRE_NON_SUPERUSER_DB
#      / MESSENGER_E2E_EXPERIMENTAL / keyring initialisation into .env
#      without echoing secrets;
#   4. prints the exact restart + re-encryption commands (it does NOT restart
#      containers by itself, so you can run it before the new image is deployed).
#
# After the new backend image is deployed (docker compose up -d --no-build backend):
#   docker compose config >/dev/null
#   docker compose up -d --no-build backend
#   docker compose run --rm -T backend ./reencrypt-messenger
#   docker compose logs --tail=50 backend | grep '\[RLS\]'
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."
[ -f docker-compose.yml ] || { echo "docker-compose.yml not found — run from the repo" >&2; exit 1; }
[ -f .env ] || { echo ".env not found" >&2; exit 1; }

get_env() {
  local key="$1"
  grep -E "^${key}=" .env | tail -n1 | cut -d= -f2- || true
}
has_env() {
  grep -qE "^${1}=" .env
}
append_env() {
  # append_env KEY VALUE — only when KEY is absent/empty
  local key="$1" value="$2"
  if has_env "$key" && [ -n "$(get_env "$key")" ]; then
    return 0
  fi
  awk -v k="$key" -v v="$value" '
    BEGIN { done = 0 }
    index($0, k "=") == 1 { print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }
  ' .env > .env.tmp
  chmod 600 .env.tmp
  mv .env.tmp .env
}

BACKUP=".env.bak.$(date -u +%Y%m%dT%H%M%SZ)"
cp -p .env "$BACKUP"
chmod 600 "$BACKUP"
echo "[hardening] backup: $BACKUP"

POSTGRES_PASSWORD="$(get_env POSTGRES_PASSWORD)"
[ -n "$POSTGRES_PASSWORD" ] || { echo "POSTGRES_PASSWORD missing in .env" >&2; exit 1; }
MESSENGER_KEY="$(get_env MESSENGER_ENCRYPTION_KEY)"
[ -n "$MESSENGER_KEY" ] || { echo "MESSENGER_ENCRYPTION_KEY missing in .env" >&2; exit 1; }
KEY_ID="$(get_env MESSENGER_ENCRYPTION_KEY_ID)"
[ -n "$KEY_ID" ] || KEY_ID="k1"

if [ -n "$(get_env APP_DATABASE_URL)" ]; then
  echo "[hardening] APP_DATABASE_URL already set — keeping existing app role credentials"
else
  APP_PASSWORD="$(openssl rand -hex 24)"
  APP_DB_PASSWORD="$APP_PASSWORD" POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
    bash scripts/setup-db-role.sh
  append_env "APP_DATABASE_URL" "postgres://gomo6_app:${APP_PASSWORD}@postgres:5432/gomo6?sslmode=disable"
fi

append_env "MIGRATION_DATABASE_URL" "postgres://gomo6:${POSTGRES_PASSWORD}@postgres:5432/gomo6?sslmode=disable"
append_env "REQUIRE_NON_SUPERUSER_DB" "true"
append_env "MESSENGER_E2E_EXPERIMENTAL" "false"
append_env "MESSENGER_ENCRYPTION_KEY_ID" "$KEY_ID"
# Seed the keyring with the existing key so later rotations can add another
# id without changing the interpretation of existing rows.
append_env "MESSENGER_ENCRYPTION_KEYS" "${KEY_ID}=${MESSENGER_KEY}"

chmod 600 .env

if docker compose config >/dev/null 2>&1; then
  echo "[hardening] docker compose config: OK"
else
  echo "[hardening] docker compose config FAILED — check .env" >&2
  exit 1
fi

cat <<'NEXT'

[hardening] .env updated. Next (after the hardened image is pulled/deployed):

  cd "$(dirname "$0")/.."
  docker compose up -d --no-build backend
  curl -fsS http://localhost:8080/health || true   # via caddy/domain normally

  # watch for: [RLS] database role "gomo6_app" is subject to RLS (defense-in-depth active)
  docker compose logs --tail=80 backend | grep '\[RLS\]'

  # migrate server-mode messages/previews to the v3 envelope (idempotent):
  docker compose run --rm -T backend ./reencrypt-messenger
  # optionally attachments (can take a while; safe to re-run):
  docker compose run --rm -T backend ./reencrypt-messenger -attachments

Key rotation later (without downtime):
  1) generate NEW_KEY=$(openssl rand -hex 32)
  2) add to .env:
       MESSENGER_ENCRYPTION_KEYS=old=<current...>,new=<NEW_KEY>
       MESSENGER_ENCRYPTION_KEY_ID=new
  3) docker compose up -d --no-build backend
  4) docker compose run --rm -T backend ./reencrypt-messenger -attachments
  5) only after the logs show 0 errors, drop old=... from MESSENGER_ENCRYPTION_KEYS
     and restart backend again.
NEXT
