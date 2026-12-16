import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/** Shared Redis command connection. Disabled with STATE_STORE=memory (tests, single-box dev without Redis). */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private connection?: Redis;
  readonly enabled: boolean;

  constructor(private readonly config: ConfigService) {
    this.enabled = this.config.get('STATE_STORE', 'redis') !== 'memory';
  }

  /** The connection when Redis is enabled and currently reachable, otherwise undefined. */
  get client(): Redis | undefined {
    if (!this.enabled) return undefined;
    if (!this.connection) {
      this.connection = new Redis(this.config.get('REDIS_URL', 'redis://localhost:6379'), {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      this.connection.on('error', (error) => this.logger.warn(`Redis: ${error.message}`));
    }
    return this.connection.status === 'ready' ? this.connection : undefined;
  }

  onModuleDestroy() {
    this.connection?.disconnect();
  }
}
