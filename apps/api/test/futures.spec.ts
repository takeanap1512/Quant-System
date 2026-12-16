import { Test } from '@nestjs/testing';
import { Market, OrderSide, OrderType, Prisma, WalletType } from '@qts/db';
import { randomUUID } from 'crypto';
import { AppModule } from '../src/app.module';
import { applyFill, liquidationPrice, PositionState } from '../src/futures/futures.math';
import { FuturesService } from '../src/futures/futures.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { MarketDataService } from '../src/market/market-data.service';
import { MatchingEngineService } from '../src/orders/matching-engine.service';
import { OrdersService } from '../src/orders/orders.service';
import { PrismaService } from '../src/prisma/prisma.service';

const d = (value: string | number) => new Prisma.Decimal(value);
const flat = (leverage = 10): PositionState => ({ quantity: d(0), entryPrice: d(0), margin: d(0), leverage });
const rates = { feeRate: d('0.0005'), maintenanceMarginRate: d('0.005') };

describe('futures position math', () => {
  it.each([
    // [name, start, delta, price, expected]
    ['opens a long', flat(), '0.1', '50000', { quantity: '0.1', entry: '50000', margin: '500', released: '0', added: '500', pnl: '0', fee: '2.5' }],
    ['opens a short', flat(), '-0.1', '50000', { quantity: '-0.1', entry: '50000', margin: '500', released: '0', added: '500', pnl: '0', fee: '2.5' }],
    [
      'adds to a long at a higher price',
      { quantity: d('0.1'), entryPrice: d(50000), margin: d(500), leverage: 10 },
      '0.1',
      '52000',
      { quantity: '0.2', entry: '51000', margin: '1020', released: '0', added: '520', pnl: '0', fee: '2.6' },
    ],
    [
      'partially closes a long in profit',
      { quantity: d('0.2'), entryPrice: d(51000), margin: d(1020), leverage: 10 },
      '-0.05',
      '53000',
      { quantity: '0.15', entry: '51000', margin: '765', released: '255', added: '0', pnl: '100', fee: '1.325' },
    ],
    [
      'flips a long into a short',
      { quantity: d('0.15'), entryPrice: d(51000), margin: d(765), leverage: 10 },
      '-0.25',
      '50000',
      { quantity: '-0.1', entry: '50000', margin: '500', released: '765', added: '500', pnl: '-150', fee: '6.25' },
    ],
    [
      'closes a short in profit',
      { quantity: d('-0.1'), entryPrice: d(50000), margin: d(500), leverage: 10 },
      '0.1',
      '49000',
      { quantity: '0', entry: '0', margin: '0', released: '500', added: '0', pnl: '100', fee: '2.45' },
    ],
    [
      'caps the loss at the position margin when price gaps through liquidation',
      { quantity: d('0.1'), entryPrice: d(50000), margin: d(250), leverage: 20 },
      '-0.1',
      '40000',
      { quantity: '0', entry: '0', margin: '0', released: '250', added: '0', pnl: '-250', fee: '0' },
    ],
  ] as const)('%s', (_name, start, delta, price, expected) => {
    const result = applyFill(start, { delta: d(delta), price: d(price), ...rates });
    expect({
      quantity: result.position.quantity.toString(),
      entry: result.position.entryPrice.toString(),
      margin: result.position.margin.toString(),
      released: result.marginReleased.toString(),
      added: result.marginAdded.toString(),
      pnl: result.realizedPnl.toString(),
      fee: result.fee.toString(),
    }).toEqual(expected);
  });

  it('puts the liquidation price where margin plus PnL equals maintenance margin', () => {
    const long = { quantity: d('0.1'), entryPrice: d(50000), margin: d(500), leverage: 10 };
    const short = { ...long, quantity: d('-0.1') };
    const longLiq = liquidationPrice(long, rates.maintenanceMarginRate)!;
    const shortLiq = liquidationPrice(short, rates.maintenanceMarginRate)!;

    expect(longLiq.toString()).toBe('45226.1306532663');
    expect(shortLiq.toString()).toBe('54726.368159204');
    for (const [position, price] of [[long, longLiq], [short, shortLiq]] as const) {
      const equity = position.margin.plus(price.minus(position.entryPrice).mul(position.quantity));
      const maintenance = price.mul(position.quantity.abs()).mul(rates.maintenanceMarginRate);
      expect(equity.minus(maintenance).abs().lt('0.000001')).toBe(true);
    }
    expect(liquidationPrice(flat(), rates.maintenanceMarginRate)).toBeNull();
  });
});

/** Futures trading against real Postgres, with quotes injected in place of the Redis feed. */
describe('Futures orders and positions', () => {
  let prisma: PrismaService;
  let ledger: LedgerService;
  let orders: OrdersService;
  let futures: FuturesService;
  let engine: MatchingEngineService;
  let marketData: MarketDataService;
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
  });

  afterAll(() => close());

  const quote = (bid: string, ask: string, symbol = 'BTCUSDT') =>
    marketData.ingest({ market: 'FUTURES', symbol, bid, ask, recvTs: Date.now() });

  async function newUser(usdt = '5000') {
    const user = await prisma.user.create({ data: { email: `fut-${randomUUID()}@test.local`, passwordHash: 'x' } });
    await ledger.transaction((tx) => ledger.deposit(tx, user.id, WalletType.FUTURES, 'USDT', usdt));
    return user.id;
  }

  async function wallet(userId: string) {
    const account = await prisma.account.findUniqueOrThrow({
      where: { userId_walletType_asset: { userId, walletType: WalletType.FUTURES, asset: 'USDT' } },
    });
    return { available: account.available.toString(), locked: account.locked.toString() };
  }

  async function position(userId: string, symbol = 'BTCUSDT') {
    const row = (await futures.positions(userId)).find((p) => p.symbol === symbol)!;
    return { quantity: row.quantity, entryPrice: row.entryPrice, margin: row.margin, liquidationPrice: row.liquidationPrice };
  }

  const order = (side: OrderSide, type: OrderType, quantity: string, extra: { price?: string; reduceOnly?: boolean } = {}) => ({
    clientOrderId: randomUUID(),
    market: Market.FUTURES,
    symbol: 'BTCUSDT',
    side,
    type,
    quantity,
    ...extra,
  });
  const code = (c: string) => ({ response: { code: c } });

  it('walks a position through open, add, reduce, flip and close with exact balances', async () => {
    const userId = await newUser();

    quote('49999.9', '50000.0');
    await orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'));
    expect(await wallet(userId)).toEqual({ available: '4497.5', locked: '500' });
    expect(await position(userId)).toEqual({ quantity: '0.1', entryPrice: '50000', margin: '500', liquidationPrice: '45226.1306532663' });

    quote('51999.9', '52000.0');
    await orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'));
    expect(await wallet(userId)).toEqual({ available: '3974.9', locked: '1020' });
    expect(await position(userId)).toMatchObject({ quantity: '0.2', entryPrice: '51000', margin: '1020' });

    quote('53000.0', '53000.1');
    await orders.place(userId, order(OrderSide.SELL, OrderType.MARKET, '0.05'));
    expect(await wallet(userId)).toEqual({ available: '4328.575', locked: '765' });
    expect(await position(userId)).toMatchObject({ quantity: '0.15', entryPrice: '51000', margin: '765' });

    quote('50000.0', '50000.1');
    await orders.place(userId, order(OrderSide.SELL, OrderType.MARKET, '0.25'));
    expect(await wallet(userId)).toEqual({ available: '4437.325', locked: '500' });
    expect(await position(userId)).toEqual({ quantity: '-0.1', entryPrice: '50000', margin: '500', liquidationPrice: '54726.368159204' });

    quote('48999.9', '49000.0');
    await orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1', { reduceOnly: true }));
    expect(await wallet(userId)).toEqual({ available: '5034.875', locked: '0' });
    expect(await position(userId)).toEqual({ quantity: '0', entryPrice: '0', margin: '0', liquidationPrice: null });

    const [row] = await futures.positions(userId);
    expect(row.realizedPnl).toBe('50');
    const trades = await orders.trades(userId);
    expect(trades.map((t) => t.realizedPnl).reverse()).toEqual(['0', '0', '100', '-150', '100']);
  });

  it('rests a limit order with margin and fee reserved, then fills it as maker', async () => {
    const userId = await newUser();
    quote('49999.9', '50000.0');

    const placed = await orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.1', { price: '48000.0' }));
    expect(placed.status).toBe('OPEN');
    // 4800 / 10 margin + 4800 * 0.02% maker fee
    expect(await wallet(userId)).toEqual({ available: '4519.04', locked: '480.96' });

    quote('47999.0', '47999.5');
    await engine.whenIdle();

    expect((await orders.get(userId, placed.id)).status).toBe('FILLED');
    expect(await wallet(userId)).toEqual({ available: '4519.04', locked: '480' });
    expect(await position(userId)).toMatchObject({ quantity: '0.1', entryPrice: '48000', margin: '480' });
    expect((await orders.trades(userId))[0]).toMatchObject({ isMaker: true, fee: '0.96' });
  });

  it('cancelling a resting futures order returns the reservation', async () => {
    const userId = await newUser();
    quote('49999.9', '50000.0');
    const placed = await orders.place(userId, order(OrderSide.SELL, OrderType.LIMIT, '0.1', { price: '52000.0' }));
    expect((await wallet(userId)).locked).toBe('521.04');

    await orders.cancel(userId, placed.id);
    expect(await wallet(userId)).toEqual({ available: '5000', locked: '0' });
  });

  it('enforces reduce-only at placement and again at fill time', async () => {
    const userId = await newUser();
    quote('49999.9', '50000.0');

    await expect(orders.place(userId, order(OrderSide.SELL, OrderType.MARKET, '0.1', { reduceOnly: true }))).rejects.toMatchObject(code('REDUCE_ONLY_REJECTED'));
    await expect(orders.place(userId, order(OrderSide.SELL, OrderType.LIMIT, '0.1', { price: '52000.0', reduceOnly: true }))).rejects.toMatchObject(code('REDUCE_ONLY_REJECTED'));

    await orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'));
    await expect(orders.place(userId, order(OrderSide.SELL, OrderType.MARKET, '0.2', { reduceOnly: true }))).rejects.toMatchObject(code('REDUCE_ONLY_REJECTED'));

    // A take-profit rests with nothing reserved; the position is then closed by other means.
    const takeProfit = await orders.place(userId, order(OrderSide.SELL, OrderType.LIMIT, '0.1', { price: '52000.0', reduceOnly: true }));
    expect((await wallet(userId)).locked).toBe('500');
    await orders.place(userId, order(OrderSide.SELL, OrderType.MARKET, '0.1'));
    expect((await position(userId)).quantity).toBe('0');

    quote('52000.0', '52000.1');
    await engine.whenIdle();

    expect(await orders.get(userId, takeProfit.id)).toMatchObject({ status: 'CANCELED', rejectReason: expect.stringContaining('Reduce-only') });
    expect((await position(userId)).quantity).toBe('0');
    expect((await wallet(userId)).locked).toBe('0');
  });

  it('changes leverage only while flat with no working orders', async () => {
    const userId = await newUser();
    quote('49999.9', '50000.0');

    await expect(futures.setLeverage(userId, 'BTCUSDT', 21)).rejects.toMatchObject(code('INVALID_LEVERAGE'));
    expect(await futures.setLeverage(userId, 'btcusdt', 20)).toEqual({ symbol: 'BTCUSDT', leverage: 20 });

    await orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'));
    expect(await wallet(userId)).toEqual({ available: '4747.5', locked: '250' });
    await expect(futures.setLeverage(userId, 'BTCUSDT', 5)).rejects.toMatchObject(code('POSITION_OPEN'));

    await orders.place(userId, order(OrderSide.SELL, OrderType.MARKET, '0.1'));
    const resting = await orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.1', { price: '40000.0' }));
    await expect(futures.setLeverage(userId, 'BTCUSDT', 5)).rejects.toMatchObject(code('ORDERS_OPEN'));
    await orders.cancel(userId, resting.id);
    expect((await futures.setLeverage(userId, 'BTCUSDT', 5)).leverage).toBe(5);
  });

  it('rejects an order the wallet cannot margin and leaves no trace', async () => {
    const userId = await newUser('100');
    quote('49999.9', '50000.0');

    await expect(orders.place(userId, order(OrderSide.BUY, OrderType.MARKET, '0.1'))).rejects.toMatchObject(code('INSUFFICIENT_BALANCE'));
    await expect(orders.place(userId, order(OrderSide.BUY, OrderType.LIMIT, '0.1', { price: '48000.0' }))).rejects.toMatchObject(code('INSUFFICIENT_BALANCE'));

    expect(await prisma.order.count({ where: { userId } })).toBe(0);
    expect(await wallet(userId)).toEqual({ available: '100', locked: '0' });
    expect(await futures.positions(userId)).toEqual([]);
  });

  it('20 concurrent fills on one position stay consistent', async () => {
    const userId = await newUser('100000');
    quote('49999.9', '50000.0');

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        orders.place(userId, order(i % 4 === 3 ? OrderSide.SELL : OrderSide.BUY, OrderType.MARKET, '0.01')),
      ),
    );

    // 15 buys at 50000.0 and 5 sells at 49999.9 in some order: always net long 0.10.
    const current = await position(userId);
    const state = await wallet(userId);
    expect(current.quantity).toBe('0.1');
    expect(state.locked).toBe(current.margin);
  });

  it('locked futures balance always equals position margin plus open order reservations', async () => {
    const drift = await prisma.$queryRaw<unknown[]>`
      SELECT a."userId"
      FROM "Account" a
      WHERE a."walletType" = 'FUTURES' AND a."userId" IS NOT NULL
        AND a.locked <> COALESCE((SELECT SUM(p.margin) FROM "Position" p WHERE p."userId" = a."userId"), 0)
                      + COALESCE((SELECT SUM(o."lockedAmount") FROM "Order" o
                                  WHERE o."userId" = a."userId" AND o.market = 'FUTURES' AND o.status = 'OPEN'), 0)`;
    expect(drift).toHaveLength(0);

    const [net] = await prisma.$queryRaw<{ net: Prisma.Decimal }[]>`
      SELECT SUM(e.amount) AS net FROM "LedgerEntry" e JOIN "Account" a ON a.id = e."accountId" WHERE a.asset = 'USDT'`;
    expect(net.net.toString()).toBe('0');
  });
});
