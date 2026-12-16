import { Injectable } from '@nestjs/common';
import { Market, Prisma } from '@qts/db';
import { unrealizedPnl } from '../futures/futures.math';
import { MarketDataService } from '../market/market-data.service';
import { PrismaService } from '../prisma/prisma.service';

const CACHE_MS = 10_000;
const QUOTE_ASSET = 'USDT';

export interface LeaderboardRow {
  rank: number;
  trader: string;
  equity: string;
  pnl: string;
  pnlPercent: string;
}

function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 2)}***@${domain}`;
}

/**
 * Ranks traders by total PnL: current equity (all wallets valued in USDT at live prices,
 * plus unrealized futures PnL) minus everything they were ever granted.
 */
@Injectable()
export class LeaderboardService {
  private cache?: { at: number; rows: LeaderboardRow[] };

  constructor(
    private readonly prisma: PrismaService,
    private readonly marketData: MarketDataService,
  ) {}

  async top(limit = 50): Promise<LeaderboardRow[]> {
    if (!this.cache || Date.now() - this.cache.at > CACHE_MS) {
      this.cache = { at: Date.now(), rows: await this.compute() };
    }
    return this.cache.rows.slice(0, limit);
  }

  async compute(): Promise<LeaderboardRow[]> {
    const zero = new Prisma.Decimal(0);
    const [users, balances, deposits, positions] = await Promise.all([
      this.prisma.user.findMany({ select: { id: true, email: true } }),
      this.prisma.$queryRaw<{ userId: string; asset: string; total: Prisma.Decimal }[]>`
        SELECT "userId", asset, SUM(available + locked) AS total
        FROM "Account" WHERE "userId" IS NOT NULL GROUP BY "userId", asset`,
      this.prisma.$queryRaw<{ userId: string; total: Prisma.Decimal }[]>`
        SELECT a."userId", SUM(e.amount) AS total
        FROM "LedgerEntry" e JOIN "Account" a ON a.id = e."accountId"
        WHERE e."entryType" = 'DEPOSIT' AND a."userId" IS NOT NULL AND a.asset = ${QUOTE_ASSET}
        GROUP BY a."userId"`,
      this.prisma.position.findMany({ where: { quantity: { not: 0 } } }),
    ]);

    const equity = new Map<string, Prisma.Decimal>();
    const add = (userId: string, value: Prisma.Decimal) => equity.set(userId, (equity.get(userId) ?? zero).plus(value));

    for (const row of balances) {
      if (row.asset === QUOTE_ASSET) {
        add(row.userId, row.total);
        continue;
      }
      // Other assets are valued at the bid: what they would fetch if sold now.
      const quote = this.marketData.get(Market.SPOT, `${row.asset}${QUOTE_ASSET}`);
      if (quote) add(row.userId, row.total.mul(quote.bid));
    }
    for (const position of positions) {
      const mark = this.marketData.getMark(position.symbol);
      if (mark) add(position.userId, unrealizedPnl(position, mark.markPrice));
    }

    const granted = new Map(deposits.map((row) => [row.userId, row.total]));
    return users
      .filter((user) => granted.get(user.id)?.gt(0))
      .map((user) => {
        const start = granted.get(user.id)!;
        const current = equity.get(user.id) ?? zero;
        const pnl = current.minus(start);
        return { trader: maskEmail(user.email), current, pnl, percent: pnl.div(start).mul(100) };
      })
      .sort((a, b) => b.pnl.comparedTo(a.pnl))
      .map((row, index) => ({
        rank: index + 1,
        trader: row.trader,
        equity: row.current.toFixed(2),
        pnl: row.pnl.toFixed(2),
        pnlPercent: row.percent.toFixed(2),
      }));
  }
}
