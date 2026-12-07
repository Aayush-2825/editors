#!/usr/bin/env bash
set -euo pipefail

# Nightly PostgreSQL backup script for VPS cron -> Cloudflare R2 (dedicated backup bucket)
# Usage (cron at 02:00 UTC):
#   0 2 * * * /path/to/repo/scripts/backup-postgres.sh >> /var/log/pg-backup.log 2>&1
#
# Requires:
#   - docker compose running postgres service from docker-compose.prod.yml
#   - AWS CLI configured via BACKUP_S3_* (or legacy R2_ENDPOINT_URL / R2_BACKUP_BUCKET)

CALLER_PWD="$(pwd)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENV_FILE="${ENV_FILE:-.env.production}"
if [[ "$ENV_FILE" != /* ]] && [ -f "${CALLER_PWD}/${ENV_FILE}" ] && [ ! -f "${REPO_ROOT}/${ENV_FILE}" ]; then
  ENV_FILE="${CALLER_PWD}/${ENV_FILE}"
fi

cd "$REPO_ROOT"

if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

for cmd in docker gzip aws; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required command not found: $cmd" >&2
    exit 1
  fi
done

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
TIMESTAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
BACKUP_FILE="$(mktemp "/tmp/agency_workspace_${TIMESTAMP}_XXXXXX.sql.gz")"

cleanup() {
  rm -f "$BACKUP_FILE"
}
trap cleanup EXIT

: "${POSTGRES_USER:?POSTGRES_USER must be set}"
: "${POSTGRES_DB:?POSTGRES_DB must be set}"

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

COMPOSE_ARGS=(-f "$COMPOSE_FILE")
if [ -f "$ENV_FILE" ]; then
  COMPOSE_ARGS=(--env-file "$ENV_FILE" -f "$COMPOSE_FILE")
fi

docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
  pg_dump -U "$POSTGRES_USER" --no-owner --no-acl "$POSTGRES_DB" | gzip -c > "$BACKUP_FILE"

if [ ! -s "$BACKUP_FILE" ]; then
  echo "ERROR: Backup archive is empty: $BACKUP_FILE" >&2
  exit 1
fi

gzip -t "$BACKUP_FILE"
if [ "$(gzip -dc "$BACKUP_FILE" | head -c 1 | wc -c)" -eq 0 ]; then
  echo "ERROR: Decompressed SQL dump is empty: $BACKUP_FILE" >&2
  exit 1
fi

OBJECT_KEY="postgres/${TIMESTAMP}.sql.gz"
aws s3 cp "$BACKUP_FILE" "s3://${S3_BUCKET_TARGET}/${OBJECT_KEY}" \
  --endpoint-url "$S3_ENDPOINT_TARGET"

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Backup verified & uploaded: ${OBJECT_KEY}"
