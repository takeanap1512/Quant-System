import { Injectable, Logger } from '@nestjs/common';
import { Market, Prisma } from '@qts/db';
import { MarkTick, Tick } from '@qts/shared';

/** A tick with prices parsed once, plus the local monotonic time it entered this process. */
export interface Quote {
  market: Market;
  symbol: string;
  bid: Prisma.Decimal;
  ask: Prisma.Decimal;
  recvTs: number;
  ingestedAt: number;
}

/** Futures mark price, used for liquidation, unrealized PnL and funding. */
export interface Mark {
  symbol: string;
  markPrice: Prisma.Decimal;
  fundingRate: Prisma.Decimal;
  nextFundingTime: number;
  recvTs: number;
}

type Handler<T> = (value: T) => void;

const MAX_QUOTE_AGE_MS = 5_000;

/** Holds the latest quote and mark price per symbol and fans updates out to in-process listeners. */
@Injectable()
export class MarketDataService {
  private readonly logger = new Logger(MarketDataService.name);
  private readonly quotes = new Map<string, Quote>();
  private readonly marks = new Map<string, Mark>();
  private readonly quoteHandlers: Handler<Quote>[] = [];
  private readonly markHandlers: Handler<Mark>[] = [];

  onQuote(handler: Handler<Quote>): void {
    this.quoteHandlers.push(handler);
  }

  onMark(handler: Handler<Mark>): void {
    this.markHandlers.push(handler);
  }

  ingest(tick: Tick): void {
    const quote: Quote = {
      market: tick.market as Market,
      symbol: tick.symbol,
      bid: new Prisma.Decimal(tick.bid),
      ask: new Prisma.Decimal(tick.ask),
      recvTs: tick.recvTs,
      ingestedAt: performance.now(),
    };
    this.quotes.set(`${quote.market}:${quote.symbol}`, quote);
    this.dispatch(this.quoteHandlers, quote);
  }

  ingestMark(tick: MarkTick): void {
    const mark: Mark = {
      symbol: tick.symbol,
      markPrice: new Prisma.Decimal(tick.markPrice),
      fundingRate: new Prisma.Decimal(tick.fundingRate),
      nextFundingTime: tick.nextFundingTime,
      recvTs: tick.recvTs,
    };
    this.marks.set(mark.symbol, mark);
    this.dispatch(this.markHandlers, mark);
  }

  get(market: Market, symbol: string): Quote | undefined {
    return this.quotes.get(`${market}:${symbol}`);
  }

  /** Latest quote, or undefined when there is none or it is too old to trade on. */
  getFresh(market: Market, symbol: string): Quote | undefined {
    const quote = this.get(market, symbol);
    return quote && Date.now() - quote.recvTs <= MAX_QUOTE_AGE_MS ? quote : undefined;
  }

  getMark(symbol: string): Mark | undefined {
    return this.marks.get(symbol);
  }

  private dispatch<T>(handlers: Handler<T>[], value: T): void {
    for (const handler of handlers) {
      try {
        handler(value);
      } catch (error) {
        this.logger.error(`Market data handler failed: ${(error as Error).message}`);
      }
    }
  }
}
