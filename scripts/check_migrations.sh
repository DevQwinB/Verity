#!/usr/bin/env bash
# Proves the migrations against an EMPTY database: all of them up, every one
# down until no schema is left, then all of them up again to the same schema.
#
#   DATABASE_URL  the empty database to use (required)
#   PG_DUMP       the pg_dump command; it must not be older than the server.
#                 Default: pg_dump. Without one, and with PG_DUMP unset, the
#                 schema checks are skipped with a warning.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL must be set" >&2
  exit 1
fi

read -r -a PG_DUMP_CMD <<<"${PG_DUMP:-pg_dump}"
CHECK_SCHEMA=1
if ! command -v "${PG_DUMP_CMD[0]}" >/dev/null 2>&1; then
  if [ -n "${PG_DUMP:-}" ]; then
    echo "FATAL: PG_DUMP is set but '${PG_DUMP_CMD[0]}' was not found" >&2
    exit 1
  fi
  echo "WARN: no pg_dump found; the schema will not be compared" >&2
  CHECK_SCHEMA=0
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

# pg_dump 17.6 and later wraps a dump in \restrict lines with a random token,
# so they have to go before two dumps can be compared.
dump_schema() {
  "${PG_DUMP_CMD[@]}" --schema-only --no-owner --no-privileges "$DATABASE_URL" \
    | sed -E '/^\\(un)?restrict /d' >"$1"
}

echo "==> Running migrations up (initial)"
pnpm db:migrate

if [ "$CHECK_SCHEMA" = 1 ]; then
  dump_schema "$WORK_DIR/initial.sql"
fi

MIGRATION_COUNT=$(find db/migrations -maxdepth 1 -name '*.ts' | wc -l)
echo "==> Reversing $MIGRATION_COUNT migrations down"
for i in $(seq "$MIGRATION_COUNT"); do
  echo "--> Running migrate:down step $i of $MIGRATION_COUNT"
  # A migration with no down() is not an error to Kysely: it is left applied
  # and the command exits 0, so each step has to say it reversed something.
  out="$(pnpm --filter @verity/db migrate:down 2>&1)" || { echo "$out"; exit 1; }
  echo "$out"
  if ! grep -q '^\[migrate\] Down .*: OK$' <<<"$out"; then
    echo "FATAL: down step $i of $MIGRATION_COUNT reversed nothing" >&2
    exit 1
  fi
done

if [ "$CHECK_SCHEMA" = 1 ]; then
  echo "==> Checking that only Kysely's own tables are left"
  dump_schema "$WORK_DIR/down.sql"
  # pgcrypto, which 0001 creates, is the one thing allowed to stay: an extension
  # is database-wide and may be in use by something other than these tables.
  leftover="$(grep -E '^CREATE ' "$WORK_DIR/down.sql" \
    | grep -vE '^CREATE TABLE public\.kysely_migration(_lock)? |^CREATE EXTENSION IF NOT EXISTS pgcrypto ' || true)"
  if [ -n "$leftover" ]; then
    echo "FATAL: the down migrations left these behind:" >&2
    echo "$leftover" >&2
    exit 1
  fi
fi

echo "==> Running migrations up (re-apply)"
pnpm db:migrate

if [ "$CHECK_SCHEMA" = 1 ]; then
  echo "==> Comparing the re-applied schema with the first one"
  dump_schema "$WORK_DIR/reapplied.sql"
  diff -u "$WORK_DIR/initial.sql" "$WORK_DIR/reapplied.sql"
fi

echo "==> All migrations applied, rolled back, and re-applied successfully."
