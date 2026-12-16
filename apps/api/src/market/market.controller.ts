import { Controller, DefaultValuePipe, Get, NotFoundException, Param, ParseEnumPipe, ParseIntPipe, Query } from '@nestjs/common';
import { Market } from '@qts/db';
import { KlinesService } from './klines.service';
import { MarketDataService } from './market-data.service';
import { SymbolsService } from './symbols.service';

@Controller('market')
export class MarketController {
  constructor(
    private readonly symbols: SymbolsService,
    private readonly marketData: MarketDataService,
    private readonly klines: KlinesService,
  ) {}

  @Get('symbols')
  list() {
    return this.symbols.list().map((config) => ({
      market: config.market,
      symbol: config.symbol,
      baseAsset: config.baseAsset,
      quoteAsset: config.quoteAsset,
      tickSize: config.tickSize.toString(),
      stepSize: config.stepSize.toString(),
      minNotional: config.minNotional.toString(),
      makerFeeRate: config.makerFeeRate.toString(),
      takerFeeRate: config.takerFeeRate.toString(),
      maxLeverage: config.maxLeverage,
    }));
  }

  /** Candles as [openTimeSeconds, open, high, low, close], oldest first. */
  @Get('klines/:market/:symbol')
  candles(
    @Param('market', new ParseEnumPipe(Market)) market: Market,
    @Param('symbol') symbol: string,
    @Query('interval', new DefaultValuePipe('15m')) interval: string,
    @Query('limit', new DefaultValuePipe(500), ParseIntPipe) limit: number,
  ) {
    // Only configured symbols are proxied, so this cannot be used to fetch arbitrary upstream data.
    const config = this.symbols.require(market, symbol.toUpperCase());
    return this.klines.get(market, config.symbol, interval, Math.min(Math.max(limit, 1), 1000));
  }

  @Get('ticker/:market/:symbol')
  ticker(@Param('market', new ParseEnumPipe(Market)) market: Market, @Param('symbol') symbol: string) {
    const quote = this.marketData.get(market, symbol.toUpperCase());
    if (!quote) throw new NotFoundException('No quote for this symbol yet');
    return {
      market,
      symbol: quote.symbol,
      bid: quote.bid.toString(),
      ask: quote.ask.toString(),
      time: quote.recvTs,
    };
  }
}
