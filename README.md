# QTS Paper Trading

Real-time crypto spot and USDT-margined perpetual futures paper-trading platform with a double-entry PostgreSQL ledger, an in-memory matching engine, a Next.js trading terminal, and an HMAC-SHA256 signed API for automated trading bots.

## Features

- **Spot & perpetual futures** — Trade `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, and `BNBUSDT` against live Binance bid/ask and mark-price feeds with isolated margin (1–20x leverage), funding payments, liquidation checks, and `reduceOnly` orders.
- **Double-entry accounting** — Every deposit, transfer, order lock, fill, fee, funding payment, and liquidation is posted as a balanced zero-sum transaction across user and system accounts (`NUMERIC(28,10)` decimals, append-only trigger, non-negative balance check constraints).
- **Web trading terminal** — Responsive dark terminal built with Next.js App Router, Tailwind CSS v4, TradingView Lightweight Charts, `IBM Plex Sans` / `IBM Plex Mono`, and `lucide-react`:
  - Live candlestick chart (`1m`–`1d`) with crosshair OHLC readout and retry states
  - Ticker bar with live bid, ask, spread (USDT / bps), mark price, and funding countdown
  - Order ticket with `Limit`/`Market`, quick leverage presets, `Bid`/`Mid`/`Ask` fill, `%` size allocation, fee estimates, and `minNotional` checks
  - Real-time Positions, Open orders, and Trade history tabs with keyboard navigation and native `<dialog>` confirmations
  - Wallet summary & Spot/Futures transfer with double-entry ledger history
  - API key management with one-time secret reveal, copy buttons, scoped `READ`/`TRADE` permissions, and IP allowlists
  - Live trader leaderboard ranked by equity and total PnL
- **Signed Bot API & WebSockets** — REST endpoints documented at `/api/docs` plus a shared WebSocket gateway (`/ws`) pushing ticker, mark price, order, and account updates.

## Repository layout

| Path | Description |
| :--- | :--- |
| `apps/api` | NestJS API: auth (JWT + refresh tokens, Argon2id), API keys (AES-256-GCM encrypted secrets), ledger, matching engine, futures, liquidation, funding, reconciliation, WebSocket gateway |
| `apps/worker` | Market-data worker: Binance Spot & Futures WebSocket streams to Redis pub/sub |
| `apps/web` | Next.js 15 web application (`standalone` output in production Docker image) |
| `packages/db` | Prisma schema, SQL migrations, triggers, and client (`PostgreSQL 16`) |
| `packages/shared` | Shared types, channel helpers, default symbols, and HMAC signature payload builder |
| `infra/` | Multi-stage `Dockerfile`, dev/prod Docker Compose files, `Caddyfile`, `.env.prod.example`, and backup/restore scripts |
| `examples/bot.py` | Minimal Python trading bot demonstrating HMAC-SHA256 request signing |
| `load/k6-orders.js` | k6 load-testing script for order throughput and latency |

## Local development

**Requirements:** Node.js 24, pnpm, PostgreSQL 16, and Redis 7.

```bash
cp .env.example .env            # set JWT_ACCESS_SECRET and API_SECRET_MASTER_KEY
pnpm install

# Start PostgreSQL and Redis with Docker:
pnpm infra:up
# ...or run PostgreSQL natively without Docker (bring your own Redis):
pnpm db:local

pnpm build
pnpm --filter @qts/db migrate:deploy:local

pnpm --filter @qts/api start          # http://localhost:4000 (Swagger: /api/docs)
pnpm --filter @qts/worker start       # live Binance market feeds (requires Redis)
pnpm --filter @qts/web dev            # http://localhost:3000
```

> Without Redis, the API can still run by setting `STATE_STORE=memory` and `MARKET_FEED=none`. Live prices will be unavailable, so only resting limit orders can be placed.

Generate secrets for `.env` / `.env.prod`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Bot API signing

Create an API key from `/api-keys` in the web app. The signing secret is shown once at creation. Every signed request must include:

| Header | Value |
| :--- | :--- |
| `X-API-KEY` | Public key |
| `X-TIMESTAMP` | Unix epoch in milliseconds (rejected if clock skew exceeds 5s) |
| `X-SIGNATURE` | Hex HMAC-SHA256 of `timestamp + METHOD + pathWithQuery + rawBody` using the API secret |

Example:

```bash
pip install requests
export QTS_API_URL=http://localhost:4000
export QTS_API_KEY=<public key>
export QTS_API_SECRET=<secret>
python examples/bot.py
```

## Testing

```bash
pnpm test
```

API tests run against a real PostgreSQL instance in an isolated `<database>_test` database created, migrated, and truncated automatically. They verify ledger concurrency, spot and futures matching, liquidation, funding, rate limits, replay protection, the signed bot API, and a randomized soak test followed by a full ledger reconciliation (`RANDOM_OPS=10000` for the extended run).

To load test a running deployment from a separate machine:

```bash
k6 run -e BASE_URL=https://<domain> load/k6-orders.js
```

## Production deployment & CI/CD

### Container stack

`infra/docker-compose.prod.yml` pulls prebuilt GHCR images (nothing is built on the server) and connects to an external PostgreSQL 16 database via `DATABASE_URL`. Profiles support both single-VM and split-VM layouts:

- **Single VM (e.g., ARM64 1 GiB + 2 GiB swap):** `COMPOSE_PROFILES=edge,web` with `WEB_UPSTREAM` unset
- **Two VMs:** VM-A runs `COMPOSE_PROFILES=edge` (`WEB_UPSTREAM=<vm-b-private-ip>:3000`); VM-B runs `COMPOSE_PROFILES=web` (optionally add `monitoring` for Uptime Kuma and Dozzle behind SSH tunnels)

Copy `infra/docker-compose.prod.yml`, `infra/Caddyfile`, `infra/scripts/`, and a populated `infra/.env.prod` (from `infra/.env.prod.example`) into `/opt/qts/infra/` on each host. Keep `API_SECRET_MASTER_KEY` backed up securely—losing it makes existing stored API secrets unreadable.

### GitHub Actions pipeline

`.github/workflows/ci.yml` runs on every push and pull request:

1. **`test`** — Spins up PostgreSQL 16, installs with `--frozen-lockfile`, runs `pnpm build` and `pnpm test`.
2. **`images`** (on `main`) — Builds and pushes `api`, `worker`, and `web` images to `ghcr.io/<owner>/<repo>` tagged with both `latest` and commit SHA (defaults to `linux/arm64`).
3. **`deploy`** (on `main` when `DEPLOY_ENABLED=true`) — Connects over SSH, pulls the new images, runs `prisma migrate deploy`, restarts services with `docker compose up -d --wait --remove-orphans`, optionally updates the second `web` VM (`WEB_HOST_PRIVATE`), and prunes old images.

Repository configuration:

| Kind | Name | Purpose |
| :--- | :--- | :--- |
| Variable | `DEPLOY_ENABLED` | Set to `true` to enable automatic SSH deployment |
| Variable | `BACKEND_PLATFORMS` | Target platform for `api` / `worker` (default: `linux/arm64`) |
| Variable | `WEB_PLATFORMS` | Target platform for `web` (default: `linux/arm64`) |
| Secret | `DEPLOY_HOST` | Public IP/hostname of the primary VM |
| Secret | `DEPLOY_USER` | SSH username |
| Secret | `DEPLOY_SSH_KEY` | Private SSH key authorized on the primary VM |
| Secret | `WEB_HOST_PRIVATE` | Optional private IP of a separate `web` VM |

### Operations & invariants

- **Backups:** `infra/scripts/backup.sh` creates daily `pg_dump` backups for Cloudflare R2/S3-compatible storage; `infra/scripts/restore.sh` restores into an empty database via `TARGET_DATABASE_URL`.
- **Reconciliation & alerts:** Every 5 minutes (`RECONCILE_INTERVAL_MS`), the API verifies every account balance against the sum of its ledger entries and sends Telegram alerts (`TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID`) on any discrepancy.
- **Locking order:** Position, then orders, then accounts in one sorted statement—keeping concurrent fills, cancels, and liquidations deadlock-free.
