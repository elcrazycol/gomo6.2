#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# seed-witchhut-bot.sh — create the first-party @witchhutbot account and write
# its token into the env file (idempotent).
#
# Usage:
#   bash scripts/seed-witchhut-bot.sh            # picks .dev.env (dev) or .env
#   bash scripts/seed-witchhut-bot.sh .env       # force prod env file
#
# Requires Postgres reachable via `docker compose exec postgres` (dev or VPS).
# If the bot already exists and the env file has a matching token, nothing is
# rotated. Otherwise a fresh token is generated, stored hashed and written to
# the env file as WITCHHUT_BOT_TOKEN=...
# ──────────────────────────────────────────────────────────────────────────────
set -euo pipefail
cd "$(dirname "$0")/.."

GREEN='\033[32m'; YELLOW='\033[0;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { printf "${GREEN}✓${NC} %s\n" "$*"; }
warn() { printf "${YELLOW}⚠${NC} %s\n" "$*" >&2; }
die()  { printf "${RED}✗${NC} %s\n" "$*" >&2; exit 1; }

ENV_FILE="${1:-}"
if [ -z "$ENV_FILE" ]; then
  if [ -f .dev.env ]; then ENV_FILE=".dev.env"; else ENV_FILE=".env"; fi
fi
[ -f "$ENV_FILE" ] || touch "$ENV_FILE"

set -a
# shellcheck disable=SC1090
. "./$ENV_FILE" 2>/dev/null || true
set +a
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD missing in $ENV_FILE}"

command -v docker >/dev/null 2>&1 || die "docker not found"
docker compose exec -T postgres true >/dev/null 2>&1 || die "postgres container is not running (docker compose exec failed)"

# DDL from migration 193 (safe before the new backend is deployed).
docker compose exec -T -e PGPASSWORD="$POSTGRES_PASSWORD" postgres \
  psql -U gomo6 -d gomo6 -q -v ON_ERROR_STOP=1 -c "
ALTER TABLE bots ADD COLUMN IF NOT EXISTS short_description TEXT NOT NULL DEFAULT '';
ALTER TABLE bots ADD COLUMN IF NOT EXISTS menu_button JSONB NOT NULL DEFAULT '{\"type\":\"commands\"}'::jsonb;" >/dev/null

token_hash_of() {
  printf '%s' "$1" | openssl dgst -sha256 -hex | awk '{print $NF}'
}

existing_hash="$(docker compose exec -T -e PGPASSWORD="$POSTGRES_PASSWORD" postgres \
  psql -U gomo6 -d gomo6 -tAc "SELECT COALESCE(token_hash, '') FROM bots WHERE username = 'witchhutbot' LIMIT 1" 2>/dev/null | tr -d '[:space:]')"

reindex_bots() {
  if [ "${SKIP_REINDEX:-0}" = "1" ]; then return 0; fi
  if docker compose run --rm --no-deps -T backend ./reindex >/dev/null 2>&1; then
    ok "search index rebuilt (witchhutbot is searchable)"
  else
    warn "could not run ./reindex now — run 'docker compose run --rm -T backend ./reindex' after backend is up"
  fi
}

if [ -n "${WITCHHUT_BOT_TOKEN:-}" ] && [ -n "$existing_hash" ] && [ "$(token_hash_of "$WITCHHUT_BOT_TOKEN")" = "$existing_hash" ]; then
  ok "@witchhutbot already exists and WITCHHUT_BOT_TOKEN in $ENV_FILE is current"
  reindex_bots
  exit 0
fi

TOKEN="gomo6_bot_$(openssl rand -hex 32)"
TOKEN_HASH="$(token_hash_of "$TOKEN")"
rand4() { LC_ALL=C tr -dc 'A-Z0-9' </dev/urandom | head -c 4 || true; }
WALLET="GM6-$(rand4)-$(rand4)"

SQL="
WITH u AS (
  INSERT INTO users (id, username, display_name, email, password_hash, domain, wallet_address, is_anonymous)
  VALUES (gen_random_uuid(), 'witchhutbot', 'WitchHutBot', 'witchhutbot@bot.gomo6', '!', 'bot.gomo6', '${WALLET}', false)
  ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username
  RETURNING id
)
INSERT INTO bots (id, owner_id, user_id, username, display_name, description, short_description, token_hash, is_active)
SELECT gen_random_uuid(), u.id, u.id, 'witchhutbot', 'WitchHutBot',
       'Хижина ведьмы: создание ботов и управление ими — имя, описание, аватар, команды и токены.',
       'Хижина ведьмы: создание и управление ботами', '${TOKEN_HASH}', true
FROM u
ON CONFLICT (username) DO UPDATE SET
  token_hash = EXCLUDED.token_hash,
  display_name = EXCLUDED.display_name,
  description = EXCLUDED.description,
  short_description = EXCLUDED.short_description,
  is_active = true,
  updated_at = NOW();
UPDATE users SET display_name = 'WitchHutBot', updated_at = NOW()
WHERE username = 'witchhutbot';"

if docker compose exec -T -e PGPASSWORD="$POSTGRES_PASSWORD" postgres \
  psql -U gomo6 -d gomo6 -q -v ON_ERROR_STOP=1 -c "$SQL" >/dev/null; then
  ok "@witchhutbot ready"
else
  die "psql failed while seeding @witchhutbot"
fi

TMP="$(mktemp)"
grep -v '^WITCHHUT_BOT_TOKEN=' "$ENV_FILE" > "$TMP" || true
printf 'WITCHHUT_BOT_TOKEN=%s\n' "$TOKEN" >> "$TMP"
mv "$TMP" "$ENV_FILE"
ok "WITCHHUT_BOT_TOKEN written to $ENV_FILE"
reindex_bots
printf '\nToken (shown once): %s\n' "$TOKEN"
