#!/usr/bin/env bash
# Create/refresh the least-privilege Messenger application role (NOSUPERUSER,
# NOBYPASSRLS) so PostgreSQL RLS actually applies to the backend connection.
#
# Run as the database owner (the POSTGRES_USER superuser) once per deployment:
#   APP_DB_PASSWORD='...' scripts/setup-db-role.sh
#
# With docker compose on the same host it execs into the postgres container;
# with DATABASE_ADMIN_URL=postgres://... it uses the local psql client.
# Then point the backend at the new role:
#   DATABASE_URL=postgres://gomo6_app:...@postgres:5432/gomo6?sslmode=disable
#   MIGRATION_DATABASE_URL=postgres://gomo6:...@postgres:5432/gomo6?sslmode=disable
#   REQUIRE_NON_SUPERUSER_DB=true
set -euo pipefail

ROLE="${APP_DB_ROLE:-gomo6_app}"
PASSWORD="${APP_DB_PASSWORD:?APP_DB_PASSWORD is required}"
DB_NAME="${POSTGRES_DB:-gomo6}"
ADMIN_ROLE="${POSTGRES_USER:-gomo6}"

if ! [[ "$ROLE" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
  echo "invalid APP_DB_ROLE: $ROLE" >&2
  exit 1
fi
ESCAPED_PASSWORD=${PASSWORD//\'/\'\'}

SQL=$(cat <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
    CREATE ROLE ${ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE ${ROLE} WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${ESCAPED_PASSWORD}';
GRANT CONNECT ON DATABASE ${DB_NAME} TO ${ROLE};
GRANT USAGE ON SCHEMA public TO ${ROLE};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE};
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${ROLE};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLE};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${ROLE};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ${ROLE};
SQL
)

if [[ -n "${DATABASE_ADMIN_URL:-}" ]]; then
  psql "${DATABASE_ADMIN_URL}" -v ON_ERROR_STOP=1 -c "${SQL}"
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "set DATABASE_ADMIN_URL or run where docker compose is available" >&2
    exit 1
  fi
  printf '%s\n' "${SQL}" | docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${ADMIN_ROLE}" -d "${DB_NAME}"
fi
echo "role ${ROLE} is ready (NOSUPERUSER NOBYPASSRLS)" >&2
