# QTS: crypto paper-trading and bot platform

Trade spot and USDT-margined perpetual futures with virtual funds against live Binance prices,
from the web app or from your own bot through an HMAC-signed API.

| Path | What it is |
| :--- | :--- |
| `apps/api` | NestJS API: auth, API keys, double-entry ledger, matching engine, futures, liquidation, funding, WebSocket |
| `apps/worker` | Market-data worker: Binance WebSocket streams to Redis pub/sub |
| `apps/web` | Next.js web app |
| `packages/db` | Prisma schema and migrations (PostgreSQL 16) |
| `packages/shared` | Types and constants shared by the apps |
| `examples/bot.py` | Minimal Python bot showing request signing |
| `infra/` | Dockerfile, production compose file, Caddyfile, backup scripts |
| `docs/` | `PLAN.md` (design), `DEPLOY.md` (Azure deployment) |

## Run locally

Requirements: Node 24, pnpm, and PostgreSQL 16 + Redis 7.

```bash
cp .env.example .env            # then set JWT_ACCESS_SECRET and API_SECRET_MASTER_KEY
pnpm install

# Database and Redis, either with Docker:
pnpm infra:up
# ...or PostgreSQL only, natively, without Docker (Redis must then come from elsewhere):
pnpm db:local

pnpm build
pnpm --filter @qts/db migrate:deploy:local
pnpm --filter @qts/api start          # http://localhost:4000, API reference at /api/docs
pnpm --filter @qts/worker start       # live prices: needs Redis
pnpm --filter @qts/web dev            # http://localhost:3000
```

Without Redis the API still runs (set `STATE_STORE=memory` and `MARKET_FEED=none`), but there are
no live prices, so only resting limit orders can be placed.

## Tests

```bash
pnpm test
```

API tests run against a real PostgreSQL in a separate `<database>_test` database that is created,
migrated and emptied automatically. They cover the ledger under concurrency, spot and futures
matching, liquidation, funding, the signed bot API, and a randomized soak test that ends with a
full ledger reconciliation (`RANDOM_OPS=10000` for the long version).

## How the money stays correct

- Every balance change is a ledger transaction whose legs sum to zero per asset. System accounts
  (mint, market counterparty, fee, funding, insurance) take the other side.
- `LedgerEntry` is append-only, enforced by a database trigger. User balances cannot go negative,
  enforced by a check constraint.
- Lock order is always position, then orders, then accounts in one statement, which keeps
  concurrent fills, cancels and liquidations free of deadlocks.
- A reconciliation job re-proves the invariants every five minutes and alerts on any difference.
