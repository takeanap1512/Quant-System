#!/usr/bin/env bash
# Dumps the database, uploads it to Cloudflare R2, and alerts on Telegram if anything fails.
# Run from cron on the server that has infra/.env.prod:
#   15 2 * * *  /opt/qts/infra/scripts/backup.sh >> /var/log/qts-backup.log 2>&1
set -euo pipefail

cd "$(dirname "$0")/.."
set -a; source .env.prod; set +a

stamp=$(date -u +%Y%m%dT%H%M%SZ)
file="/tmp/qts-${stamp}.dump"

alert() {
  echo "backup failed: $1"
  if [[ -n "${TELEGRAM_BOT_TOKEN:-}" && -n "${TELEGRAM_CHAT_ID:-}" ]]; then
    curl -fsS -m 10 "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
      --data-urlencode "text=[QTS] Database backup FAILED: $1" > /dev/null || true
  fi
}
trap 'alert "line $LINENO"; rm -f "$file"' ERR

# pg_dump does not understand Prisma's extra query parameters.
pg_url="${DATABASE_URL%%&connection_limit=*}"

# Custom format: compressed, and pg_restore can restore selectively.
docker run --rm postgres:16-alpine pg_dump --format=custom --no-owner --dbname="$pg_url" > "$file"

# A dump that is suspiciously small means something went wrong even if pg_dump exited 0.
size=$(stat -c %s "$file")
if (( size < 10000 )); then alert "dump is only ${size} bytes"; rm -f "$file"; exit 1; fi

docker run --rm -v /tmp:/tmp \
  -e AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" -e AWS_DEFAULT_REGION=auto \
  amazon/aws-cli s3 cp "$file" "s3://${R2_BUCKET}/daily/qts-${stamp}.dump" --endpoint-url "$R2_ENDPOINT"

rm -f "$file"
echo "backup ok: qts-${stamp}.dump (${size} bytes)"
