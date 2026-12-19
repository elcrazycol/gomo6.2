#!/usr/bin/env bash
# =============================================================================
# public-id acceptance — docs/wiki/PUBLIC_IDS.md, фаза 4
#
# Проверяет на ЖИВОМ стеке, что публичные номера работают end-to-end:
#   * /api/v1/profiles/<номер> == /api/v1/profiles/<uuid> (то же тело);
#   * фильтры ?public_id=eq.<номер> для людей, тем и стены;
#   * OG-карточка по числовому пути /profile/<номер>;
#   * мусор в параметре — 404/400, а не 500;
#   * write-ручки принимают ТОЛЬКО UUID, и public_id нельзя задать телом запроса;
#   * sequence продолжается после backfill.
#
# Скрипт самодостаточен: поднимает бэкенд на отдельной БД (миграции применяет он
# сам) и на отдельном индексе Redis, поэтому не трогает dev-стек.
#
# Требования: Postgres на 127.0.0.1:5432 (dev infra), go, psql, curl, python3.
# Запуск:  ./scripts/public-id-acceptance.sh
# =============================================================================
set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

pass() { echo -e "${GREEN}✅ $1${NC}"; }
fail() { echo -e "${RED}❌ $1${NC}"; exit 1; }
info() { echo -e "${YELLOW}▸ $1${NC}"; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND="$ROOT/apps/backend-go"

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-gomo6}"
PGPASSWORD="${PGPASSWORD:-test123}"
export PGPASSWORD

SCRATCH_DB="${SCRATCH_DB:-gomo6_publicid_accept}"
PORT="${PORT:-18080}"
BASE="http://127.0.0.1:$PORT"
# The script gets its own Redis database: responses are cached by path/query, and
# a key left over from a previous run (same scratch database name, same fixtures)
# makes the parity checks flaky. A random index keeps concurrent runs apart;
# redis-cli clears it up front when it is installed.
REDIS_DB="${REDIS_DB:-$((RANDOM % 15 + 1))}"
REDIS_URL="${REDIS_URL:-redis://:redispass123@127.0.0.1:6379/$REDIS_DB}"
if command -v redis-cli >/dev/null 2>&1; then
  redis-cli -u "$REDIS_URL" flushdb >/dev/null 2>&1 || true
fi
JWT_SECRET="${JWT_SECRET:-$(openssl rand -hex 32)}"
SERVER_BIN="$(mktemp -t gomo6-accept-server.XXXXXX)"
SERVER_LOG="$(mktemp -t gomo6-accept-server.XXXXXX.log)"
SERVER_PID=""

psql_scratch() { psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$SCRATCH_DB" -tAc "$1"; }

cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  pkill -f "$SERVER_BIN" 2>/dev/null || true
  psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -q \
    -c "DROP DATABASE IF EXISTS $SCRATCH_DB" >/dev/null 2>&1 || true
  rm -f "$SERVER_BIN" "$SERVER_LOG"
}
trap cleanup EXIT

echo "=== public-id acceptance ==="
echo "DB:  $SCRATCH_DB @ $PGHOST:$PGPORT   backend: $BASE"
echo ""

command -v psql >/dev/null || fail "psql not found"
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -tAc "select 1" >/dev/null \
  || fail "Postgres is not reachable — start the dev infra (make dev)"

# ── 1. Fresh database; the backend applies the migrations itself ───────────
info "recreating $SCRATCH_DB"
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -q \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$SCRATCH_DB'" >/dev/null 2>&1 || true
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -q \
  -c "DROP DATABASE IF EXISTS $SCRATCH_DB" -c "CREATE DATABASE $SCRATCH_DB" \
  || fail "cannot recreate the scratch database"

info "building the server"
(cd "$BACKEND" && go build -o "$SERVER_BIN" ./cmd/server) || fail "go build failed"

info "starting the server (it applies all migrations on boot)"
(
  cd "$(mktemp -d)" # no .env in CWD, so godotenv cannot inject anything
  exec env DATABASE_URL="postgres://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$SCRATCH_DB?sslmode=disable" \
  REDIS_URL="$REDIS_URL" \
  SERVER_PORT="$PORT" \
  JWT_SECRET="$JWT_SECRET" \
  MIGRATIONS_DIR="$BACKEND/migrations" \
  ENVIRONMENT=development \
  TURNSTILE_DISABLED=1 \
  ALLOWED_ORIGINS="$BASE" \
  METRICS_TOKEN="" \
  "$SERVER_BIN" >"$SERVER_LOG" 2>&1
) &
SERVER_PID=$!

# /health answers even BEFORE the heavy init (and therefore before the
# migrations finish), so readiness must be probed on a real API route — otherwise
# the seed below would run against a half-migrated schema.
READY=0
for _ in $(seq 1 240); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    tail -20 "$SERVER_LOG"
    fail "server exited during startup"
  fi
  if curl -sf -o /dev/null "$BASE/api/v1/boards"; then READY=1; break; fi
  sleep 0.5
done
[ "$READY" = "1" ] || { tail -20 "$SERVER_LOG"; fail "server did not finish initialising"; }
grep -q "RunMigrations: complete" "$SERVER_LOG" || { tail -20 "$SERVER_LOG"; fail "migrations did not complete"; }
pass "server is up and migrations were applied"

# ── 2. Fixtures (public_id comes from the sequence) ───────────────────────
USER_UUID="11111111-1111-1111-1111-111111111111"
THREAD_UUID="22222222-2222-2222-2222-222222222222"
WALL_UUID="33333333-3333-3333-3333-333333333333"

psql_scratch "
  INSERT INTO users (id, username, email, password_hash, wallet_address)
  VALUES ('$USER_UUID', 'accept_user', 'accept@test.local', 'x', '0xaccept');
  INSERT INTO threads (id, user_id, title, content)
  VALUES ('$THREAD_UUID', '$USER_UUID', 'Accept thread', 'accept thread body');
  INSERT INTO profile_wall_posts (id, user_id, author_id, content)
  VALUES ('$WALL_UUID', '$USER_UUID', '$USER_UUID', 'accept wall post');
" >/dev/null || fail "seeding failed"

USER_PID="$(psql_scratch "SELECT public_id FROM users WHERE id = '$USER_UUID'")"
THREAD_PID="$(psql_scratch "SELECT public_id FROM threads WHERE id = '$THREAD_UUID'")"
WALL_PID="$(psql_scratch "SELECT public_id FROM profile_wall_posts WHERE id = '$WALL_UUID'")"
echo "    assigned numbers: user=$USER_PID thread=$THREAD_PID wall_post=$WALL_PID"

# The service row (owner of the dashboard OAuth app) must stay OUT of the human
# numbering: it holds NULL instead of a number, so no real account is displaced
# and its row is unreachable through /profile/<n> (the resolver only accepts
# positive decimals, the frontend falls back to the UUID link).
SYSTEM_PID="$(psql_scratch "SELECT COALESCE(public_id::text, 'null') FROM users WHERE username = '__system__'")"
[ "$SYSTEM_PID" = "null" ] || fail "the service account holds $SYSTEM_PID, expected NULL"
for sentinel in -1 0; do
  GOT="$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/profiles/$sentinel")"
  [ "$GOT" = "404" ] || fail "/profiles/$sentinel: expected 404, got $GOT"
done
pass "the service account is outside the human numbering (public_id = NULL, /profiles/-1 → 404)"

[ "$USER_PID" = "1" ]   || fail "users base: expected 1, got $USER_PID"
[ "$THREAD_PID" = "1" ] || fail "threads base: expected 1, got $THREAD_PID"
[ "$WALL_PID" = "1" ]    || fail "wall posts base: expected 1, got $WALL_PID"
pass "numbering starts at 1 on a fresh database (1 / 1 / 1)"

# ── helpers ───────────────────────────────────────────────────────────────
json_data() { python3 -c 'import sys,json; print(json.dumps(json.load(sys.stdin).get("data"), sort_keys=True, ensure_ascii=False))'; }
status_of() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

# ── 3. Parity: number == UUID ─────────────────────────────────────────────
A="$(curl -sf "$BASE/api/v1/profiles/$USER_PID" | json_data)"
B="$(curl -sf "$BASE/api/v1/profiles/$USER_UUID" | json_data)"
[ "$A" = "$B" ] || { echo "number: $A"; echo "uuid:   $B"; fail "/profiles/<number> differs from /profiles/<uuid>"; }
pass "/api/v1/profiles/$USER_PID == /api/v1/profiles/<uuid>"
echo "$A" | python3 -c '
import sys, json
want = int(sys.argv[1])
data = json.load(sys.stdin)
assert data.get("public_id") == want, f"public_id={data.get("public_id")}"
' "$USER_PID" || fail "the profile payload does not carry public_id"
pass "the profile payload carries public_id"

A="$(curl -sf "$BASE/api/v1/threads/$THREAD_PID" | json_data)"
B="$(curl -sf "$BASE/api/v1/threads/$THREAD_UUID" | json_data)"
[ "$A" = "$B" ] || { echo "number: $A"; echo "uuid:   $B"; fail "/threads/<number> differs from /threads/<uuid>"; }
echo "$A" | python3 -c '
import sys, json
want = int(sys.argv[1])
data = json.load(sys.stdin)
assert data.get("public_id") is not None, "thread public_id missing"
assert data.get("user_public_id") == want, f"user_public_id={data.get("user_public_id")}"
' "$USER_PID" || fail "the thread payload does not carry the author's user_public_id"
pass "/api/v1/threads/$THREAD_PID == /api/v1/threads/<uuid>, author number present"

# ── 4. Filters ────────────────────────────────────────────────────────────
COUNT="$(curl -sf "$BASE/api/v1/profiles?public_id=eq.$USER_PID" | python3 -c 'import sys,json; print(len(json.load(sys.stdin)["data"]))')"
[ "$COUNT" = "1" ] || fail "?public_id=eq.$USER_PID returned $COUNT rows"
pass "?public_id=eq.<number> resolves a profile"

COUNT="$(curl -sf "$BASE/api/v1/threads?public_id=eq.$THREAD_PID" | python3 -c 'import sys,json; print(len(json.load(sys.stdin)["data"]))')"
[ "$COUNT" = "1" ] || fail "threads?public_id=eq.$THREAD_PID returned $COUNT rows"
pass "?public_id=eq.<number> resolves a thread"

WALL_ROW="$(curl -sf "$BASE/api/v1/profile_wall_posts?user_id=eq.$USER_UUID&public_id=eq.$WALL_PID")"
echo "$WALL_ROW" | python3 -c '
import sys, json
want_post, want_owner = int(sys.argv[1]), int(sys.argv[2])
rows = json.load(sys.stdin).get("data") or []
assert len(rows) == 1, f"expected 1 wall post, got {len(rows)}"
row = rows[0]
assert row.get("public_id") == want_post, f"post public_id={row.get("public_id")}"
assert row.get("user_public_id") == want_owner, f"owner user_public_id={row.get("user_public_id")}"
author = row.get("author") or {}
assert author.get("public_id") == want_owner, f"author public_id={author.get("public_id")}"
' "$WALL_PID" "$USER_PID" || fail "the wall payload is missing numbers"
pass "wall payload: post number, owner number and author number all present"

# ── 5. OG cards (crawler path) ────────────────────────────────────────────
OG="$(curl -s -H 'User-Agent: Twitterbot/1.0' "$BASE/profile/$USER_PID")"
echo "$OG" | grep -q 'og:title' || fail "numeric OG path did not render a card"
pass "OG card renders for /profile/$USER_PID (crawler UA)"
curl -sf -H 'User-Agent: Twitterbot/1.0' "$BASE/profile/$USER_UUID" | grep -q 'og:title' \
  || fail "the UUID OG path regressed"
pass "OG card still renders for the UUID path"

# ── 6. Malformed parameters are 404/400, never 500 ────────────────────────
check_status() { # <expected> <label> <curl args...>
  local expected="$1" label="$2"; shift 2
  local got; got="$(status_of "$@")"
  [ "$got" = "$expected" ] || fail "$label: expected $expected, got $got"
  pass "$label → $got"
}
check_status 404 "/profiles/<missing number>" "$BASE/api/v1/profiles/999999"
check_status 404 "/profiles/<garbage>" "$BASE/api/v1/profiles/not-a-uuid"
check_status 404 "/profiles?public_id=eq.<garbage>" "$BASE/api/v1/profiles?public_id=eq.abc"
check_status 400 "/threads/<garbage>" "$BASE/api/v1/threads/not-a-uuid"
check_status 400 "/threads?public_id=eq.<garbage>" "$BASE/api/v1/threads?public_id=eq.abc"

# ── 7. Writes take UUIDs only; public_id is not client-writable ───────────
# A strong password on purpose: the register path rejects known-breached ones.
WRITER_PASSWORD="A9cc-PublicId-accept-2026"
REGISTER_BODY="$(curl -s -X POST "$BASE/api/v1/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"accept@test.local2\",\"username\":\"acceptwriter\",\"password\":\"$WRITER_PASSWORD\"}")"
echo "$REGISTER_BODY" | grep -q '"success":true' \
  || fail "register failed: $REGISTER_BODY"
TOKEN="$(curl -sf -X POST "$BASE/api/v1/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"accept@test.local2\",\"password\":\"$WRITER_PASSWORD\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["data"]["token"])')"
WRITER_UUID="$(psql_scratch "SELECT id FROM users WHERE username = 'acceptwriter'")"
WRITER_PID="$(psql_scratch "SELECT public_id FROM users WHERE username = 'acceptwriter'")"
[ -n "$WRITER_PID" ] || fail "the writer has no public_id"
pass "registered a writer (uuid=$WRITER_UUID number=$WRITER_PID)"

# public_id in the body must be ignored (mass-assignment guard).
curl -sf -X PUT "$BASE/api/v1/profiles/$WRITER_UUID" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"bio":"acceptance bio","public_id":99999}' >/dev/null \
  || fail "the owner could not update their own profile"
AFTER="$(psql_scratch "SELECT public_id FROM users WHERE id = '$WRITER_UUID'")"
[ "$AFTER" = "$WRITER_PID" ] || fail "public_id was client-writable: $WRITER_PID -> $AFTER"
pass "public_id in the request body is ignored (still $AFTER)"

BIO="$(psql_scratch "SELECT bio FROM users WHERE id = '$WRITER_UUID'")"
[ "$BIO" = "acceptance bio" ] || fail "the legitimate field was not updated (bio=$BIO)"
pass "the legitimate field still updates"

# A numeric path parameter must NOT authorize a write: the owner check compares
# UUIDs, so /profiles/<number> is a 403 for the owner themself.
check_status 403 "PUT /profiles/<number> (writes are UUID-only)" -X PUT \
  "$BASE/api/v1/profiles/$WRITER_PID" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"bio":"nope"}'

# ── 8. Number market: removed ─────────────────────────────────────────────
# The assign/transfer mechanic (AssignPublicID handler + public_id_transfers
# ledger, migration 143) is gone: numbers are allocated once from 1 and never
# move. The endpoint must not exist.
check_status 404 "POST /admin/public-id/assign is gone" -X POST \
  "$BASE/api/v1/admin/public-id/assign" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d "{\"user_id\":\"$USER_UUID\",\"public_id\":5}"

# ── 9. Auth-only surfaces ─────────────────────────────────────────────────
# Notifications, friends (list + incoming requests), favorites, history and the
# recent-likers RPC are behind auth, so the guest checks above never touched them.
# A second registered account acts on the fixtures and every payload is asserted
# to carry the numbers the cards link with.
FRIEND_EMAIL="accept@test.local3"
FRIEND_BODY="$(curl -s -X POST "$BASE/api/v1/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$FRIEND_EMAIL\",\"username\":\"acceptfriend\",\"password\":\"$WRITER_PASSWORD\"}")"
echo "$FRIEND_BODY" | grep -q '"success":true' || fail "friend register failed: $FRIEND_BODY"
FRIEND_TOKEN="$(curl -sf -X POST "$BASE/api/v1/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$FRIEND_EMAIL\",\"password\":\"$WRITER_PASSWORD\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["data"]["token"])')"
FRIEND_PID="$(psql_scratch "SELECT public_id FROM users WHERE username = 'acceptfriend'")"
[ -n "$FRIEND_PID" ] || fail "the second account has no public_id"
pass "registered a second account (number=$FRIEND_PID)"

# The friend asks the writer: the writer gets an incoming request AND a
# friend_request notification.
curl -sf -X POST "$BASE/api/v1/friends/request" -H "Authorization: Bearer $FRIEND_TOKEN" \
  -H 'Content-Type: application/json' -d "{\"receiver_id\":\"$WRITER_UUID\"}" >/dev/null \
  || fail "the second account could not send a friend request"

REQ_JSON="$(curl -sf "$BASE/api/v1/friends/requests" -H "Authorization: Bearer $TOKEN")"
echo "$REQ_JSON" | python3 -c '
import sys, json
want = int(sys.argv[1])
rows = json.load(sys.stdin).get("data") or []
assert rows, "no incoming friend requests"
got = rows[0].get("sender_public_id")
assert got == want, f"sender_public_id={got}, want {want}"
' "$FRIEND_PID" || fail "GET /friends/requests does not carry sender_public_id"
pass "GET /friends/requests carries sender_public_id"

NOTIF_JSON="$(curl -sf "$BASE/api/v1/notifications" -H "Authorization: Bearer $TOKEN")"
echo "$NOTIF_JSON" | python3 -c '
import sys, json
want = int(sys.argv[1])
rows = json.load(sys.stdin).get("data") or []
req = [r for r in rows if r.get("type") == "friend_request"]
assert req, f"no friend_request notification among {len(rows)} rows"
got = req[0].get("related_user_public_id")
assert got == want, f"related_user_public_id={got}, want {want}"
' "$FRIEND_PID" || fail "GET /notifications does not carry related_user_public_id"
pass "GET /notifications carries related_user_public_id"

REQ_ID="$(echo "$REQ_JSON" | python3 -c 'import sys,json; print((json.load(sys.stdin).get("data") or [{}])[0].get("id",""))')"
curl -sf -X PUT "$BASE/api/v1/friends/request/$REQ_ID/accept" -H "Authorization: Bearer $TOKEN" >/dev/null \
  || fail "accepting the friend request failed"
curl -sf "$BASE/api/v1/friends" -H "Authorization: Bearer $TOKEN" | python3 -c '
import sys, json
want = int(sys.argv[1])
rows = json.load(sys.stdin).get("data") or []
assert rows, "the friends list is empty"
got = rows[0].get("public_id")
assert got == want, f"public_id={got}, want {want}"
' "$FRIEND_PID" || fail "GET /friends does not carry public_id"
pass "GET /friends carries public_id"

# Favorites and history embed the item AND its author.
for surface in favorites history; do
  curl -sf -X POST "$BASE/api/v1/$surface" -H "Authorization: Bearer $TOKEN" \
    -H 'Content-Type: application/json' -d "{\"item_type\":\"thread\",\"item_id\":\"$THREAD_UUID\"}" >/dev/null \
    || fail "POST /$surface failed"
  curl -sf "$BASE/api/v1/$surface" -H "Authorization: Bearer $TOKEN" | python3 -c '
import sys, json
want_item, want_author = int(sys.argv[1]), int(sys.argv[2])
rows = json.load(sys.stdin).get("data") or []
assert rows, "empty list"
row = rows[0]
assert row.get("public_id") == want_item, f"public_id={row.get("public_id")}, want {want_item}"
author = row.get("author") or {}
assert author.get("public_id") == want_author, f"author.public_id={author.get("public_id")}, want {want_author}"
' "$THREAD_PID" "$USER_PID" || fail "/$surface does not carry the numbers"
  pass "GET /$surface carries public_id + author.public_id"
done

# Recent likers (the public /api/rpc surface the like tooltip uses).
curl -sf -X PUT "$BASE/api/v1/threads/$THREAD_UUID/vote" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"value":1}' >/dev/null \
  || fail "upvoting the seeded thread failed"
curl -sf "$BASE/api/rpc/get_recent_thread_likers?thread_uuid=$THREAD_UUID&limit_count=5" | python3 -c '
import sys, json
want = int(sys.argv[1])
rows = json.load(sys.stdin).get("data") or []
assert rows, "no likers returned"
assert any(r.get("public_id") == want for r in rows), f"no liker with public_id={want}: {rows}"
' "$WRITER_PID" || fail "get_recent_thread_likers does not carry public_id"
pass "get_recent_thread_likers carries public_id"

# ── 10. The sequence continues after the backfill ─────────────────────────
# psql prints the command tag after RETURNING, so keep the first line only.
NEXT_PID="$(psql_scratch "
  INSERT INTO users (id, username, email, password_hash, wallet_address)
  VALUES (gen_random_uuid(), 'accept_next', 'accept-next@test.local', 'x', '0xacceptnext')
  RETURNING public_id" | head -1)"
# The next organic row must continue after the highest allocated number.
EXPECTED=$((USER_PID + 1))
[ "$NEXT_PID" -ge "$EXPECTED" ] \
  || fail "the sequence did not continue (got $NEXT_PID, expected at least $EXPECTED)"
pass "new rows continue from the sequence (next number: $NEXT_PID)"

echo ""
echo -e "${GREEN}=== public-id acceptance passed ===${NC}"
