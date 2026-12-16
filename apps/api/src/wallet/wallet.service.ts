import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, WalletType } from '@qts/db';
import { LedgerService } from '../ledger/ledger.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  async balances(userId: string) {
    const accounts = await this.prisma.account.findMany({
      where: { userId },
      orderBy: [{ walletType: 'asc' }, { asset: 'asc' }],
    });
    return accounts.map((account) => ({
      walletType: account.walletType,
      asset: account.asset,
      available: account.available.toString(),
      locked: account.locked.toString(),
    }));
  }

  async transfer(userId: string, from: WalletType, to: WalletType, asset: string, amount: string) {
    if (from === to) throw new BadRequestException('Source and destination wallets must differ');
    const value = new Prisma.Decimal(amount);
    if (!value.gt(0)) throw new BadRequestException('Amount must be positive');

    const transactionId = await this.ledger.transaction(async (tx) => {
      const fromId = await this.ledger.userAccountId(tx, userId, from, asset);
      const toId = await this.ledger.userAccountId(tx, userId, to, asset);
      return this.ledger.transfer(tx, fromId, toId, value);
    });
    return { transactionId };
  }

  async ledgerHistory(userId: string, limit = 50, before?: string) {
    const entries = await this.prisma.ledgerEntry.findMany({
      where: { account: { userId }, ...(before ? { id: { lt: BigInt(before) } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
      include: { account: { select: { walletType: true, asset: true } } },
    });
    return entries.map((entry) => ({
      id: entry.id.toString(),
      transactionId: entry.transactionId,
      walletType: entry.account.walletType,
      asset: entry.account.asset,
      bucket: entry.bucket,
      amount: entry.amount.toString(),
      balanceAfter: entry.balanceAfter.toString(),
      entryType: entry.entryType,
      referenceId: entry.referenceId,
      createdAt: entry.createdAt,
    }));
  }
}
