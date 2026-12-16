// Load test for the trading API. Run it from a machine OTHER than the server under test:
//
//   k6 run -e BASE_URL=https://trade.example.com load/k6-orders.js
//   k6 run -e BASE_URL=http://localhost:4000 -e RATE=50 -e DURATION=30s load/k6-orders.js
//
// Each iteration is one request: 60% place a resting limit order, 20% cancel one, 20% read.
// Orders are priced far below the market so they rest instead of filling, which exercises the
// full write path (idempotency check, ledger lock, order insert) on every request.
import { check } from 'k6';
import http from 'k6/http';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';
const RATE = Number(__ENV.RATE || 100);
const USERS = Number(__ENV.USERS || 50);

const rateLimited = new Counter('rate_limited');

export const options = {
  scenarios: {
    orders: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: __ENV.DURATION || '1m',
      // The per-user limit is 20 order requests/s, so spread the load over enough users.
      preAllocatedVUs: USERS,
      maxVUs: USERS * 4,
    },
  },
  thresholds: {
    http_req_duration: ['p(99)<200'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
};

const json = { headers: { 'Content-Type': 'application/json' } };

export function setup() {
  const run = Date.now();
  const tokens = [];
  for (let i = 0; i < USERS; i++) {
    const response = http.post(
      `${BASE_URL}/api/auth/register`,
      JSON.stringify({ email: `k6-${run}-${i}@loadtest.local`, password: 'k6-load-test-password' }),
      json,
    );
    if (response.status !== 201) throw new Error(`register failed: ${response.status} ${response.body}`);
    tokens.push(response.json('accessToken'));
  }
  return { tokens };
}

// Per-VU memory of orders this VU placed and has not cancelled yet.
const open = [];

export default function (data) {
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  const auth = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } };
  const roll = Math.random();
  let response;

  if (roll < 0.2 && open.length > 0) {
    response = http.del(`${BASE_URL}/api/orders/${open.pop()}`, null, { ...auth, tags: { name: 'cancel' } });
  } else if (roll < 0.4) {
    response = http.get(`${BASE_URL}/api/orders?status=OPEN&limit=20`, { ...auth, tags: { name: 'list' } });
  } else {
    response = http.post(
      `${BASE_URL}/api/orders`,
      JSON.stringify({
        clientOrderId: `k6-${__VU}-${__ITER}-${Date.now()}`,
        market: 'SPOT',
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        price: '1000.00',
        quantity: '0.005',
      }),
      { ...auth, tags: { name: 'place' } },
    );
    if (response.status === 200) open.push(response.json('id'));
  }

  if (response.status === 429) rateLimited.add(1);
  // 400 is a legitimate business answer here: a user who has reserved all 10,000 USDT is
  // refused new orders, and a cancel can lose a race.
  check(response, { 'answered without server error': (r) => r.status === 200 || r.status === 400 || r.status === 429 });
}
