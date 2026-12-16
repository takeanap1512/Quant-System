#!/usr/bin/env bash
# Restores a backup made by backup.sh into the database named by TARGET_DATABASE_URL.
# The target must be an EMPTY database: this script refuses to restore over existing tables.
#
#   TARGET_DATABASE_URL=postgresql://... ./restore.sh qts-20261201T021500Z.dump
#
# After restoring, start the API against it and check the logs: ledger reconciliation runs
# on a timer and reports any inconsistency.
set -euo pipefail

name="${1:?usage: restore.sh <backup-file-name>}"
: "${TARGET_DATABASE_URL:?set TARGET_DATABASE_URL to the empty database to restore into}"

cd "$(dirname "$0")/.."
set -a; source .env.prod; set +a

tables=$(docker run --rm postgres:16-alpine psql "$TARGET_DATABASE_URL" -Atc \
  "select count(*) from information_schema.tables where table_schema = 'public'")
if [[ "$tables" != "0" ]]; then
  echo "Target database already has ${tables} tables. Restore only into an empty database." >&2
  exit 1
fi

docker run --rm -v /tmp:/tmp \
  -e AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" -e AWS_DEFAULT_REGION=auto \
  amazon/aws-cli s3 cp "s3://${R2_BUCKET}/daily/${name}" "/tmp/${name}" --endpoint-url "$R2_ENDPOINT"

docker run --rm -v /tmp:/tmp postgres:16-alpine \
  pg_restore --no-owner --exit-on-error --dbname="$TARGET_DATABASE_URL" "/tmp/${name}"

rm -f "/tmp/${name}"
echo "restored ${name}"
