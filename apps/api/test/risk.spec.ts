import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Market, OrderSide, OrderType, Prisma, WalletType } from '@qts/db';
import { randomUUID } from 'crypto';
import { AppModule } from '../src/app.module';
import { FuturesService } from '../src/futures/futures.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { MarketDataService } from '../src/market/market-data.service';
import { MatchingEngineService } from '../src/orders/matching-engine.service';
import { OrdersService } from '../src/orders/orders.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { FundingService } from '../src/risk/funding.service';
import { LeaderboardService } from '../src/risk/leaderboard.service';
import { LiquidationService } from '../src/risk/liquidation.service';
import { ReconciliationService } from '../src/risk/reconciliation.service';

describe('Liquidation, funding, reconciliation and leaderboard', () => {
  let prisma: PrismaService;
  let ledger: LedgerService;
  let orders: OrdersService;
  let futures: FuturesService;
  let engine: MatchingEngineService;
  let marketData: MarketDataService;
  let liquidation: LiquidationService;
  let funding: FundingService;
  let reconciliation: ReconciliationService;
  let leaderboard: LeaderboardService;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    close = () => app.close();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    orders = app.get(OrdersService);
    futures = app.get(FuturesService);
    engine = app.get(MatchingEngineService);
    marketData = app.get(MarketDataService);
    liquidation = app.get(LiquidationService);
    funding = app.get(FundingService);
    reconciliation = app.get(ReconciliationService);
    leaderboard = app.get(LeaderboardService);
  });

  afterAll(() => close());

  const quote = (bid: string, ask: string, market: 'SPOT' | 'FUTURES' = 'FUTURES') =>
    marketData.ingest({ market, symbol: 'BTCUSDT', bid, ask, recvTs: Date.now() });

  async function mark(markPrice: string, fundingRate = '0.0001', nextFundingTime = 0) {
    marketData.ingestMark({ symbol: 'BTCUSDT', markPrice, fundingRate, nextFundingTime, recvTs: Date.now() });
    await liquidation.whenIdle();
    await funding.whenIdle();
  }

  async function newUser(futuresUsdt = '5000', spotUsdt = '0') {
    const user = await prisma.user.create({ data: { email: `risk-${randomUUID()}@test.local`, passwordHash: 'x' } });
    await ledger.transaction(async (tx) => {
      await ledger.deposit(tx, user.id, WalletType.FUTURES, 'USDT', futuresUsdt);
      if (spotUsdt !== '0') await ledger.deposit(tx, user.id, WalletType.SPOT, 'USDT', spotUsdt);
    });
    return user.id;
  }

  async function wallet(userId: string) {
    const account = await prisma.account.findUniqueOrThrow({
      where: { userId_walletType_asset: { userId, walletType: WalletType.FUTURES, asset: 'USDT' } },
    });
    return { available: account.available.toString(), locked: account.locked.toString() };
  }

  const position = async (userId: string) => (await futures.positions(userId)).find((p) => p.symbol === 'BTCUSDT')!;

  const order = (market: Market, side: OrderSide, type: OrderType, quantity: string, extra: { price?: string; reduceOnly?: boolean } = {}) => ({
    clientOrderId: randomUUID(),
    market,
    symbol: 'BTCUSDT',
    side,
    type,
    quantity,
    ...extra,
  });
  const fut = (side: OrderSide, type: OrderType, quantity: string, extra = {}) => order(Market.FUTURES, side, type, quantity, extra);

  it('liquidates a long once the mark price reaches its liquidation price, not before', async () => {
    const userId = await newUser();
    quote('49999.9', '50000.0');
    await mark('50000');
    await orders.place(userId, fut(OrderSide.BUY, OrderType.MARKET, '0.1'));
    const resting = await orders.place(userId, fut(OrderSide.BUY, OrderType.LIMIT, '0.1', { price: '44000.0' }));
    expect((await position(userId)).liquidationPrice).toBe('45226.1306532663');
    expect(await wallet(userId)).toEqual({ available: '4056.62', locked: '940.88' });

    await mark('45300');
    expect((await position(userId)).quantity).toBe('0.1');

    await mark('45226');
    expect(await position(userId)).toMatchObject({ quantity: '0', margin: '0', liquidationPrice: null, realizedPnl: '-500' });
    // The margin is gone; the order reservation came back.
    expect(await wallet(userId)).toEqual({ available: '4497.5', locked: '0' });
    expect(await orders.get(userId, resting.id)).toMatchObject({ status: 'CANCELED', rejectReason: 'Position liquidated' });

    const record = await prisma.liquidation.findFirstOrThrow({ where: { userId } });
    // Loss at mark: (45226 - 50000) * 0.1 = 477.4; the remaining 22.6 of margin goes to insurance.
    expect({ lost: record.marginLost.toString(), insurance: record.toInsurance.toString() }).toEqual({ lost: '500', insurance: '22.6' });

    // The cancelled order is gone from the engine too.
    quote('43999.0', '43999.5');
    await engine.whenIdle();
    expect((await position(userId)).quantity).toBe('0');
  });

  it('liquidates a short when the mark rises, capping the loss at the margin on a price gap', async () => {
    const userId = await newUser();
    quote('50000.0', '50000.1');
    await mark('50000');
    await orders.place(userId, fut(OrderSide.SELL, OrderType.MARKET, '0.1'));
    expect((await position(userId)).liquidationPrice).toBe('54726.368159204');

    await mark('60000');

    expect((await position(userId)).quantity).toBe('0');
    expect(await wallet(userId)).toEqual({ available: '4497.5', locked: '0' });
    const record = await prisma.liquidation.findFirstOrThrow({ where: { userId } });
    expect(record.toInsurance.toString()).toBe('0');
  });

  it('charges funding to longs from margin and pays shorts, exactly once per interval', async () => {
    const longUser = await newUser();
    const shortUser = await newUser();
    quote('50000.0', '50000.0');
    await mark('50000');
    await orders.place(longUser, fut(OrderSide.BUY, OrderType.MARKET, '0.1'));
    await orders.place(shortUser, fut(OrderSide.SELL, OrderType.MARKET, '0.1'));

    const interval = Math.floor(Date.now() / 1000) * 1000 + 3_600_000;
    await mark('50000', '0.0001', interval);
    expect(await prisma.fundingPayment.count({ where: { userId: longUser } })).toBe(0);

    // The next funding time rolling forward means the interval above just ended.
    await mark('50000', '0.0002', interval + 28_800_000);

    // 0.1 BTC * 50000 * 0.01% = 0.5 USDT
    expect(await wallet(longUser)).toEqual({ available: '4497.5', locked: '499.5' });
    expect(await position(longUser)).toMatchObject({ margin: '499.5', liquidationPrice: '45231.1557788945' });
    expect(await wallet(shortUser)).toEqual({ available: '4498', locked: '500' });
    const payments = await prisma.fundingPayment.findMany({ where: { userId: { in: [longUser, shortUser] } } });
    expect(payments.map((p) => p.amount.toString()).sort()).toEqual(['-0.5', '0.5']);

    // Replaying the same interval changes nothing.
    await funding.settle('BTCUSDT', new Date(interval), new Prisma.Decimal('0.0001'), new Prisma.Decimal(50000));
    expect(await wallet(longUser)).toEqual({ available: '4497.5', locked: '499.5' });
    expect(await prisma.fundingPayment.count({ where: { userId: { in: [longUser, shortUser] } } })).toBe(2);
  });

  it('ranks traders by realized and unrealized PnL', async () => {
    const winner = await newUser();
    const loser = await newUser();
    quote('50000.0', '50000.0');
    await mark('50000');
    await orders.place(winner, fut(OrderSide.BUY, OrderType.MARKET, '0.1'));
    await orders.place(loser, fut(OrderSide.SELL, OrderType.MARKET, '0.1'));
    quote('51000.0', '51000.0');
    await mark('51000');
    await orders.place(winner, fut(OrderSide.SELL, OrderType.MARKET, '0.1', { reduceOnly: true }));

    const rows = await leaderboard.compute();

    // Winner: +100 realized, fees 2.5 + 2.55. Loser: -100 unrealized, fee 2.5.
    const winnerRow = rows.find((r) => r.equity === '5094.95' && r.pnl === '94.95')!;
    const loserRow = rows.find((r) => r.equity === '4897.50' && r.pnl === '-102.50')!;
    expect(winnerRow).toMatchObject({ pnlPercent: '1.90', trader: expect.stringMatching(/^ri\*\*\*@test\.local$/) });
    expect(loserRow.rank).toBeGreaterThan(winnerRow.rank);
    expect(rows.map((r) => r.rank)).toEqual(rows.map((_, i) => i + 1));
  });

  it('reconciliation passes on honest books and catches a tampered balance', async () => {
    expect(await reconciliation.run()).toMatchObject({ ok: true, problems: [] });

    const userId = await newUser();
    await prisma.$executeRaw`UPDATE "Account" SET available = available + 1 WHERE "userId" = ${userId} AND "walletType" = 'FUTURES'`;
    const report = await reconciliation.run();
    expect(report.ok).toBe(false);
    expect(report.problems.join('\n')).toMatch(/balance differs from its ledger entries/);

    await prisma.$executeRaw`UPDATE "Account" SET available = available - 1 WHERE "userId" = ${userId} AND "walletType" = 'FUTURES'`;
    expect((await reconciliation.run()).ok).toBe(true);
  });

  it('books still reconcile after a storm of random orders, cancels, price moves, liquidations and funding', async () => {
    const operations = Number(process.env.RANDOM_OPS ?? 1500);
    // Deterministic pseudo-random sequence so a failure can be replayed.
    let seed = 20261201;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];

    const users = await Promise.all(Array.from({ length: 6 }, () => newUser('3000', '3000')));
    const open: { userId: string; id: string }[] = [];
    let price = 50_000;
    let fundingTime = Math.floor(Date.now() / 1000) * 1000 + 7_200_000;
    const outcomes = { placed: 0, rejected: 0, canceled: 0 };

    const publish = async () => {
      const bid = price.toFixed(1);
      const ask = (price + 0.1).toFixed(1);
      quote(bid, ask, 'SPOT');
      quote(bid, ask, 'FUTURES');
      await mark(bid, '0.0003', fundingTime);
      await engine.whenIdle();
    };
    await publish();

    const act = async () => {
      const userId = pick(users);
      const roll = random();
      try {
        if (roll < 0.1 && open.length > 0) {
          const target = open.splice(Math.floor(random() * open.length), 1)[0];
          await orders.cancel(target.userId, target.id);
          outcomes.canceled++;
          return;
        }
        const market = pick([Market.SPOT, Market.FUTURES]);
        const side = pick([OrderSide.BUY, OrderSide.SELL]);
        const quantity = (0.001 + Math.floor(random() * 30) / 1000).toFixed(3);
        const isLimit = random() < 0.5;
        const limitPrice = (price * (0.97 + random() * 0.06)).toFixed(1);
        const placed = await orders.place(
          userId,
          order(market, side, isLimit ? OrderType.LIMIT : OrderType.MARKET, quantity, {
            ...(isLimit ? { price: limitPrice } : {}),
            ...(market === Market.FUTURES && random() < 0.15 ? { reduceOnly: true } : {}),
          }),
        );
        outcomes.placed++;
        if (placed.status === 'OPEN') open.push({ userId, id: placed.id });
      } catch (error) {
        // Business rejections (insufficient balance, reduce-only, already filled) are expected.
        if (!(error instanceof HttpException)) throw error;
        outcomes.rejected++;
      }
    };

    for (let done = 0; done < operations; ) {
      const burst = 1 + Math.floor(random() * 6);
      await Promise.all(Array.from({ length: burst }, act));
      done += burst;
      if (random() < 0.5) {
        // Mostly a gentle walk, sometimes a violent move that liquidates leveraged positions.
        price = Math.max(20_000, price * (random() < 0.04 ? 0.85 + random() * 0.3 : 0.995 + random() * 0.01));
        if (random() < 0.05) fundingTime += 28_800_000;
        await publish();
      }
    }
    await publish();
    await liquidation.whenIdle();
    await funding.whenIdle();
    await engine.whenIdle();

    const liquidations = await prisma.liquidation.count({ where: { userId: { in: users } } });
    const fundings = await prisma.fundingPayment.count({ where: { userId: { in: users } } });
    const trades = await prisma.trade.count({ where: { userId: { in: users } } });
    console.log(`random storm: ${JSON.stringify({ operations, ...outcomes, trades, liquidations, fundings })}`);

    expect(trades).toBeGreaterThan(operations / 10);
    const report = await reconciliation.run();
    expect(report.problems).toEqual([]);
  }, 1_800_000);
});
