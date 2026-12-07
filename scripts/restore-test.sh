#!/usr/bin/env bash
set -euo pipefail

# Isolated PostgreSQL backup restore verification script.
# Usage:
#   ./scripts/restore-test.sh                      # Downloads latest backup from R2 and verifies restore
#   ./scripts/restore-test.sh /path/to/dump.sql.gz # Verifies a specific local .sql.gz dump
#
# Never touches the live production Postgres container or volume.

CALLER_PWD="$(pwd)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENV_FILE="${ENV_FILE:-.env.production}"
if [[ "$ENV_FILE" != /* ]] && [ -f "${CALLER_PWD}/${ENV_FILE}" ] && [ ! -f "${REPO_ROOT}/${ENV_FILE}" ]; then
  ENV_FILE="${CALLER_PWD}/${ENV_FILE}"
fi

LOCAL_ARCHIVE="${1:-}"
if [ -n "$LOCAL_ARCHIVE" ] && [[ "$LOCAL_ARCHIVE" != /* ]]; then
  LOCAL_ARCHIVE="${CALLER_PWD}/${LOCAL_ARCHIVE}"
fi

cd "$REPO_ROOT"

if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

for cmd in docker gzip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required command not found: $cmd" >&2
    exit 1
  fi
done

TEMP_ARCHIVE=""
TEST_CONTAINER="agency_pg_restore_test_$$"
RESTORE_POSTGRES_IMAGE="${RESTORE_POSTGRES_IMAGE:-postgres:16}"

cleanup() {
  docker rm -f "$TEST_CONTAINER" >/dev/null 2>&1 || true
  if [ -n "$TEMP_ARCHIVE" ]; then
    rm -f "$TEMP_ARCHIVE"
  fi
}
trap cleanup EXIT

if [ -n "$LOCAL_ARCHIVE" ]; then
  if [ ! -f "$LOCAL_ARCHIVE" ]; then
    echo "ERROR: Backup file not found: $LOCAL_ARCHIVE" >&2
    exit 1
  fi
  RESTORE_FILE="$LOCAL_ARCHIVE"
else
  if ! command -v aws >/dev/null 2>&1; then
    echo "ERROR: aws CLI is required when downloading backup from object storage" >&2
    exit 1
  fi

  S3_ENDPOINT_TARGET="${BACKUP_S3_ENDPOINT:-${R2_ENDPOINT_URL:-}}"
  S3_BUCKET_TARGET="${BACKUP_S3_BUCKET:-${R2_BACKUP_BUCKET:-}}"
  : "${S3_ENDPOINT_TARGET:?BACKUP_S3_ENDPOINT (or R2_ENDPOINT_URL) must be set}"
  : "${S3_BUCKET_TARGET:?BACKUP_S3_BUCKET (or R2_BACKUP_BUCKET) must be set}"

  if [ -n "${BACKUP_S3_ACCESS_KEY_ID:-}" ]; then
    export AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID"
  fi
  if [ -n "${BACKUP_S3_SECRET_ACCESS_KEY:-}" ]; then
    export AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY"
  fi
  export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"

  LATEST_KEY="$(aws s3 ls "s3://${S3_BUCKET_TARGET}/postgres/" \
    --endpoint-url "$S3_ENDPOINT_TARGET" | awk '$4 ~ /\.sql\.gz$/ {print $4}' | LC_ALL=C sort | tail -n 1)"

  if [ -z "$LATEST_KEY" ]; then
    echo "ERROR: No .sql.gz backups found in s3://${S3_BUCKET_TARGET}/postgres/" >&2
    exit 1
  fi

  TEMP_ARCHIVE="$(mktemp "/tmp/restore_verify_XXXXXX.sql.gz")"
  aws s3 cp "s3://${S3_BUCKET_TARGET}/postgres/${LATEST_KEY}" "$TEMP_ARCHIVE" \
    --endpoint-url "$S3_ENDPOINT_TARGET"
  RESTORE_FILE="$TEMP_ARCHIVE"
  echo "Downloaded latest backup: postgres/${LATEST_KEY}"
fi

gzip -t "$RESTORE_FILE"
if [ "$(gzip -dc "$RESTORE_FILE" | head -c 1 | wc -c)" -eq 0 ]; then
  echo "ERROR: Decompressed backup archive is empty: $RESTORE_FILE" >&2
  exit 1
fi

docker run -d \
  --name "$TEST_CONTAINER" \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=restore_verify_only \
  -e POSTGRES_DB=restore_verify \
  "$RESTORE_POSTGRES_IMAGE" >/dev/null

for _ in $(seq 1 30); do
  if docker exec "$TEST_CONTAINER" pg_isready -U postgres -d restore_verify >/dev/null 2>&1 && \
     docker exec "$TEST_CONTAINER" psql -U postgres -d restore_verify -c "SELECT 1" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! docker exec "$TEST_CONTAINER" psql -U postgres -d restore_verify -c "SELECT 1" >/dev/null 2>&1; then
  echo "ERROR: Ephemeral Postgres container failed to become ready" >&2
  exit 1
fi

gunzip -c "$RESTORE_FILE" | docker exec -i "$TEST_CONTAINER" \
  psql -v ON_ERROR_STOP=1 -U postgres -d restore_verify >/dev/null

docker exec "$TEST_CONTAINER" psql -U postgres -d restore_verify -c \
  "SELECT count(*) AS public_table_count, pg_database_size('restore_verify') AS restored_bytes FROM information_schema.tables WHERE table_schema = 'public';"

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Restore verification PASSED for: $RESTORE_FILE"
