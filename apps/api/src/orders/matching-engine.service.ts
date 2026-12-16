import { HttpException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Market, OrderStatus, OrderType, WalletType } from '@qts/db';
import { FuturesService } from '../futures/futures.service';
import { LedgerService } from '../ledger/ledger.service';
import { MarketDataService, Quote } from '../market/market-data.service';
import { SymbolsService } from '../market/symbols.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../realtime/events.service';
import { PriceBook, RestingOrder, toRestingOrder } from './price-book';
import { SpotSettlementService } from './spot-settlement.service';

const LATENCY_SAMPLES = 1_000;

/**
 * Matches resting limit orders (spot and futures) against the live exchange quote.
 * Books live in memory for speed; Postgres is the source of truth and the books are
 * rebuilt from OPEN orders on startup, so a restart loses nothing.
 */
@Injectable()
export class MatchingEngineService implements OnModuleInit {
  private readonly logger = new Logger(MatchingEngineService.name);
  private readonly books = new Map<string, PriceBook>();
  private readonly inFlight = new Set<Promise<void>>();
  /** Milliseconds from a quote entering this process to the fill being committed. */
  private readonly latencies: number[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly marketData: MarketDataService,
    private readonly symbols: SymbolsService,
    private readonly spotSettlement: SpotSettlementService,
    private readonly futures: FuturesService,
    private readonly events: EventsService,
  ) {}

  async onModuleInit() {
    const open = await this.prisma.order.findMany({
      where: { type: OrderType.LIMIT, status: OrderStatus.OPEN },
      orderBy: { createdAt: 'asc' },
    });
    for (const order of open) this.add(toRestingOrder(order));
    if (open.length > 0) this.logger.log(`Restored ${open.length} open orders`);

    this.marketData.onQuote((quote) => this.onQuote(quote));
  }

  add(order: RestingOrder): void {
    const key = `${order.market}:${order.symbol}`;
    let book = this.books.get(key);
    if (!book) this.books.set(key, (book = new PriceBook()));
    book.add(order);
  }

  remove(market: Market, symbol: string, orderId: string): void {
    this.books.get(`${market}:${symbol}`)?.remove(orderId);
  }

  /** Resolves once every fill triggered so far has committed or failed. */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all(this.inFlight);
  }

  stats() {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const at = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
    return {
      restingOrders: [...this.books.values()].reduce((sum, book) => sum + book.size, 0),
      fillsSampled: sorted.length,
      latencyMs: { p50: at(0.5), p99: at(0.99), max: sorted.at(-1) ?? null },
    };
  }

  private onQuote(quote: Quote): void {
    const book = this.books.get(`${quote.market}:${quote.symbol}`);
    if (!book) return;
    // Crossed orders leave the book synchronously, so the next tick cannot trigger them again.
    for (const order of book.takeCrossed(quote.bid, quote.ask)) {
      const task = this.fill(order, quote).finally(() => this.inFlight.delete(task));
      this.inFlight.add(task);
    }
  }

  private async fill(order: RestingOrder, quote: Quote): Promise<void> {
    try {
      const config = this.symbols.require(order.market, order.symbol);
      const filled = await this.ledger.transaction(async (tx) => {
        // Lock order: Position before Order rows (see FuturesService.applyFill).
        const position =
          order.market === Market.FUTURES ? await this.futures.lockPosition(tx, order.userId, order.symbol) : undefined;

        // Claiming the order by status makes fill and cancel mutually exclusive.
        const claimed = await tx.order.updateMany({
          where: { id: order.id, status: OrderStatus.OPEN },
          data: { status: OrderStatus.FILLED, filledQuantity: order.quantity, avgFillPrice: order.price },
        });
        if (claimed.count !== 1) return false;

        const fill = { orderId: order.id, userId: order.userId, side: order.side, quantity: order.quantity, price: order.price, isMaker: true };
        if (order.market === Market.SPOT) {
          await this.spotSettlement.settle(tx, config, { ...fill, fromLocked: true });
          return true;
        }
        // Futures: the reservation is handed back and the real margin taken in one ledger post.
        await this.futures.applyFill(
          tx,
          config,
          { ...fill, reduceOnly: order.reduceOnly, releaseReservation: order.lockedAmount },
          position,
        );
        return true;
      });
      if (!filled) return;
      this.events.orderChanged(order.userId, {
        id: order.id,
        market: order.market,
        symbol: order.symbol,
        status: OrderStatus.FILLED,
        filledQuantity: order.quantity.toString(),
        avgFillPrice: order.price.toString(),
      });
      this.latencies.push(performance.now() - quote.ingestedAt);
      if (this.latencies.length > LATENCY_SAMPLES) this.latencies.shift();
    } catch (error) {
      if (error instanceof HttpException) {
        // A business rule refused the fill (for example reduce-only with no position left): it can never succeed.
        await this.expire(order, error.message).catch((e) => this.logger.error(`Could not expire order ${order.id}: ${e.message}`));
        return;
      }
      // Infrastructure failure: the order is still OPEN in the database, so let a later tick retry.
      this.logger.error(`Fill failed for order ${order.id}: ${(error as Error).message}`);
      this.add(order);
    }
  }

  private async expire(order: RestingOrder, reason: string): Promise<void> {
    this.events.orderChanged(order.userId, { id: order.id, status: OrderStatus.CANCELED, rejectReason: reason });
    await this.ledger.transaction(async (tx) => {
      const claimed = await tx.order.updateMany({
        where: { id: order.id, status: OrderStatus.OPEN },
        data: { status: OrderStatus.CANCELED, rejectReason: reason },
      });
      if (claimed.count !== 1 || !order.lockedAmount.gt(0)) return;
      const current = await tx.order.findUniqueOrThrow({ where: { id: order.id } });
      const wallet = order.market === Market.SPOT ? WalletType.SPOT : WalletType.FUTURES;
      const accountId = await this.ledger.userAccountId(tx, order.userId, wallet, current.lockedAsset!);
      await this.ledger.unlock(tx, accountId, order.lockedAmount, order.id);
    });
  }
}
