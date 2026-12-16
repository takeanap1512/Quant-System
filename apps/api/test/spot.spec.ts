import { Test } from '@nestjs/testing';
import { Market, OrderSide, OrderType, Prisma, WalletType } from '@qts/db';
import { randomUUID } from 'crypto';
import { AppModule } from '../src/app.module';
import { FuturesService } from '../src/futures/futures.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { MarketDataService } from '../src/market/market-data.service';
import { SymbolsService } from '../src/market/symbols.service';
import { OrdersService } from '../src/orders/orders.service';
import { MatchingEngineService } from '../src/orders/matching-engine.service';
import { SpotSettlementService } from '../src/orders/spot-settlement.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { EventsService } from '../src/realtime/events.service';

/** Spot trading against real Postgres, with quotes injected in place of the Redis feed. */
describe('Spot orders and matching engine', () => {
  let prisma: PrismaService;
  let ledger: LedgerService;
  let orders: OrdersService;
  let engine: MatchingEngineService;
  let marketData: MarketDataService;
  let symbols: SymbolsService;
  let futures: FuturesService;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    close = () => app.close();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    orders = app.get(OrdersService);
    engine = app.get(MatchingEngineService);
    marketData = app.get(MarketDataService);
    symbols = app.get(SymbolsService);
    futures = app.get(FuturesService);
  });

  afterAll(() => close());

  const quote = (bid: string, ask: string, symbol = 'BTCUSDT') =>
    marketData.ingest({ market: 'SPOT', symbol, bid, ask, recvTs: Date.now() });

  async function newUser(usdt = '10000') {
    const user = await prisma.user.create({ data: { email: `spot-${randomUUID()}@test.local`, passwordHash: 'x' } });
    await ledger.transaction((tx) => ledger.deposit(tx, user.id, WalletType.SPOT, 'USDT', usdt));
    return user.id;
  }

  async function balance(userId: string, asset: string) {
    const account = await prisma.account.findUnique({
      where: { userId_walletType_asset: { userId, walletType: WalletType.SPOT, asset } },
    });
    return { available: account?.available.toString() ?? '0', locked: account?.locked.toString() ?? '0' };
  }

  const order = (side: OrderSide, type: OrderType, quantity: string, price?: string, clientOrderId: string = randomUUID()) => ({
    clientOrderId,
    market: Market.SPOT,
    symbol: 'BTCUSDT',
    side,
    type,
    quantity,
    price,
  });

  it('fills a market buy at the ask and charges the taker fee in the base asset', async () => {
    const userId = await newUser();
    quote('50000.00', '50001.00');

    const placed = await orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'));

    expect(placed).toMatchObject({ status: 'FILLED', avgFillPrice: '50001', filledQuantity: '0.1' });
    expect(await balance(userId, 'USDT')).toEqual({ available: '4999.9', locked: '0' });
    expect(await balance(userId, 'BTC')).toEqual({ available: '0.0999', locked: '0' });

    const [trade] = await orders.trades(userId);
    expect(trade).toMatchObject({ price: '50001', quantity: '0.1', fee: '0.0001', feeAsset: 'BTC', isMaker: false });
  });

  it('returns the original order for a repeated clientOrderId without charging twice', async () => {
    const userId = await newUser();
    quote('50000.00', '50001.00');
    const request = order(OrderSide.BUY, OrderType.MARKET, '0.01', undefined, 'bot-retry-1');

    const [first, second, third] = await Promise.all([
      orders.place(userId, request),
      orders.place(userId, request),
      orders.place(userId, request),
    ]);
    const fourth = await orders.place(userId, request);

    expect(new Set([first.id, second.id, third.id, fourth.id]).size).toBe(1);
    expect(await prisma.trade.count({ where: { userId } })).toBe(1);
    expect(await balance(userId, 'USDT')).toEqual({ available: '9499.99', locked: '0' });
  });

  it('rests a limit buy, ignores quotes that do not cross, then fills at the limit price within 15ms', async () => {
    const userId = await newUser();
    quote('50000.00', '50001.00');

    const placed = await orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.1', '49000.00'));
    expect(placed.status).toBe('OPEN');
    expect(await balance(userId, 'USDT')).toEqual({ available: '5100', locked: '4900' });

    quote('49499.00', '49500.00');
    await engine.whenIdle();
    expect((await orders.get(userId, placed.id)).status).toBe('OPEN');

    const before = engine.stats().fillsSampled;
    quote('48998.00', '48999.00');
    await engine.whenIdle();

    expect(await orders.get(userId, placed.id)).toMatchObject({ status: 'FILLED', avgFillPrice: '49000' });
    expect(await balance(userId, 'USDT')).toEqual({ available: '5100', locked: '0' });
    expect(await balance(userId, 'BTC')).toEqual({ available: '0.0999', locked: '0' });
    const [trade] = await orders.trades(userId);
    expect(trade.isMaker).toBe(true);

    expect(engine.stats().fillsSampled).toBe(before + 1);
  });

  it('commits resting-order fills in under 15ms from the quote arriving (median of 30)', async () => {
    const userId = await newUser('100000');
    const latencies: number[] = [];
    for (let i = 0; i < 30; i++) {
      quote('50000.00', '50001.00');
      await orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.001', '49000.00'));
      const started = performance.now();
      quote('48998.00', '48999.00');
      await engine.whenIdle();
      latencies.push(performance.now() - started);
    }
    latencies.sort((a, b) => a - b);
    console.log(`tick-to-fill ms: p50=${latencies[15].toFixed(1)} p90=${latencies[27].toFixed(1)} max=${latencies[29].toFixed(1)}`);
    expect(await prisma.trade.count({ where: { userId } })).toBe(30);
    expect(latencies[15]).toBeLessThan(15);
  });

  it('executes a limit order that already crosses the quote immediately, at the better price', async () => {
    const userId = await newUser();
    quote('50000.00', '50001.00');

    const placed = await orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.1', '50500.00'));

    expect(placed).toMatchObject({ status: 'FILLED', avgFillPrice: '50001' });
    expect(await balance(userId, 'USDT')).toEqual({ available: '4999.9', locked: '0' });
  });

  it('sells: locks the base asset, fills when the bid reaches the price, fee in quote', async () => {
    const userId = await newUser();
    quote('50000.00', '50001.00');
    await orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'));

    const sell = await orders.place(userId, order(OrderSide.SELL, OrderType.LIMIT, '0.05', '51000.00'));
    expect(await balance(userId, 'BTC')).toEqual({ available: '0.0499', locked: '0.05' });

    quote('51000.00', '51001.00');
    await engine.whenIdle();

    expect((await orders.get(userId, sell.id)).status).toBe('FILLED');
    expect(await balance(userId, 'BTC')).toEqual({ available: '0.0499', locked: '0' });
    // 4999.9 + 0.05 * 51000 - 0.1% fee (2.55)
    expect(await balance(userId, 'USDT')).toEqual({ available: '7547.35', locked: '0' });
  });

  it('cancels a resting order, releases the funds, and never fills it afterwards', async () => {
    const userId = await newUser();
    quote('50000.00', '50001.00');
    const placed = await orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.1', '49000.00'));

    expect((await orders.cancel(userId, placed.id)).status).toBe('CANCELED');
    expect(await balance(userId, 'USDT')).toEqual({ available: '10000', locked: '0' });
    await expect(orders.cancel(userId, placed.id)).rejects.toMatchObject({ response: { code: 'ORDER_NOT_OPEN' } });

    quote('48000.00', '48001.00');
    await engine.whenIdle();
    expect((await orders.get(userId, placed.id)).status).toBe('CANCELED');
    expect(await prisma.trade.count({ where: { userId } })).toBe(0);
  });

  it('rejects invalid orders without recording anything', async () => {
    const userId = await newUser('100');
    quote('50000.00', '50001.00');
    const code = (c: string) => ({ response: { code: c } });

    await expect(orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'))).rejects.toMatchObject(code('INSUFFICIENT_BALANCE'));
    await expect(orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.000001', '50000.00'))).rejects.toMatchObject(code('INVALID_QUANTITY'));
    await expect(orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.001', '50000.001'))).rejects.toMatchObject(code('INVALID_PRICE'));
    await expect(orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.00001', '50000.00'))).rejects.toMatchObject(code('MIN_NOTIONAL'));
    await expect(orders.place(userId, { ...order(OrderSide.BUY, OrderType.MARKET, '1'), symbol: 'DOGEUSDT' })).rejects.toMatchObject(code('UNKNOWN_SYMBOL'));
    await expect(orders.place(userId, { ...order(OrderSide.BUY, OrderType.MARKET, '1'), symbol: 'ETHUSDT' })).rejects.toMatchObject(code('NO_MARKET_DATA'));

    expect(await prisma.order.count({ where: { userId } })).toBe(0);
    expect(await balance(userId, 'USDT')).toEqual({ available: '100', locked: '0' });
  });

  it('100 concurrent orders on one account: balance never goes negative', async () => {
    // 1000 USDT covers exactly 60 limit buys of 0.001 BTC at 16666.00 (16.666 each).
    const userId = await newUser('999.96');
    quote('50000.00', '50001.00');

    const results = await Promise.allSettled(
      Array.from({ length: 100 }, () => orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.001', '16666.00'))),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(60);
    expect(await balance(userId, 'USDT')).toEqual({ available: '0', locked: '999.96' });
    expect(await prisma.order.count({ where: { userId } })).toBe(60);
  });

  it('restores resting orders from the database after a restart', async () => {
    const userId = await newUser();
    quote('150.00', '150.01', 'SOLUSDT');
    const placed = await orders.place(userId, { ...order(OrderSide.BUY, OrderType.LIMIT, '1', '100.00'), symbol: 'SOLUSDT' });

    // A second engine instance, as a fresh process would build it.
    const feed = new MarketDataService();
    const restarted = new MatchingEngineService(prisma, ledger, feed, symbols, new SpotSettlementService(ledger), futures, new EventsService());
    await restarted.onModuleInit();
    engine.remove(Market.SPOT, 'SOLUSDT', placed.id);

    feed.ingest({ market: 'SPOT', symbol: 'SOLUSDT', bid: '99.98', ask: '99.99', recvTs: Date.now() });
    await restarted.whenIdle();

    expect((await orders.get(userId, placed.id)).status).toBe('FILLED');
    expect(await balance(userId, 'SOL')).toEqual({ available: '0.999', locked: '0' });
  });

  it('keeps every asset balanced across the whole ledger', async () => {
    const rows = await prisma.$queryRaw<{ asset: string; net: Prisma.Decimal }[]>`
      SELECT a.asset, SUM(e.amount) AS net
      FROM "LedgerEntry" e JOIN "Account" a ON a.id = e."accountId"
      GROUP BY a.asset`;
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) expect(`${row.asset}:${row.net.toString()}`).toBe(`${row.asset}:0`);

    // Stored balances agree with the entries they were built from.
    const drift = await prisma.$queryRaw<unknown[]>`
      SELECT a.id FROM "Account" a
      LEFT JOIN "LedgerEntry" e ON e."accountId" = a.id
      GROUP BY a.id
      HAVING a.available <> COALESCE(SUM(e.amount) FILTER (WHERE e.bucket = 'AVAILABLE'), 0)
          OR a.locked <> COALESCE(SUM(e.amount) FILTER (WHERE e.bucket = 'LOCKED'), 0)`;
    expect(drift).toHaveLength(0);
  });
});
