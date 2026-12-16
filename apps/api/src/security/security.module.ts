import { Global, Module } from '@nestjs/common';
import { ApiKeyAuthService } from './api-key-auth.service';
import { UserAuthGuard } from './guards';
import { RedisService } from './redis.service';
import { NonceStore, RateLimiter } from './stores';

@Global()
@Module({
  providers: [RedisService, NonceStore, RateLimiter, ApiKeyAuthService, UserAuthGuard],
  exports: [RedisService, NonceStore, RateLimiter, ApiKeyAuthService, UserAuthGuard],
})
export class SecurityModule {}
