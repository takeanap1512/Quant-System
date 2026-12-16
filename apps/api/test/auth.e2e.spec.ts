import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { decryptSecret } from '../src/common/crypto';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Auth, API keys and wallet (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const email = `e2e-${randomUUID()}@test.local`;
  const password = 'correct horse battery';
  let accessToken: string;
  let refreshToken: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(() => app.close());

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${accessToken}` });

  it('registers a user and grants the initial virtual deposit', async () => {
    const res = await http().post('/auth/register').send({ email, password }).expect(201);
    accessToken = res.body.accessToken;
    refreshToken = res.body.refreshToken;

    const balances = await http().get('/wallet/balances').set(auth()).expect(200);
    expect(balances.body).toEqual(
      expect.arrayContaining([
        { walletType: 'SPOT', asset: 'USDT', available: '10000', locked: '0' },
        { walletType: 'FUTURES', asset: 'USDT', available: '0', locked: '0' },
      ]),
    );
  });

  it('rejects duplicate registration, wrong passwords and missing tokens', async () => {
    await http().post('/auth/register').send({ email, password }).expect(409);
    await http().post('/auth/login').send({ email, password: 'wrong password' }).expect(401);
    await http().get('/wallet/balances').expect(401);
  });

  it('rotates refresh tokens and refuses reuse of the old one', async () => {
    const res = await http().post('/auth/refresh').send({ refreshToken }).expect(200);
    await http().post('/auth/refresh').send({ refreshToken }).expect(401);
    accessToken = res.body.accessToken;
    refreshToken = res.body.refreshToken;
    await http().get('/auth/me').set(auth()).expect(200);
  });

  it('creates an API key, shows the secret once and stores it encrypted', async () => {
    const created = await http()
      .post('/api-keys')
      .set(auth())
      .send({ label: 'bot', permissions: ['READ', 'TRADE'], ipWhitelist: ['203.0.113.7'] })
      .expect(201);
    expect(created.body.secret).toMatch(/^[0-9a-f]{64}$/);

    const stored = await prisma.apiKey.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.secretEnc).not.toContain(created.body.secret);
    expect(decryptSecret(stored.secretEnc, process.env.API_SECRET_MASTER_KEY!)).toBe(created.body.secret);

    const list = await http().get('/api-keys').set(auth()).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].secret).toBeUndefined();
    expect(list.body[0].secretEnc).toBeUndefined();

    await http().delete(`/api-keys/${created.body.id}`).set(auth()).expect(204);
    expect((await http().get('/api-keys').set(auth())).body).toHaveLength(0);
  });

  it('transfers between spot and futures wallets and refuses overdrafts', async () => {
    await http()
      .post('/wallet/transfer')
      .set(auth())
      .send({ from: 'SPOT', to: 'FUTURES', asset: 'USDT', amount: '2500.5' })
      .expect(200);
    const res = await http()
      .post('/wallet/transfer')
      .set(auth())
      .send({ from: 'SPOT', to: 'FUTURES', asset: 'USDT', amount: '999999' })
      .expect(400);
    expect(res.body.code).toBe('INSUFFICIENT_BALANCE');
    await http()
      .post('/wallet/transfer')
      .set(auth())
      .send({ from: 'SPOT', to: 'FUTURES', asset: 'USDT', amount: 12 })
      .expect(400);

    const balances = await http().get('/wallet/balances').set(auth()).expect(200);
    expect(balances.body).toEqual(
      expect.arrayContaining([
        { walletType: 'SPOT', asset: 'USDT', available: '7499.5', locked: '0' },
        { walletType: 'FUTURES', asset: 'USDT', available: '2500.5', locked: '0' },
      ]),
    );

    const history = await http().get('/wallet/ledger?limit=10').set(auth()).expect(200);
    expect(history.body).toHaveLength(3);
    expect(history.body[0].entryType).toBe('TRANSFER');
  });
});
