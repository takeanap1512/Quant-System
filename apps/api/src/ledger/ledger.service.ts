import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { Bucket, LedgerEntryType, Prisma, SystemAccountType, WalletType } from '@qts/db';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;
type Amount = Prisma.Decimal | string | number;

export interface LedgerLeg {
  accountId: string;
  bucket: Bucket;
  /** Signed. Positive credits the bucket, negative debits it. */
  amount: Amount;
  /** Overrides the transaction-level entry type for this leg (for example FEE inside a trade). */
  entryType?: LedgerEntryType;
}

export interface LedgerPostInput {
  entryType: LedgerEntryType;
  referenceId?: string;
  legs: LedgerLeg[];
}

interface LockedAccountRow {
  id: string;
  userId: string | null;
  asset: string;
  available: Prisma.Decimal;
  locked: Prisma.Decimal;
}

export class InsufficientBalanceError extends BadRequestException {
  constructor(asset: string) {
    super({ code: 'INSUFFICIENT_BALANCE', message: `Insufficient ${asset} balance` });
  }
}

const TX_OPTIONS = { maxWait: 15_000, timeout: 20_000 };

@Injectable()
export class LedgerService implements OnModuleInit {
  /** Ids of committed system accounts, keyed by "TYPE:ASSET". They never change once created. */
  private readonly systemAccounts = new Map<string, string>();

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.refreshSystemAccounts();
  }

  /** Creates any missing system accounts for the given assets and reloads the id cache. */
  async ensureSystemAccounts(assets: string[]): Promise<void> {
    await this.prisma.account.createMany({
      data: assets.flatMap((asset) =>
        Object.values(SystemAccountType).map((systemType) => ({ systemType, asset })),
      ),
      skipDuplicates: true,
    });
    await this.refreshSystemAccounts();
  }

  async refreshSystemAccounts(): Promise<void> {
    const rows = await this.prisma.account.findMany({
      where: { systemType: { not: null } },
      select: { id: true, systemType: true, asset: true },
    });
    for (const row of rows) this.systemAccounts.set(`${row.systemType}:${row.asset}`, row.id);
  }

  /** Runs fn in a database transaction with timeouts sized for bursts of concurrent ledger writes. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(fn, TX_OPTIONS);
  }

  /**
   * Posts one balanced ledger transaction. Must run inside a database transaction.
   * Locks every touched account row (ordered by id, so concurrent posts cannot deadlock),
   * verifies the legs net to zero per asset, rejects negative user balances, then writes
   * the new balances and the immutable entries.
   */
  async post(tx: Tx, input: LedgerPostInput): Promise<string> {
    if (input.legs.length === 0) throw new Error('Ledger transaction needs at least one leg');

    const ids = [...new Set(input.legs.map((leg) => leg.accountId))];
    const rows = await tx.$queryRaw<LockedAccountRow[]>`
      SELECT id, "userId", asset, available, locked
      FROM "Account"
      WHERE id IN (${Prisma.join(ids)})
      ORDER BY id
      FOR UPDATE`;
    if (rows.length !== ids.length) throw new Error('Ledger leg references an unknown account');

    const accounts = new Map(rows.map((row) => [row.id, row]));
    const netByAsset = new Map<string, Prisma.Decimal>();
    const transactionId = randomUUID();
    const entries: Prisma.LedgerEntryCreateManyInput[] = [];

    for (const leg of input.legs) {
      const amount = new Prisma.Decimal(leg.amount);
      if (amount.isZero()) continue;
      const account = accounts.get(leg.accountId)!;
      netByAsset.set(account.asset, (netByAsset.get(account.asset) ?? new Prisma.Decimal(0)).plus(amount));

      if (leg.bucket === Bucket.AVAILABLE) account.available = account.available.plus(amount);
      else account.locked = account.locked.plus(amount);

      entries.push({
        transactionId,
        accountId: account.id,
        bucket: leg.bucket,
        amount,
        balanceAfter: leg.bucket === Bucket.AVAILABLE ? account.available : account.locked,
        entryType: leg.entryType ?? input.entryType,
        referenceId: input.referenceId,
      });
    }

    for (const [asset, net] of netByAsset) {
      if (!net.isZero()) throw new Error(`Ledger transaction is unbalanced for ${asset}: ${net.toString()}`);
    }

    for (const account of accounts.values()) {
      if (account.userId !== null && (account.available.lt(0) || account.locked.lt(0))) {
        throw new InsufficientBalanceError(account.asset);
      }
    }

    if (entries.length === 0) return transactionId;

    // One statement for all touched accounts: every round trip counts on the matching path.
    const touched = [...new Set(entries.map((entry) => entry.accountId))];
    const values = Prisma.join(
      touched.map((id) => {
        const account = accounts.get(id)!;
        return Prisma.sql`(${id}::text, ${account.available}::numeric, ${account.locked}::numeric)`;
      }),
    );
    await tx.$executeRaw`
      UPDATE "Account" AS a
      SET available = v.available, locked = v.locked, version = a.version + 1
      FROM (VALUES ${values}) AS v(id, available, locked)
      WHERE a.id = v.id`;
    await tx.ledgerEntry.createMany({ data: entries });
    return transactionId;
  }

  /**
   * Returns the user's account for an asset, creating it on first use. Creation is
   * INSERT ... ON CONFLICT DO NOTHING, so concurrent first uses cannot collide.
   */
  async userAccountId(tx: Tx, userId: string, walletType: WalletType, asset: string): Promise<string> {
    const where = { userId_walletType_asset: { userId, walletType, asset } };
    const existing = await tx.account.findUnique({ where, select: { id: true } });
    if (existing) return existing.id;
    await tx.account.createMany({ data: [{ userId, walletType, asset }], skipDuplicates: true });
    return (await tx.account.findUniqueOrThrow({ where, select: { id: true } })).id;
  }

  /** Resolves several of a user's accounts in one query, creating only the ones that do not exist yet. */
  async userAccountIds(tx: Tx, userId: string, walletType: WalletType, assets: string[]): Promise<Map<string, string>> {
    const rows = await tx.account.findMany({
      where: { userId, walletType, asset: { in: assets } },
      select: { id: true, asset: true },
    });
    const ids = new Map(rows.map((row) => [row.asset, row.id]));
    for (const asset of assets) {
      if (!ids.has(asset)) ids.set(asset, await this.userAccountId(tx, userId, walletType, asset));
    }
    return ids;
  }

  async systemAccountId(tx: Tx, systemType: SystemAccountType, asset: string): Promise<string> {
    const cached = this.systemAccounts.get(`${systemType}:${asset}`);
    if (cached) return cached;
    // Not cached here: this row is only real once the surrounding transaction commits.
    await tx.account.createMany({ data: [{ systemType, asset }], skipDuplicates: true });
    const account = await tx.account.findUniqueOrThrow({
      where: { systemType_asset: { systemType, asset } },
      select: { id: true },
    });
    return account.id;
  }

  /** Credits virtual funds to a user from the MINT system account. */
  async deposit(tx: Tx, userId: string, walletType: WalletType, asset: string, amount: Amount, referenceId?: string) {
    const [userAccount, mint] = [
      await this.userAccountId(tx, userId, walletType, asset),
      await this.systemAccountId(tx, SystemAccountType.MINT, asset),
    ];
    const value = new Prisma.Decimal(amount);
    return this.post(tx, {
      entryType: LedgerEntryType.DEPOSIT,
      referenceId,
      legs: [
        { accountId: mint, bucket: Bucket.AVAILABLE, amount: value.negated() },
        { accountId: userAccount, bucket: Bucket.AVAILABLE, amount: value },
      ],
    });
  }

  /** Moves funds from AVAILABLE to LOCKED on one account. */
  lock(tx: Tx, accountId: string, amount: Amount, referenceId?: string) {
    const value = new Prisma.Decimal(amount);
    return this.post(tx, {
      entryType: LedgerEntryType.ORDER_LOCK,
      referenceId,
      legs: [
        { accountId, bucket: Bucket.AVAILABLE, amount: value.negated() },
        { accountId, bucket: Bucket.LOCKED, amount: value },
      ],
    });
  }

  /** Moves funds from LOCKED back to AVAILABLE on one account. */
  unlock(tx: Tx, accountId: string, amount: Amount, referenceId?: string) {
    const value = new Prisma.Decimal(amount);
    return this.post(tx, {
      entryType: LedgerEntryType.ORDER_UNLOCK,
      referenceId,
      legs: [
        { accountId, bucket: Bucket.LOCKED, amount: value.negated() },
        { accountId, bucket: Bucket.AVAILABLE, amount: value },
      ],
    });
  }

  /** Moves available funds between two accounts holding the same asset. */
  transfer(tx: Tx, fromAccountId: string, toAccountId: string, amount: Amount, referenceId?: string) {
    const value = new Prisma.Decimal(amount);
    return this.post(tx, {
      entryType: LedgerEntryType.TRANSFER,
      referenceId,
      legs: [
        { accountId: fromAccountId, bucket: Bucket.AVAILABLE, amount: value.negated() },
        { accountId: toAccountId, bucket: Bucket.AVAILABLE, amount: value },
      ],
    });
  }
}
