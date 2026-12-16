import { Bucket, LedgerEntryType, Prisma, WalletType } from '@qts/db';
import { randomUUID } from 'crypto';
import { InsufficientBalanceError, LedgerService } from '../src/ledger/ledger.service';
import { PrismaService } from '../src/prisma/prisma.service';

/** Integration tests against the real Postgres from infra/docker-compose.yml. */
describe('LedgerService', () => {
  const prisma = new PrismaService();
  const ledger = new LedgerService(prisma);

  beforeAll(() => prisma.$connect());
  afterAll(() => prisma.$disconnect());

  async function createFundedUser(usdt: string) {
    const user = await prisma.user.create({
      data: { email: `ledger-${randomUUID()}@test.local`, passwordHash: 'x' },
    });
    const accountId = await ledger.transaction(async (tx) => {
      await ledger.deposit(tx, user.id, WalletType.SPOT, 'USDT', usdt);
      return ledger.userAccountId(tx, user.id, WalletType.SPOT, 'USDT');
    });
    return { user, accountId };
  }

  async function assetNetIsZero(asset: string) {
    const [row] = await prisma.$queryRaw<{ net: Prisma.Decimal | null }[]>`
      SELECT SUM(e.amount) AS net
      FROM "LedgerEntry" e JOIN "Account" a ON a.id = e."accountId"
      WHERE a.asset = ${asset}`;
    return new Prisma.Decimal(row.net ?? 0).isZero();
  }

  it('100 concurrent locks never overdraw the account and keep the ledger balanced', async () => {
    // Funds cover exactly 60 of the 100 requests.
    const { accountId } = await createFundedUser('600');

    const results = await Promise.allSettled(
      Array.from({ length: 100 }, (_, i) =>
        ledger.transaction((tx) => ledger.lock(tx, accountId, '10', `order-${i}`)),
      ),
    );

    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(succeeded).toBe(60);
    expect(rejected).toHaveLength(40);
    for (const failure of rejected) expect(failure.reason).toBeInstanceOf(InsufficientBalanceError);

    const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.available.toString()).toBe('0');
    expect(account.locked.toString()).toBe('600');
    expect(account.version).toBe(61);
    expect(await assetNetIsZero('USDT')).toBe(true);
  });

  it('account balances always equal the sum of their ledger entries', async () => {
    const { accountId } = await createFundedUser('1000');
    await ledger.transaction((tx) => ledger.lock(tx, accountId, '250.5'));
    await ledger.transaction((tx) => ledger.unlock(tx, accountId, '50.25'));

    const sums = await prisma.ledgerEntry.groupBy({
      by: ['bucket'],
      where: { accountId },
      _sum: { amount: true },
    });
    const byBucket = Object.fromEntries(sums.map((s) => [s.bucket, s._sum.amount!.toString()]));
    const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });

    expect(byBucket[Bucket.AVAILABLE]).toBe(account.available.toString());
    expect(byBucket[Bucket.LOCKED]).toBe(account.locked.toString());
    expect(account.available.toString()).toBe('799.75');
    expect(account.locked.toString()).toBe('200.25');
  });

  it('opposing concurrent transfers between two accounts do not deadlock', async () => {
    const a = await createFundedUser('500');
    const b = await createFundedUser('500');

    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        ledger.transaction((tx) =>
          i % 2 === 0
            ? ledger.transfer(tx, a.accountId, b.accountId, '1')
            : ledger.transfer(tx, b.accountId, a.accountId, '1'),
        ),
      ),
    );

    const [accountA, accountB] = await Promise.all([
      prisma.account.findUniqueOrThrow({ where: { id: a.accountId } }),
      prisma.account.findUniqueOrThrow({ where: { id: b.accountId } }),
    ]);
    expect(accountA.available.toString()).toBe('500');
    expect(accountB.available.toString()).toBe('500');
  });

  it('rejects an unbalanced transaction and writes nothing', async () => {
    const { accountId } = await createFundedUser('100');
    const before = await prisma.ledgerEntry.count({ where: { accountId } });

    await expect(
      ledger.transaction((tx) =>
        ledger.post(tx, {
          entryType: LedgerEntryType.TRANSFER,
          legs: [{ accountId, bucket: Bucket.AVAILABLE, amount: '5' }],
        }),
      ),
    ).rejects.toThrow(/unbalanced/);

    expect(await prisma.ledgerEntry.count({ where: { accountId } })).toBe(before);
  });

  it('ledger entries cannot be updated or deleted', async () => {
    const { accountId } = await createFundedUser('100');
    const entry = await prisma.ledgerEntry.findFirstOrThrow({ where: { accountId } });

    await expect(
      prisma.ledgerEntry.update({ where: { id: entry.id }, data: { amount: 1 } }),
    ).rejects.toThrow(/immutable/);
    await expect(prisma.ledgerEntry.delete({ where: { id: entry.id } })).rejects.toThrow(/immutable/);
  });
});
