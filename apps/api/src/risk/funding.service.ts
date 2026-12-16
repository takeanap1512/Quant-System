import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Bucket, LedgerEntryType, Market, Prisma, SystemAccountType, WalletType } from '@qts/db';
import { liquidationPrice } from '../futures/futures.math';
import { FuturesService, MARGIN_ASSET } from '../futures/futures.service';
import { LedgerService } from '../ledger/ledger.service';
import { Mark, MarketDataService } from '../market/market-data.service';
import { SymbolsService } from '../market/symbols.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../realtime/events.service';

type D = Prisma.Decimal;
const D = Prisma.Decimal;

/**
 * Applies perpetual funding at the exchange's own funding times and rates.
 * The mark stream carries the next funding time; when it rolls forward, the interval that
 * just ended is settled with the last rate and mark price seen for it.
 */
@Injectable()
export class FundingService implements OnModuleInit {
  private readonly logger = new Logger(FundingService.name);
  private readonly lastMark = new Map<string, Mark>();
  private readonly inFlight = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly futures: FuturesService,
    private readonly symbols: SymbolsService,
    private readonly marketData: MarketDataService,
    private readonly events: EventsService,
  ) {}

  onModuleInit() {
    this.marketData.onMark((mark) => this.observe(mark));
  }

  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all(this.inFlight);
  }

  private observe(mark: Mark): void {
    const previous = this.lastMark.get(mark.symbol);
    this.lastMark.set(mark.symbol, mark);
    if (!previous || previous.nextFundingTime <= 0 || mark.nextFundingTime <= previous.nextFundingTime) return;

    const task = this.settle(mark.symbol, new Date(previous.nextFundingTime), previous.fundingRate, previous.markPrice)
      .catch((error) => this.logger.error(`Funding failed for ${mark.symbol}: ${error.message}`))
      .finally(() => this.inFlight.delete(task));
    this.inFlight.add(task);
  }

  /**
   * Settles one funding interval for every open position in the symbol. Safe to repeat:
   * a (user, symbol, fundingTime) payment can only be recorded once.
   */
  async settle(symbol: string, fundingTime: Date, fundingRate: D, markPrice: D): Promise<number> {
    const config = this.symbols.require(Market.FUTURES, symbol);
    const holders = await this.prisma.position.findMany({
      where: { symbol, quantity: { not: 0 } },
      select: { userId: true },
    });

    let settled = 0;
    for (const { userId } of holders) {
      try {
        const applied = await this.ledger.transaction(async (tx) => {
          const position = await this.futures.lockPosition(tx, userId, symbol);
          if (position.quantity.isZero()) return false;

          // Positive rate: longs pay shorts. Amount is from the user's point of view.
          const amount = position.quantity.mul(markPrice).mul(fundingRate).negated().toDecimalPlaces(10, D.ROUND_DOWN);
          if (amount.isZero()) return false;
          const payment = await tx.fundingPayment.create({
            data: { userId, symbol, fundingRate, markPrice, quantity: position.quantity, amount, fundingTime },
          });

          const user = await this.ledger.userAccountId(tx, userId, WalletType.FUTURES, MARGIN_ASSET);
          const pool = await this.ledger.systemAccountId(tx, SystemAccountType.FUNDING, MARGIN_ASSET);

          if (amount.gt(0)) {
            await this.ledger.post(tx, {
              entryType: LedgerEntryType.FUNDING,
              referenceId: payment.id,
              legs: [
                { accountId: pool, bucket: Bucket.AVAILABLE, amount: amount.negated() },
                { accountId: user, bucket: Bucket.AVAILABLE, amount },
              ],
            });
            return true;
          }

          // Paying side: isolated margin funds it, which moves the liquidation price closer.
          const paid = D.min(amount.negated(), position.margin);
          await this.ledger.post(tx, {
            entryType: LedgerEntryType.FUNDING,
            referenceId: payment.id,
            legs: [
              { accountId: user, bucket: Bucket.LOCKED, amount: paid.negated() },
              { accountId: pool, bucket: Bucket.AVAILABLE, amount: paid },
            ],
          });
          const margin = position.margin.minus(paid);
          await tx.position.update({
            where: { id: position.id },
            data: {
              margin,
              liquidationPrice: liquidationPrice({ ...position, margin }, config.maintenanceMarginRate),
              version: { increment: 1 },
            },
          });
          return true;
        });
        if (applied) {
          settled++;
          this.events.emit(userId, { type: 'account', data: { reason: 'funding', symbol } });
        }
      } catch (error) {
        const duplicate = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
        if (!duplicate) this.logger.error(`Funding failed for ${userId} ${symbol}: ${(error as Error).message}`);
      }
    }
    if (settled > 0) this.logger.log(`Funding ${symbol} @ ${fundingRate}: ${settled} positions`);
    return settled;
  }
}
