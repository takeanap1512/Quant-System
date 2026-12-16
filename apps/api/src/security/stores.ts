import { Injectable } from '@nestjs/common';
import { RedisService } from './redis.service';

/**
 * Both stores keep their state in Redis and fall back to process memory when Redis is
 * disabled or unreachable. The API runs as a single instance (the matching engine requires
 * it), so the fallback enforces the same limits rather than silently switching them off.
 */

/** Remembers request signatures for a short time so a captured request cannot be replayed. */
@Injectable()
export class NonceStore {
  private readonly seen = new Map<string, number>();

  constructor(private readonly redis: RedisService) {}

  /** Returns true the first time a key is seen within ttlMs, false on a repeat. */
  async claim(key: string, ttlMs: number): Promise<boolean> {
    const client = this.redis.client;
    if (client) {
      try {
        return (await client.set(`nonce:${key}`, '1', 'PX', ttlMs, 'NX')) === 'OK';
      } catch {
        // fall through to memory
      }
    }
    const now = Date.now();
    if (this.seen.size > 10_000) {
      for (const [k, expiry] of this.seen) if (expiry <= now) this.seen.delete(k);
    }
    if ((this.seen.get(key) ?? 0) > now) return false;
    this.seen.set(key, now + ttlMs);
    return true;
  }
}

const TOKEN_BUCKET_LUA = `
local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local tokens = tonumber(state[1]) or capacity
local at = tonumber(state[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - at) / 1000 * rate)
local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate * 1000) + 1000)
return allowed
`;

/** Token bucket: bursts up to capacity, refills at refillPerSecond. */
@Injectable()
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private readonly redis: RedisService) {}

  async take(key: string, capacity: number, refillPerSecond: number): Promise<boolean> {
    const now = Date.now();
    const client = this.redis.client;
    if (client) {
      try {
        return (await client.eval(TOKEN_BUCKET_LUA, 1, `rl:${key}`, capacity, refillPerSecond, now)) === 1;
      } catch {
        // fall through to memory
      }
    }
    const bucket = this.buckets.get(key) ?? { tokens: capacity, at: now };
    bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.at) / 1000) * refillPerSecond);
    bucket.at = now;
    this.buckets.set(key, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }
}
