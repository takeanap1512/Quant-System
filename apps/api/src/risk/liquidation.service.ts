import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Bucket, LedgerEntryType, Market, Prisma, SystemAccountType, WalletType } from '@qts/db';
import { FuturesService, MARGIN_ASSET } from '../futures/futures.service';
import { LedgerLeg, LedgerService } from '../ledger/ledger.service';
import { Mark, MarketDataService } from '../market/market-data.service';
import { MatchingEngineService } from '../orders/matching-engine.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../realtime/events.service';

type D = Prisma.Decimal;
const D = Prisma.Decimal;

function isLiquidatable(quantity: D, liquidationPrice: D | null, markPrice: D): boolean {
  if (quantity.isZero() || !liquidationPrice) return false;
  return quantity.gt(0) ? markPrice.lte(liquidationPrice) : markPrice.gte(liquidationPrice);
}

/**
 * Closes isolated positions whose liquidation price the mark price has reached.
 * Each mark tick (about one per second per symbol) asks Postgres for breached positions, so
 * there is no in-memory index that could drift from the stored positions.
 */
@Injectable()
export class LiquidationService implements OnModuleInit {
  private readonly logger = new Logger(LiquidationService.name);
  private readonly sweeping = new Set<string>();
  private readonly inFlight = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly futures: FuturesService,
    private readonly marketData: MarketDataService,
    private readonly engine: MatchingEngineService,
    private readonly events: EventsService,
  ) {}

  onModuleInit() {
    this.marketData.onMark((mark) => {
      const task = this.sweep(mark)
        .catch((error) => this.logger.error(`Liquidation sweep failed for ${mark.symbol}: ${error.message}`))
        .finally(() => this.inFlight.delete(task));
      this.inFlight.add(task);
    });
  }

  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all(this.inFlight);
  }

  /** Liquidates every breached position for the mark's symbol. Returns how many were closed. */
  async sweep(mark: Mark): Promise<number> {
    // One sweep per symbol at a time; the next tick picks up anything this one missed.
    if (this.sweeping.has(mark.symbol)) return 0;
    this.sweeping.add(mark.symbol);
    try {
      const breached = await this.prisma.$queryRaw<{ userId: string }[]>`
        SELECT "userId" FROM "Position"
        WHERE symbol = ${mark.symbol} AND quantity <> 0 AND "liquidationPrice" IS NOT NULL
          AND ((quantity > 0 AND "liquidationPrice" >= ${mark.markPrice})
            OR (quantity < 0 AND "liquidationPrice" <= ${mark.markPrice}))`;
      let count = 0;
      for (const { userId } of breached) {
        if (await this.liquidate(userId, mark.symbol, mark.markPrice)) count++;
      }
      return count;
    } finally {
      this.sweeping.delete(mark.symbol);
    }
  }

  private async liquidate(userId: string, symbol: string, markPrice: D): Promise<boolean> {
    const canceled = await this.ledger.transaction(async (tx) => {
      const position = await this.futures.lockPosition(tx, userId, symbol);
      // Re-check under the lock: the position may have changed since the sweep query.
      if (!isLiquidatable(position.quantity, position.liquidationPrice, markPrice)) return null;

      // Working orders for the symbol are cancelled so nothing reopens or references the dead position.
      const orders = await tx.$queryRaw<{ id: string; lockedAmount: D }[]>`
        UPDATE "Order"
        SET status = 'CANCELED'::"OrderStatus", "rejectReason" = 'Position liquidated', "updatedAt" = now()
        WHERE "userId" = ${userId} AND market = 'FUTURES'::"Market" AND symbol = ${symbol}
          AND status = 'OPEN'::"OrderStatus"
        RETURNING id, "lockedAmount"`;
      const reserved = orders.reduce((sum, order) => sum.plus(order.lockedAmount), new D(0));

      // The whole margin is forfeited: the trading loss goes to the market, the remainder to insurance.
      const pnl = markPrice.minus(position.entryPrice).mul(position.quantity);
      const loss = D.min(position.margin, D.max(pnl.negated(), 0)).toDecimalPlaces(10, D.ROUND_DOWN);
      const toInsurance = position.margin.minus(loss);

      const user = await this.ledger.userAccountId(tx, userId, WalletType.FUTURES, MARGIN_ASSET);
      const market = await this.ledger.systemAccountId(tx, SystemAccountType.MARKET, MARGIN_ASSET);
      const insurance = await this.ledger.systemAccountId(tx, SystemAccountType.INSURANCE, MARGIN_ASSET);
      const { AVAILABLE, LOCKED } = Bucket;
      const legs: LedgerLeg[] = [
        { accountId: user, bucket: LOCKED, amount: reserved.negated(), entryType: LedgerEntryType.ORDER_UNLOCK },
        { accountId: user, bucket: AVAILABLE, amount: reserved, entryType: LedgerEntryType.ORDER_UNLOCK },
        { accountId: user, bucket: LOCKED, amount: position.margin.negated() },
        { accountId: market, bucket: AVAILABLE, amount: loss },
        { accountId: insurance, bucket: AVAILABLE, amount: toInsurance },
      ];

      const record = await tx.liquidation.create({
        data: {
          userId,
          symbol,
          quantity: position.quantity,
          entryPrice: position.entryPrice,
          markPrice,
          marginLost: position.margin,
          toInsurance,
        },
      });
      await this.ledger.post(tx, { entryType: LedgerEntryType.LIQUIDATION, referenceId: record.id, legs });
      await tx.position.update({
        where: { id: position.id },
        data: {
          quantity: 0,
          entryPrice: 0,
          margin: 0,
          liquidationPrice: null,
          realizedPnl: position.realizedPnl.minus(position.margin),
          version: { increment: 1 },
        },
      });
      return orders;
    });

    if (!canceled) return false;
    for (const order of canceled) {
      this.engine.remove(Market.FUTURES, symbol, order.id);
      this.events.emit(userId, { type: 'order', data: { id: order.id, status: 'CANCELED', rejectReason: 'Position liquidated' } });
    }
    this.events.emit(userId, { type: 'account', data: { reason: 'liquidation', symbol, markPrice: markPrice.toString() } });
    this.logger.warn(`Liquidated ${userId} ${symbol} at mark ${markPrice}`);
    return true;
  }
}
