import { CanActivate, ExecutionContext, HttpException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ApiPermission } from '@qts/db';
import { API_KEY_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '@qts/shared';
import { AuthUser } from '../auth/jwt-auth.guard';
import { ApiKeyAuthService } from './api-key-auth.service';
import { RateLimiter } from './stores';

const PERMISSION_KEY = 'qts:permission';
const RATE_LIMIT_KEY = 'qts:rate-limit';

/** Overrides the default permission (READ for GET, TRADE for everything else) for API-key callers. */
export const RequirePermission = (permission: ApiPermission) => SetMetadata(PERMISSION_KEY, permission);

export interface RateLimitRule {
  name: string;
  capacity: number;
  refillPerSecond: number;
}

/** Applies a per-user token bucket to the route. Requires UserAuthGuard to run first. */
export const RateLimit = (rule: RateLimitRule) => SetMetadata(RATE_LIMIT_KEY, rule);

export const ORDER_RATE_LIMIT: RateLimitRule = { name: 'orders', capacity: 20, refillPerSecond: 20 };

/**
 * Authenticates a user either by web session (Bearer JWT) or as a bot (HMAC-signed API key),
 * so the same trading endpoints serve the website and the public bot API.
 */
@Injectable()
export class UserAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly apiKeys: ApiKeyAuthService,
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    request.user = await this.authenticate(context, request);

    const rule = this.reflector.get<RateLimitRule | undefined>(RATE_LIMIT_KEY, context.getHandler());
    if (rule && !(await this.limiter.take(`${rule.name}:${request.user.id}`, rule.capacity, rule.refillPerSecond))) {
      throw new HttpException(
        { code: 'RATE_LIMITED', message: `Limit is ${rule.refillPerSecond} ${rule.name} requests per second` },
        429,
      );
    }
    return true;
  }

  private async authenticate(context: ExecutionContext, request: any): Promise<AuthUser> {
    const apiKey = request.headers[API_KEY_HEADER];
    if (typeof apiKey === 'string') {
      const required =
        this.reflector.get<ApiPermission | undefined>(PERMISSION_KEY, context.getHandler()) ??
        (request.method === 'GET' ? ApiPermission.READ : ApiPermission.TRADE);
      return this.apiKeys.verify(
        {
          apiKey,
          signature: String(request.headers[SIGNATURE_HEADER] ?? ''),
          timestamp: String(request.headers[TIMESTAMP_HEADER] ?? ''),
          method: request.method,
          pathWithQuery: request.originalUrl,
          body: request.rawBody ? request.rawBody.toString('utf8') : '',
          ip: request.ip ?? '',
        },
        required,
      );
    }

    const header: string | undefined = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; email: string }>(header.slice(7));
      return { id: payload.sub, email: payload.email };
    } catch {
      throw new UnauthorizedException();
    }
  }
}
