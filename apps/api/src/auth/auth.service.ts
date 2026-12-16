import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { hash, verify } from '@node-rs/argon2';
import { Prisma, WalletType } from '@qts/db';
import { randomToken, sha256Hex } from '../common/crypto';
import { LedgerService } from '../ledger/ledger.service';
import { PrismaService } from '../prisma/prisma.service';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(email: string, password: string): Promise<TokenPair> {
    const normalized = email.trim().toLowerCase();
    const passwordHash = await hash(password);
    const initialDeposit = this.config.get<string>('INITIAL_DEPOSIT_USDT', '10000');

    try {
      const user = await this.ledger.transaction(async (tx) => {
        const created = await tx.user.create({ data: { email: normalized, passwordHash } });
        await this.ledger.deposit(tx, created.id, WalletType.SPOT, 'USDT', initialDeposit, `signup:${created.id}`);
        await this.ledger.userAccountId(tx, created.id, WalletType.FUTURES, 'USDT');
        return created;
      });
      return this.issueTokens(user.id, user.email);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  async login(email: string, password: string): Promise<TokenPair> {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user || !(await verify(user.passwordHash, password))) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return this.issueTokens(user.id, user.email);
  }

  /** Rotates the refresh token: the presented token is revoked and a new pair is issued. */
  async refresh(refreshToken: string): Promise<TokenPair> {
    const tokenHash = sha256Hex(refreshToken);
    const revoked = await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date() },
    });
    if (revoked.count !== 1) throw new UnauthorizedException('Invalid refresh token');

    const stored = await this.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash },
      include: { user: true },
    });
    return this.issueTokens(stored.user.id, stored.user.email);
  }

  async logout(refreshToken: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256Hex(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(userId: string, email: string): Promise<TokenPair> {
    const accessToken = await this.jwt.signAsync({ sub: userId, email });
    const refreshToken = randomToken(48);
    const ttlDays = Number(this.config.get('REFRESH_TOKEN_TTL_DAYS', 30));
    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: sha256Hex(refreshToken),
        expiresAt: new Date(Date.now() + ttlDays * 86_400_000),
      },
    });
    return { accessToken, refreshToken };
  }
}
