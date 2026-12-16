import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { encryptSecret, randomToken } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ApiKeyAuthService } from '../security/api-key-auth.service';
import { CreateApiKeyDto } from './api-keys.dto';

const MAX_KEYS_PER_USER = 10;

const PUBLIC_FIELDS = {
  id: true,
  label: true,
  publicKey: true,
  permissions: true,
  ipWhitelist: true,
  lastUsedAt: true,
  createdAt: true,
} as const;

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly apiKeyAuth: ApiKeyAuthService,
  ) {}

  /** The plaintext secret is returned only here; afterwards only the encrypted form exists. */
  async create(userId: string, dto: CreateApiKeyDto) {
    const active = await this.prisma.apiKey.count({ where: { userId, revokedAt: null } });
    if (active >= MAX_KEYS_PER_USER) {
      throw new BadRequestException(`At most ${MAX_KEYS_PER_USER} active API keys are allowed`);
    }

    const secret = randomToken(32);
    const key = await this.prisma.apiKey.create({
      data: {
        userId,
        label: dto.label,
        publicKey: randomToken(16),
        secretEnc: encryptSecret(secret, this.config.getOrThrow<string>('API_SECRET_MASTER_KEY')),
        permissions: dto.permissions,
        ipWhitelist: dto.ipWhitelist ?? [],
      },
      select: PUBLIC_FIELDS,
    });
    return { ...key, secret };
  }

  list(userId: string) {
    return this.prisma.apiKey.findMany({
      where: { userId, revokedAt: null },
      select: PUBLIC_FIELDS,
      orderBy: { createdAt: 'desc' },
    });
  }

  async revoke(userId: string, id: string): Promise<void> {
    const key = await this.prisma.apiKey.findFirst({ where: { id, userId, revokedAt: null } });
    if (!key) throw new NotFoundException('API key not found');
    await this.prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    this.apiKeyAuth.forget(key.publicKey);
  }
}
