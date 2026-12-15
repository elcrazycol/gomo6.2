#!/usr/bin/env bash
# =============================================================================
# Gomo6 — Generate all required keys for .env
# =============================================================================
# Usage:
#   ./scripts/generate-keys.sh              # generate and write to .env
#   ./scripts/generate-keys.sh --dry-run    # print without writing
#   ./scripts/generate-keys.sh --quiet      # write without printing secret summary
#   ./scripts/generate-keys.sh --force      # regenerate every key (dangerous)
#   ./scripts/generate-keys.sh --rotate-garage # rotate only Garage credentials
#
# Existing non-empty keys in .env are preserved. Missing or empty required
# values are generated, including POSTGRES_PASSWORD required by Compose.
# =============================================================================

set -euo pipefail

# ── Colors ──────────────────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

# ── Args ────────────────────────────────────────────────────────────────────
DRY_RUN=false
FORCE=false
ROTATE_GARAGE=false
QUIET=false
ENV_FILE=".env"

for arg in "$@"; do
    case "$arg" in
        --dry-run)  DRY_RUN=true ;;
        --force)    FORCE=true ;;
        --rotate-garage) ROTATE_GARAGE=true ;;
        --quiet)    QUIET=true ;;
        --help|-h)
            echo "Usage: $0 [--dry-run] [--quiet] [--force] [.env-file]"
            echo ""
            echo "Options:"
            echo "  --dry-run   Print the resulting file without writing"
            echo "  --quiet     Write without printing secret values or progress"
            echo "  --force          Regenerate ALL keys (invalidates existing sessions)"
            echo "  --rotate-garage  Regenerate only Garage RPC/admin credentials"
            echo "  .env-file        Target file (default: .env)"
            exit 0
            ;;
        --*)        echo "Unknown option: $arg" >&2; exit 1 ;;
        *)          ENV_FILE="$arg" ;;
    esac
done

# ── Helpers ─────────────────────────────────────────────────────────────────
gen_hex() {
    local bytes=$1
    openssl rand -hex "$bytes" 2>/dev/null
}

say() {
    [ "$QUIET" = true ] || printf '%b\n' "$*"
}

# ── Generate candidates ─────────────────────────────────────────────────────
JWT_SECRET=$(gen_hex 32)
FEDERATION_KEY=$(gen_hex 16)
IP_HASH_SECRET=$(gen_hex 32)
MESSENGER_ENCRYPTION_KEY=$(gen_hex 32)
REDIS_PASSWORD=$(gen_hex 16)
GARAGE_RPC_SECRET=$(gen_hex 32)
GARAGE_ADMIN_TOKEN=$(gen_hex 32)
MEILI_MASTER_KEY=$(gen_hex 32)

# ── PostgreSQL password ─────────────────────────────────────────────────────
# The password is special: it must match the one the persistent Postgres volume
# was initialised with. A freshly generated value would not change the role
# password inside the volume and would leave the backend unable to connect. So:
#
#   1. a non-empty POSTGRES_PASSWORD in the target env file wins (it is the
#      authoritative copy, preserved by set_or_add() below);
#   2. otherwise recover it from the container that owns our postgres volume;
#   3. otherwise generate a new one — but never when a persistent volume exists,
#      because that volume already has a different password (fail closed).
#
# The value is never printed.
env_dir=$(cd "$(dirname -- "$ENV_FILE")" && pwd)

# The password already stored in the env file (unless --force rotates keys).
EXISTING_POSTGRES_PASSWORD=""
if [ -f "$ENV_FILE" ] && [ "$FORCE" = false ]; then
    EXISTING_POSTGRES_PASSWORD=$(awk -F= '$1 == "POSTGRES_PASSWORD" {sub(/^[^=]*=/, ""); print; exit}' "$ENV_FILE")
fi

# Compose's project name: COMPOSE_PROJECT_NAME, else the directory name
# lower-cased with invalid characters dropped — the same rule Compose uses.
compose_project_name() {
    local name="${COMPOSE_PROJECT_NAME:-}"
    if [ -z "$name" ] && [ -f "$ENV_FILE" ]; then
        name=$(awk -F= '$1 == "COMPOSE_PROJECT_NAME" {sub(/^[^=]*=/, ""); print; exit}' "$ENV_FILE")
    fi
    if [ -z "$name" ]; then
        name=$(basename -- "$env_dir" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g')
    fi
    printf '%s' "$name"
}

# Our persistent Postgres volume, or nothing. A volume is ours when it carries
# this project's Compose label; when no project matches, only a single
# postgres_data volume overall is accepted, so a foreign project's database can
# never block a fresh install.
our_postgres_volume() {
    local project="$1" volume volumes
    if [ -n "$project" ]; then
        volume=$(docker volume ls -q \
            --filter label=com.docker.compose.volume=postgres_data \
            --filter label=com.docker.compose.project="$project" 2>/dev/null | head -n 1 || true)
        if [ -n "$volume" ]; then
            printf '%s' "$volume"
            return 0
        fi
    fi
    volumes=$(docker volume ls -q --filter label=com.docker.compose.volume=postgres_data 2>/dev/null || true)
    if [ "$(printf '%s\n' "$volumes" | sed '/^$/d' | wc -l | tr -d ' ')" = "1" ]; then
        printf '%s' "$volumes"
    fi
}

container_postgres_password() {
    docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null \
        | awk -F= '$1 == "POSTGRES_PASSWORD" {sub(/^[^=]*=/, ""); print; exit}' || true
}

docker_available() {
    command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1
}

POSTGRES_PASSWORD="$EXISTING_POSTGRES_PASSWORD"
project=""
postgres_volume=""
if docker_available; then
    project="$(compose_project_name)"
    postgres_volume="$(our_postgres_volume "$project")"
fi

if [ -z "$POSTGRES_PASSWORD" ] && [ -n "$postgres_volume" ]; then
    postgres_container=""
    # 1. Our Compose project. The project label survives a moved checkout or a
    #    worktree, unlike working_dir, so a running stack is found from any
    #    path (the worktree `make dev` trap).
    if [ -n "$project" ]; then
        postgres_container=$(docker ps -aq \
            --filter label=com.docker.compose.service=postgres \
            --filter label=com.docker.compose.project="$project" 2>/dev/null | head -n 1 || true)
    fi
    # 2. Same checkout path (hand-made containers, older Compose versions).
    if [ -z "$postgres_container" ]; then
        postgres_container=$(docker ps -aq \
            --filter label=com.docker.compose.service=postgres \
            --filter label=com.docker.compose.project.working_dir="$env_dir" 2>/dev/null | head -n 1 || true)
    fi
    # 3. Whatever container mounts our volume, even after a rename or a
    #    `docker compose down` that only removed the container.
    if [ -z "$postgres_container" ]; then
        postgres_container=$(docker ps -aq --filter volume="$postgres_volume" 2>/dev/null | head -n 1 || true)
    fi
    if [ -n "$postgres_container" ]; then
        POSTGRES_PASSWORD="$(container_postgres_password "$postgres_container")"
    fi
fi

if [ -z "$POSTGRES_PASSWORD" ] && [ -n "$postgres_volume" ]; then
    echo "ERROR: PostgreSQL volume ($postgres_volume) exists but its password is not available in $ENV_FILE and no container is running to recover it." >&2
    echo "Restore the known POSTGRES_PASSWORD in $ENV_FILE (or start the stack's postgres container) and retry." >&2
    exit 1
fi
if [ -z "$POSTGRES_PASSWORD" ]; then
    POSTGRES_PASSWORD=$(gen_hex 32)
fi
unset EXISTING_POSTGRES_PASSWORD

if [ "$QUIET" = false ]; then
    say "${CYAN}🔑 Generating secure keys...${NC}"
    say "  ${GREEN}✓${NC} JWT_SECRET              (64 hex chars)"
    say "  ${GREEN}✓${NC} FEDERATION_KEY          (32 hex chars)"
    say "  ${GREEN}✓${NC} IP_HASH_SECRET           (64 hex chars)"
    say "  ${GREEN}✓${NC} MESSENGER_ENCRYPTION_KEY (64 hex chars)"
    say "  ${GREEN}✓${NC} REDIS_PASSWORD           (32 hex chars)"
    say "  ${GREEN}✓${NC} POSTGRES_PASSWORD        (64 hex chars)"
    say "  ${GREEN}✓${NC} MEILI_MASTER_KEY         (64 hex chars)"
    say ""
fi

# ── Build .env content ──────────────────────────────────────────────────────
if [ -f "$ENV_FILE" ] && [ "$FORCE" = false ]; then
    say "${CYAN}📝 Merging with existing $ENV_FILE...${NC}"
    CONTENT=$(cat "$ENV_FILE")
else
    CONTENT="# =============================================================================
# Gomo6 — Environment Configuration
# Generated by scripts/generate-keys.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ)
# =============================================================================
# DO NOT commit this file to git. It contains production secrets.
# =============================================================================

# ── Domain ──────────────────────────────────────────────────────────────────
DOMAIN=localhost

# ── Security ────────────────────────────────────────────────────────────────
# JWT signing secret (HS256, 32 bytes)
JWT_SECRET=${JWT_SECRET}

# Federation key for ActivityPub interop (16 bytes)
FEDERATION_KEY=${FEDERATION_KEY}

# HMAC key for rate-limit buckets — client IPs are never stored raw.
IP_HASH_SECRET=${IP_HASH_SECRET}

# ── Environment ─────────────────────────────────────────────────────────────
ENVIRONMENT=production

# ── Messenger Encryption ────────────────────────────────────────────────────
# AES-256-GCM key for message encryption at rest (32 bytes)
MESSENGER_ENCRYPTION_KEY=${MESSENGER_ENCRYPTION_KEY}

# ── Redis ───────────────────────────────────────────────────────────────────
REDIS_PASSWORD=${REDIS_PASSWORD}

# ── PostgreSQL ──────────────────────────────────────────────────────────────
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}

# ── Garage internal credentials ────────────────────────────────────────────
GARAGE_RPC_SECRET=${GARAGE_RPC_SECRET}
GARAGE_ADMIN_TOKEN=${GARAGE_ADMIN_TOKEN}

# ── Meilisearch ─────────────────────────────────────────────────────────────
# Master key for the search engine API. Empty/unset MEILISEARCH_URL disables
# search and the backend falls back to PostgreSQL full-text search.
MEILI_MASTER_KEY=${MEILI_MASTER_KEY}
"
fi

# Set a key when it is missing or present with an empty value. Values generated
# here are hex-only, so replacing a simple KEY=value line is unambiguous.
set_or_add() {
    local key=$1
    local value=$2
    local garage_key=${3:-false}
    local existing
    existing=$(printf '%s\n' "$CONTENT" | awk -F= -v key="$key" '$0 ~ "^" key "=" {sub(/^[^=]*=/, ""); print; exit}')

    if [ "$FORCE" = true ] || [ -z "$existing" ] || { [ "$ROTATE_GARAGE" = true ] && [ "$garage_key" = true ]; }; then
        if printf '%s\n' "$CONTENT" | grep -q "^${key}="; then
            CONTENT=$(printf '%s\n' "$CONTENT" | awk -v key="$key" -v value="$value" '
                $0 ~ ("^" key "=") { if (!replaced) { print key "=" value; replaced=1 }; next }
                { print }
                END { if (!replaced) print key "=" value }
            ')
            say "  ${GREEN}↻${NC} Set ${key}"
        else
            CONTENT="${CONTENT}
${key}=${value}"
            say "  ${GREEN}+${NC} Added ${key}"
        fi
    else
        say "  ${YELLOW}=${NC} Kept existing ${key}"
    fi
}

set_or_add "JWT_SECRET" "$JWT_SECRET"
set_or_add "FEDERATION_KEY" "$FEDERATION_KEY"
set_or_add "IP_HASH_SECRET" "$IP_HASH_SECRET"
set_or_add "MESSENGER_ENCRYPTION_KEY" "$MESSENGER_ENCRYPTION_KEY"
set_or_add "REDIS_PASSWORD" "$REDIS_PASSWORD"
set_or_add "POSTGRES_PASSWORD" "$POSTGRES_PASSWORD"
set_or_add "GARAGE_RPC_SECRET" "$GARAGE_RPC_SECRET" true
set_or_add "GARAGE_ADMIN_TOKEN" "$GARAGE_ADMIN_TOKEN" true
set_or_add "MEILI_MASTER_KEY" "$MEILI_MASTER_KEY"
set_or_add "DOMAIN" "localhost"
set_or_add "ENVIRONMENT" "production"

# ── Output ──────────────────────────────────────────────────────────────────
if [ "$DRY_RUN" = true ]; then
    if [ "$QUIET" = false ]; then
        say "${CYAN}DRY RUN — would write to $ENV_FILE:${NC}"
        printf '%s\n' "$CONTENT"
    fi
else
    # Write beside the destination and then replace it, so an interrupted run
    # cannot leave a partially-written .env. The file remains mode 600.
    env_dir=$(dirname -- "$ENV_FILE")
    env_base=$(basename -- "$ENV_FILE")
    tmp_file=$(mktemp "${env_dir}/.${env_base}.tmp.XXXXXX")
    trap 'rm -f "$tmp_file"' EXIT
    umask 077
    printf '%s\n' "$CONTENT" > "$tmp_file"
    chmod 600 "$tmp_file"
    mv -f "$tmp_file" "$ENV_FILE"
    trap - EXIT
    say "${GREEN}✅ Keys written to $ENV_FILE (mode 600)${NC}"
fi

if [ "$QUIET" = false ]; then
    say ""
    say "${CYAN}📋 Required variables are present. Existing non-empty values were preserved.${NC}"
    say "${YELLOW}⚠  Do not use --force in production unless you intend to rotate JWT or messenger keys.${NC}"
fi
