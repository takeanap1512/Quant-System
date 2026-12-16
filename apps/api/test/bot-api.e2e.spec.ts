import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import request from 'supertest';
import { WebSocket } from 'ws';
import { AppModule } from '../src/app.module';
import { signRequest } from '../src/common/crypto';
import { MarketDataService } from '../src/market/market-data.service';

interface ApiKey {
  id: string;
  publicKey: string;
  secret: string;
}

describe('Public bot API: HMAC auth, permissions, rate limit, WebSocket (e2e)', () => {
  let app: NestExpressApplication;
  let marketData: MarketDataService;
  let accessToken: string;
  let tradeKey: ApiKey;
  let port: number;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0);
    port = (app.getHttpServer().address() as AddressInfo).port;
    marketData = app.get(MarketDataService);

    const registered = await http()
      .post('/api/auth/register')
      .send({ email: `bot-${randomUUID()}@test.local`, password: 'correct horse battery' })
      .expect(201);
    accessToken = registered.body.accessToken;
    tradeKey = await createKey(['READ', 'TRADE']);
  });

  afterAll(() => app.close());

  const http = () => request(app.getHttpServer());
  const quote = (bid: string, ask: string) => marketData.ingest({ market: 'SPOT', symbol: 'BTCUSDT', bid, ask, recvTs: Date.now() });

  async function createKey(permissions: string[], ipWhitelist?: string[]): Promise<ApiKey> {
    const res = await http()
      .post('/api/api-keys')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ label: 'test', permissions, ipWhitelist })
      .expect(201);
    return res.body;
  }

  /** Sends a request signed the way a bot would sign it. */
  function signed(key: ApiKey, method: 'get' | 'post' | 'delete', path: string, body?: object, overrides: { timestamp?: number; signature?: string } = {}) {
    const timestamp = overrides.timestamp ?? Date.now();
    const raw = body ? JSON.stringify(body) : '';
    const signature = overrides.signature ?? signRequest(key.secret, timestamp, method, path, raw);
    const req = http()[method](path).set('X-API-KEY', key.publicKey).set('X-TIMESTAMP', String(timestamp)).set('X-SIGNATURE', signature);
    return body ? req.set('Content-Type', 'application/json').send(raw) : req;
  }

  const limitBuy = () => ({ clientOrderId: randomUUID(), market: 'SPOT', symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', price: '10000.00', quantity: '0.001' });

  it('places, reads and cancels an order with a signed request', async () => {
    quote('50000.00', '50001.00');

    const placed = await signed(tradeKey, 'post', '/api/orders', limitBuy()).expect(200);
    expect(placed.body.status).toBe('OPEN');

    const listed = await signed(tradeKey, 'get', '/api/orders?status=OPEN&limit=5').expect(200);
    expect(listed.body.map((o: { id: string }) => o.id)).toContain(placed.body.id);

    const balances = await signed(tradeKey, 'get', '/api/wallet/balances').expect(200);
    expect(balances.body).toEqual(expect.arrayContaining([{ walletType: 'SPOT', asset: 'USDT', available: '9990', locked: '10' }]));

    const canceled = await signed(tradeKey, 'delete', `/api/orders/${placed.body.id}`).expect(200);
    expect(canceled.body.status).toBe('CANCELED');
  });

  it('rejects a wrong signature, a tampered body, and an unknown key', async () => {
    const body = limitBuy();
    const bad = await signed(tradeKey, 'post', '/api/orders', body, { signature: 'ab'.repeat(32) }).expect(401);
    expect(bad.body.code).toBe('INVALID_SIGNATURE');

    // Signature computed for a different quantity than the one sent.
    const timestamp = Date.now();
    const signature = signRequest(tradeKey.secret, timestamp, 'POST', '/api/orders', JSON.stringify({ ...body, quantity: '0.002' }));
    await signed(tradeKey, 'post', '/api/orders', body, { timestamp, signature }).expect(401);

    const unknown = await signed({ ...tradeKey, publicKey: 'f'.repeat(32) }, 'get', '/api/orders').expect(401);
    expect(unknown.body.code).toBe('INVALID_API_KEY');
  });

  it('rejects requests outside the 5 second window and replays inside it', async () => {
    for (const skew of [-6_000, 6_000]) {
      const stale = await signed(tradeKey, 'get', '/api/orders', undefined, { timestamp: Date.now() + skew }).expect(401);
      expect(stale.body.code).toBe('TIMESTAMP_OUT_OF_RANGE');
    }

    const timestamp = Date.now();
    await signed(tradeKey, 'get', '/api/trades', undefined, { timestamp }).expect(200);
    const replay = await signed(tradeKey, 'get', '/api/trades', undefined, { timestamp }).expect(401);
    expect(replay.body.code).toBe('REPLAYED_REQUEST');
  });

  it('enforces key permissions and the IP allow-list, and stops a revoked key at once', async () => {
    const readOnly = await createKey(['READ']);
    await signed(readOnly, 'get', '/api/orders').expect(200);
    const denied = await signed(readOnly, 'post', '/api/orders', limitBuy()).expect(403);
    expect(denied.body.code).toBe('PERMISSION_DENIED');

    const elsewhere = await createKey(['READ'], ['203.0.113.7']);
    const blocked = await signed(elsewhere, 'get', '/api/orders').expect(403);
    expect(blocked.body.code).toBe('IP_NOT_ALLOWED');
    const local = await createKey(['READ'], ['127.0.0.1']);
    await signed(local, 'get', '/api/orders').expect(200);

    await http().delete(`/api/api-keys/${readOnly.id}`).set('Authorization', `Bearer ${accessToken}`).expect(204);
    await signed(readOnly, 'get', '/api/orders').expect(401);

    // API keys cannot manage API keys.
    await signed(tradeKey, 'get', '/api/api-keys').expect(401);
  });

  it('limits order requests to 20 per second per user', async () => {
    await new Promise((resolve) => setTimeout(resolve, 1_100)); // let earlier tests' tokens refill
    const startedAt = Date.now();
    const responses = await Promise.all(Array.from({ length: 40 }, () => signed(tradeKey, 'post', '/api/orders', limitBuy())));
    const elapsedSec = (Date.now() - startedAt) / 1_000;
    const statuses = responses.map((r) => r.status);
    const accepted = statuses.filter((s) => s === 200).length;
    const maxAllowed = 20 + Math.ceil(elapsedSec * 20) + 2;

    expect(statuses.every((s) => s === 200 || s === 429)).toBe(true);
    expect(accepted).toBeGreaterThanOrEqual(20);
    expect(accepted).toBeLessThanOrEqual(maxAllowed); // 20 burst plus tokens refilled while the batch was in flight
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(responses.find((r) => r.status === 429)!.body.code).toBe('RATE_LIMITED');

    // Reads are not throttled by the order limit.
    await signed(tradeKey, 'get', '/api/orders').expect(200);
  });

  it('streams tickers to subscribers and private order events after auth', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: any[] = [];
    socket.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
    await new Promise((resolve) => socket.once('open', resolve));
    const waitFor = async (predicate: (m: any) => boolean) => {
      for (let i = 0; i < 100; i++) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`No matching message. Received: ${JSON.stringify(messages)}`);
    };

    quote('50000.00', '50001.00');
    socket.send(JSON.stringify({ op: 'subscribe', channels: ['ticker:SPOT:BTCUSDT', 'not-a-channel'] }));
    expect((await waitFor((m) => m.op === 'subscribed')).channels).toEqual(['ticker:SPOT:BTCUSDT']);
    expect((await waitFor((m) => m.channel === 'ticker:SPOT:BTCUSDT')).data).toMatchObject({ bid: '50000', ask: '50001' });

    quote('50010.00', '50011.00');
    await waitFor((m) => m.channel === 'ticker:SPOT:BTCUSDT' && m.data.bid === '50010');

    // No private events before authenticating.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await signed(tradeKey, 'post', '/api/orders', limitBuy()).expect(200);
    expect(messages.some((m) => m.channel === 'user')).toBe(false);

    const timestamp = Date.now();
    socket.send(JSON.stringify({ op: 'auth', apiKey: tradeKey.publicKey, timestamp: String(timestamp), signature: signRequest(tradeKey.secret, timestamp, 'GET', '/ws') }));
    expect((await waitFor((m) => m.op === 'auth')).ok).toBe(true);

    const placed = await signed(tradeKey, 'post', '/api/orders', limitBuy()).expect(200);
    const event = await waitFor((m) => m.channel === 'user' && m.type === 'order' && m.data.id === placed.body.id);
    expect(event.data.status).toBe('OPEN');
    await waitFor((m) => m.channel === 'user' && m.type === 'account');

    socket.close();
  });
});
