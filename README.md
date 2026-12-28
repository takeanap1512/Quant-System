# QTS — Crypto Paper-Trading & Quant Bot Platform

[![CI](https://github.com/takeanap1512/Quant-System/actions/workflows/ci.yml/badge.svg)](https://github.com/takeanap1512/Quant-System/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-15-000000?logo=next.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Multi--Stage-2496ED?logo=docker&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/GitHub%20Actions-CI%2FCD-2088FF?logo=githubactions&logoColor=white)

A production-oriented crypto spot and USDT-margined perpetual futures paper-trading platform built end-to-end as a pnpm monorepo—covering real-time market ingestion, a double-entry PostgreSQL ledger, an in-memory matching engine, an HMAC-signed bot API, a responsive trading terminal, and automated ARM64 CI/CD deployment.

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    U["Web Trader (Browser)"]
    B["Quant Bot (HMAC API)"]
  end

  subgraph Edge["Production Stack (Docker Compose + Caddy)"]
    C["Caddy 2<br/>Auto-TLS · Security Headers"]
    W["Next.js 15 Web<br/>Standalone · Port 3000"]
    A["NestJS 11 API<br/>Matching Engine · WS · Cron"]
    R["Redis 7<br/>Pub/Sub · Rate Limit · Replay"]
    WK["Market Worker<br/>Reconnect & Backoff"]
  end

  subgraph External
    BN["Binance Spot & Futures WS"]
    PG[("PostgreSQL 16<br/>Double-Entry Ledger")]
    R2[("Cloudflare R2<br/>Daily pg_dump")]
    TG["Telegram Bot<br/>Alerts"]
  end

  U -->|HTTPS / WSS| C
  B -->|HTTPS HMAC-SHA256| C
  C -->|"/* "| W
  C -->|"/api/* · /ws"| A
  BN -->|bookTicker · markPrice| WK
  WK -->|publish ticks| R
  R -->|subscribe ticks| A
  A <-->|SELECT FOR UPDATE| PG
  A -.->|reconcile alert| TG
  PG -.->|cron backup.sh| R2
```

---

## Engineering Highlights

### CI/CD & Container Delivery
- **Automated pipeline (`.github/workflows/ci.yml`)** running on every push and pull request with concurrency cancellation on feature branches.
- **Real-DB integration gate** — Provisions a `postgres:16-alpine` service container in CI, installs with `--frozen-lockfile`, builds the monorepo, and executes unit, concurrency, and E2E suites before any image is built.
- **Multi-stage ARM64 container builds** — One shared `infra/Dockerfile` produces three hardened, non-root runtime images (`api`, `worker`, `web`), pushed via Buildx/QEMU matrix builds to **GitHub Container Registry (GHCR)** with per-target GitHub Actions layer caching.
- **Next.js `standalone` packaging** — Minimal runtime image containing only the traced server bundle and static assets (no build toolchain or dev dependencies).
- **Automated SSH deployment (CD)** — Gated strictly to `main` and `DEPLOY_ENABLED=true`. Pulls immutable commit-SHA tags, executes backward-compatible `prisma migrate deploy` before traffic switches, recreates containers with `--wait --remove-orphans`, supports optional split-VM web deployment over private networking, and prunes stale images.
- **Fail-fast safety** — Explicit `set -eu` execution and dynamic `IMAGE_PREFIX` resolution prevent silent partial deploys and registry-path drift if the repository is renamed.

### Infrastructure, Observability & Disaster Recovery
- **Composable deployment topologies** — One `infra/docker-compose.prod.yml` supports both single-VM ARM64 (`edge,web`) and split-VM (`edge` | `web,monitoring`) layouts via Docker Compose profiles.
- **Memory-bounded services** — Explicit `mem_limit`, Node `--max-old-space-size`, Redis `--maxmemory 48mb` LRU config, log rotation (`json-file`, `10m × 3`), and graceful shutdown (`stop_grace_period: 20s` so in-flight fills commit cleanly).
- **Edge hardening** — Caddy 2 terminates TLS automatically and enforces `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`, and strips the `Server` header.
- **Monitoring & alerting** — Optional Uptime Kuma and Dozzle containers bound exclusively to `127.0.0.1` (accessed over SSH tunnels), paired with Telegram alerts for ledger reconciliation failures and failed backups.
- **Automated off-site backups** — `infra/scripts/backup.sh` runs `pg_dump --format=custom`, validates minimum dump size against silent corruption, uploads daily snapshots to **Cloudflare R2** (S3-compatible), cleans up temp files via `trap`, and alerts via Telegram on error. Restore verified via `infra/scripts/restore.sh`.

### Financial Accounting & Matching Engine
- **Double-entry zero-sum ledger** — Every deposit, transfer, order lock/unlock, trade settlement, fee, margin adjustment, realized PnL, funding payment, and liquidation balances to zero per asset across user and system accounts (`SYSTEM_MINT`, `SYSTEM_MARKET`, `SYSTEM_FEE`, `SYSTEM_FUNDING`, `SYSTEM_INSURANCE`).
- **Database-enforced integrity** — All monetary values use `NUMERIC(28,10)` decimals (never floating-point), `LedgerEntry` is immutable via a PostgreSQL trigger, and check constraints forbid negative balances.
- **Deadlock-free concurrency** — Strict lock ordering (`position → orders → accounts` sorted in one statement) inside database transactions keeps concurrent fills, cancels, and liquidations free of deadlocks.
- **In-memory matching book** — Resting limit orders are loaded from PostgreSQL on startup and matched against live exchange quotes in memory; orders that crossed during a brief restart fill on the first incoming tick.
- **Perpetual futures mechanics** — Isolated margin (1–20x leverage), live mark-price unrealized PnL, 8-hour funding job, liquidation price indexing, and `reduceOnly` protection.
- **Continuous reconciliation** — Background job runs every 5 minutes (`RECONCILE_INTERVAL_MS`) comparing every account balance against its ledger sum and alerting Telegram on any mismatch.

### Security Engineering
- **Password & session security** — `Argon2id` password hashing (`@node-rs/argon2`), short-lived access JWTs held in memory, and rotating refresh tokens.
- **Bot API secret protection** — API secrets are encrypted at rest with `AES-256-GCM` (needed for server-side HMAC verification) and returned exactly once on creation.
- **HMAC-SHA256 request signing** — Enforces `X-API-KEY`, `X-TIMESTAMP` (5s clock-skew window), and `X-SIGNATURE` over `timestamp + METHOD + pathWithQuery + rawBody`, backed by Redis replay protection (`SET NX`), scoped `READ`/`TRADE` permissions, optional IP allowlists, and token-bucket rate limiting.
- **CI privilege isolation** — Pull requests run tests strictly against ephemeral CI credentials; registry publishing and SSH deployment only execute on `main`.

### Trading Terminal UI
- Built with **Next.js 15 App Router**, **Tailwind CSS v4**, **TradingView Lightweight Charts**, **`IBM Plex Sans` / `IBM Plex Mono`** (`tabular-nums`), and **`lucide-react`**.
- Obsidian-graphite palette with warm brass `#d9a441` accents, native `color-scheme: dark`, keyboard-accessible tabs, and native `<dialog>` confirmations (zero browser `alert()`/`confirm()`).
- Live candlestick chart (`1m`–`1d`) with dynamic crosshair OHLC readout, bid/ask **spread (USDT / bps)** telemetry, live funding countdown, quick leverage presets, `%` balance sizing quantized to `stepSize`, fee estimates, and `minNotional` checks.
- Wallet KPI summary, Spot ↔ Futures transfers, double-entry ledger history, one-time API key reveal with copy controls, and a live trader leaderboard.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Backend & Engine** | NestJS 11, TypeScript, Prisma ORM, Express, Swagger (`/api/docs`), `ws` |
| **Market Data** | Node.js 24, Binance Spot & Futures WebSocket streams, exponential backoff reconnect |
| **Frontend** | Next.js 15 (App Router, `standalone`), React 19, Tailwind CSS v4, Lightweight Charts 5, Lucide |
| **Data & State** | PostgreSQL 16 (`NUMERIC(28,10)` + triggers), Redis 7 (`ioredis` pub/sub, rate limit, replay) |
| **Security** | Argon2id, JWT + refresh rotation, AES-256-GCM, HMAC-SHA256 |
| **CI/CD & Infra** | GitHub Actions, Docker Buildx/QEMU (`linux/arm64`), GHCR, Docker Compose, Caddy 2 |
| **Ops & Testing** | Jest, Supertest, k6, Cloudflare R2 (`aws-cli`), Uptime Kuma, Dozzle, Telegram Bot API |

---

## Repository Layout

```text
apps/
  api/        NestJS API, auth, API keys, ledger, matching engine, futures, risk, WS gateway
  worker/     Binance Spot & Futures WebSocket ingestion -> Redis pub/sub
  web/        Next.js 15 trading terminal (Spot, Futures, Wallet, API Keys, Leaderboard)
packages/
  db/         Prisma schema, PostgreSQL migrations, triggers, client
  shared/     Shared types, channel helpers, symbols, HMAC payload builder
infra/        Multi-stage Dockerfile, dev/prod Compose, Caddyfile, R2 backup/restore scripts
examples/     Minimal Python bot (examples/bot.py) demonstrating HMAC-SHA256 signing
load/         k6 constant-arrival-rate load test (load/k6-orders.js)
.github/      GitHub Actions CI/CD workflow (test -> images -> deploy)
```

---

## Local Development

**Prerequisites:** Node.js 24, pnpm, PostgreSQL 16, and Redis 7.

```bash
cp .env.example .env            # set JWT_ACCESS_SECRET and API_SECRET_MASTER_KEY
pnpm install

# Start PostgreSQL & Redis via Docker:
pnpm infra:up
# ...or run PostgreSQL natively without Docker (supply your own Redis):
pnpm db:local

pnpm build
pnpm --filter @qts/db migrate:deploy:local

pnpm --filter @qts/api start    # http://localhost:4000 (Swagger UI: /api/docs)
pnpm --filter @qts/worker start # live Binance feeds (requires Redis)
pnpm --filter @qts/web dev      # http://localhost:3000
```

> Without Redis, set `STATE_STORE=memory` and `MARKET_FEED=none` to run the API with resting limit orders only.

Generate cryptographic secrets:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Testing & Load Testing

```bash
pnpm test
```

The Jest/Supertest suite spins up and migrates an isolated `<database>_test` PostgreSQL database automatically, verifying:
- Ledger invariants under high concurrency (no negative balances, zero-sum legs)
- Spot & perpetual futures matching, fee calculations, liquidation, and funding
- Auth flows, HMAC signature verification, replay protection, and rate limiting
- Randomized soak testing followed by a full reconciliation (`RANDOM_OPS=10000` for the extended run)

Load testing from an external machine (default target: `100 RPS` write-heavy mix, `p99 < 200ms`, `< 1%` error rate):

```bash
k6 run -e BASE_URL=https://<domain> load/k6-orders.js
```

---

## Bot API Quickstart

Create an API key at `/api-keys` (the signing secret is shown once). Every signed request includes:

| Header | Value |
| :--- | :--- |
| `X-API-KEY` | Public key |
| `X-TIMESTAMP` | Epoch milliseconds (max 5s clock skew) |
| `X-SIGNATURE` | Hex HMAC-SHA256 of `timestamp + METHOD + pathWithQuery + rawBody` |

Run the sample bot:

```bash
pip install requests
export QTS_API_URL=http://localhost:4000
export QTS_API_KEY=<public key>
export QTS_API_SECRET=<secret>
python examples/bot.py
```

---

## Deployment Configuration

Copy `infra/docker-compose.prod.yml`, `infra/Caddyfile`, `infra/scripts/`, and a configured `infra/.env.prod` (from `infra/.env.prod.example`) to `/opt/qts/infra/` on the target host. Back up `API_SECRET_MASTER_KEY` securely—losing it makes stored API secrets unreadable.

| Kind | Name | Purpose |
| :--- | :--- | :--- |
| Variable | `DEPLOY_ENABLED` | Set to `true` to enable SSH deployment on `main` |
| Variable | `BACKEND_PLATFORMS` | Target arch for `api` / `worker` (default: `linux/arm64`) |
| Variable | `WEB_PLATFORMS` | Target arch for `web` (default: `linux/arm64`) |
| Secret | `DEPLOY_HOST` | Primary VM host / public IP |
| Secret | `DEPLOY_USER` | SSH user |
| Secret | `DEPLOY_SSH_KEY` | Private SSH key authorized on the primary VM |
| Secret | `WEB_HOST_PRIVATE` | Optional private IP for a separate `web` VM |
