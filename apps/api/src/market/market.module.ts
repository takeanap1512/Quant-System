import { Global, Module } from '@nestjs/common';
import { KlinesService } from './klines.service';
import { MarketController } from './market.controller';
import { MarketDataService } from './market-data.service';
import { RedisFeedService } from './redis-feed.service';
import { SymbolsService } from './symbols.service';

@Global()
@Module({
  controllers: [MarketController],
  providers: [MarketDataService, RedisFeedService, SymbolsService, KlinesService],
  exports: [MarketDataService, SymbolsService],
})
export class MarketModule {}
