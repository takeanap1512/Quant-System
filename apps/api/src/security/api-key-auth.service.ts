import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiPermission } from '@qts/db';
import { MAX_CLOCK_SKEW_MS } from '@qts/shared';
import { timingSafeEqual } from 'crypto';
import { decryptSecret, signRequest } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NonceStore } from './stores';

interface CachedKey {
  id: string;
  userId: string;
  email: string;
  secret: string;
  permissions: ApiPermission[];
  ipWhitelist: string[];
  loadedAt: number;
  lastUsedWrittenAt: number;
}

export interface SignedRequest {
  apiKey: string;
  signature: string;
  timestamp: string;
  method: string;
  pathWithQuery: string;
  body: string;
  ip: string;
}

const KEY_CACHE_MS = 30_000;
const LAST_USED_WRITE_MS = 60_000;

const unauthorized = (code: string, message: string) => new UnauthorizedException({ code, message });

function normalizeIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/** Verifies HMAC-signed bot requests: key lookup, clock window, signature, replay, IP allow-list. */
@Injectable()
export class ApiKeyAuthService {
  /** Decrypted keys, cached briefly so a bot sending 20 orders/s does not hit the database 20 times. */
  private readonly cache = new Map<string, CachedKey>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly nonces: NonceStore,
  ) {}

  /** Call when a key is revoked so it stops working immediately instead of after the cache expires. */
  forget(publicKey: string): void {
    this.cache.delete(publicKey);
  }

  async verify(request: SignedRequest, required: ApiPermission) {
    const timestamp = Number(request.timestamp);
    if (!request.signature || !Number.isFinite(timestamp)) {
      throw unauthorized('INVALID_SIGNATURE', 'X-SIGNATURE and X-TIMESTAMP headers are required');
    }
    if (Math.abs(Date.now() - timestamp) > MAX_CLOCK_SKEW_MS) {
      throw unauthorized('TIMESTAMP_OUT_OF_RANGE', `X-TIMESTAMP must be within ${MAX_CLOCK_SKEW_MS}ms of server time`);
    }

    const key = await this.load(request.apiKey);
    if (!key) throw unauthorized('INVALID_API_KEY', 'Unknown or revoked API key');

    const expected = Buffer.from(signRequest(key.secret, request.timestamp, request.method, request.pathWithQuery, request.body));
    const provided = Buffer.from(request.signature.toLowerCase());
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      throw unauthorized('INVALID_SIGNATURE', 'Signature does not match');
    }

    if (key.ipWhitelist.length > 0 && !key.ipWhitelist.includes(normalizeIp(request.ip))) {
      throw new ForbiddenException({ code: 'IP_NOT_ALLOWED', message: 'Request IP is not on this key\'s allow-list' });
    }
    if (!key.permissions.includes(required)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: `API key lacks ${required} permission` });
    }

    // A valid signature is accepted once. The entry outlives the timestamp window on both sides.
    if (!(await this.nonces.claim(`${key.id}:${request.signature}`, MAX_CLOCK_SKEW_MS * 2 + 1_000))) {
      throw unauthorized('REPLAYED_REQUEST', 'This signed request was already used');
    }

    this.touch(key);
    return { id: key.userId, email: key.email };
  }

  private async load(publicKey: string): Promise<CachedKey | null> {
    const cached = this.cache.get(publicKey);
    if (cached && Date.now() - cached.loadedAt < KEY_CACHE_MS) return cached;

    const row = await this.prisma.apiKey.findFirst({
      where: { publicKey, revokedAt: null },
      include: { user: { select: { email: true } } },
    });
    if (!row) {
      this.cache.delete(publicKey);
      return null;
    }
    const key: CachedKey = {
      id: row.id,
      userId: row.userId,
      email: row.user.email,
      secret: decryptSecret(row.secretEnc, this.config.getOrThrow<string>('API_SECRET_MASTER_KEY')),
      permissions: row.permissions,
      ipWhitelist: row.ipWhitelist,
      loadedAt: Date.now(),
      lastUsedWrittenAt: cached?.lastUsedWrittenAt ?? 0,
    };
    this.cache.set(publicKey, key);
    return key;
  }

  private touch(key: CachedKey): void {
    if (Date.now() - key.lastUsedWrittenAt < LAST_USED_WRITE_MS) return;
    key.lastUsedWrittenAt = Date.now();
    void this.prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
}
