import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MARK_CHANNEL_PATTERN, TICK_CHANNEL_PATTERN } from '@qts/shared';
import Redis from 'ioredis';
import { MarketDataService } from './market-data.service';

/** Bridges quotes and mark prices published by the market-data worker on Redis into MarketDataService. */
@Injectable()
export class RedisFeedService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisFeedService.name);
  private subscriber?: Redis;

  constructor(
    private readonly config: ConfigService,
    private readonly marketData: MarketDataService,
  ) {}

  onModuleInit() {
    // Tests feed MarketDataService directly.
    if (this.config.get('MARKET_FEED') === 'none') return;

    this.subscriber = new Redis(this.config.get('REDIS_URL', 'redis://localhost:6379'), {
      maxRetriesPerRequest: null,
    });
    this.subscriber.on('error', (error) => this.logger.warn(`Redis: ${error.message}`));
    this.subscriber.on('pmessage', (pattern, _channel, payload) => {
      try {
        const message = JSON.parse(payload);
        if (pattern === MARK_CHANNEL_PATTERN) this.marketData.ingestMark(message);
        else this.marketData.ingest(message);
      } catch (error) {
        this.logger.warn(`Dropped malformed market message: ${(error as Error).message}`);
      }
    });
    // ioredis re-subscribes automatically after a reconnect.
    void this.subscriber.psubscribe(TICK_CHANNEL_PATTERN, MARK_CHANNEL_PATTERN);
  }

  onModuleDestroy() {
    this.subscriber?.disconnect();
  }
}
