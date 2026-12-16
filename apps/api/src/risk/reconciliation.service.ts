import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { AlertService } from './alert.service';

export interface ReconciliationReport {
  ok: boolean;
  problems: string[];
  checkedAt: Date;
}

/**
 * Proves the books still balance. Four invariants, each one SQL statement:
 *  1. every asset nets to zero across the whole ledger;
 *  2. each stored balance equals the sum of its ledger entries;
 *  3. no user balance is negative;
 *  4. a futures wallet's locked funds equal its position margins plus open order reservations.
 */
@Injectable()
export class ReconciliationService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private lastReport?: ReconciliationReport;

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: AlertService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    const intervalMs = Number(this.config.get('RECONCILE_INTERVAL_MS', 300_000));
    if (intervalMs <= 0) return;
    this.timer = setInterval(() => void this.runAndAlert(), intervalMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  latest(): ReconciliationReport | undefined {
    return this.lastReport;
  }

  async runAndAlert(): Promise<ReconciliationReport> {
    try {
      const report = await this.run();
      if (!report.ok) await this.alerts.send(`Ledger reconciliation FAILED:\n${report.problems.join('\n')}`);
      return report;
    } catch (error) {
      await this.alerts.send(`Ledger reconciliation could not run: ${(error as Error).message}`);
      throw error;
    }
  }

  async run(): Promise<ReconciliationReport> {
    // One snapshot for all four checks, so concurrent trading cannot produce false alarms.
    const problems = await this.prisma.$transaction(
      async (tx) => {
        const found: string[] = [];

        const unbalanced = await tx.$queryRaw<{ asset: string; net: unknown }[]>`
          SELECT a.asset, SUM(e.amount) AS net
          FROM "LedgerEntry" e JOIN "Account" a ON a.id = e."accountId"
          GROUP BY a.asset HAVING SUM(e.amount) <> 0`;
        for (const row of unbalanced) found.push(`Ledger for ${row.asset} nets to ${row.net}, expected 0`);

        const drifted = await tx.$queryRaw<{ id: string }[]>`
          SELECT a.id FROM "Account" a
          LEFT JOIN "LedgerEntry" e ON e."accountId" = a.id
          GROUP BY a.id
          HAVING a.available <> COALESCE(SUM(e.amount) FILTER (WHERE e.bucket = 'AVAILABLE'), 0)
              OR a.locked <> COALESCE(SUM(e.amount) FILTER (WHERE e.bucket = 'LOCKED'), 0)
          LIMIT 20`;
        for (const row of drifted) found.push(`Account ${row.id} balance differs from its ledger entries`);

        const negative = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Account" WHERE "userId" IS NOT NULL AND (available < 0 OR locked < 0) LIMIT 20`;
        for (const row of negative) found.push(`Account ${row.id} has a negative balance`);

        const margin = await tx.$queryRaw<{ userId: string }[]>`
          SELECT a."userId" FROM "Account" a
          WHERE a."walletType" = 'FUTURES' AND a."userId" IS NOT NULL
            AND a.locked <> COALESCE((SELECT SUM(p.margin) FROM "Position" p WHERE p."userId" = a."userId"), 0)
                          + COALESCE((SELECT SUM(o."lockedAmount") FROM "Order" o
                                      WHERE o."userId" = a."userId" AND o.market = 'FUTURES' AND o.status = 'OPEN'), 0)
          LIMIT 20`;
        for (const row of margin) found.push(`User ${row.userId} futures locked balance differs from margin plus reservations`);

        return found;
      },
      { isolationLevel: 'RepeatableRead', timeout: 60_000 },
    );

    this.lastReport = { ok: problems.length === 0, problems, checkedAt: new Date() };
    return this.lastReport;
  }
}
