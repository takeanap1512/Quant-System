import { DEFAULT_SYMBOLS, markChannel } from '@qts/shared';
import { config } from 'dotenv';
import Redis from 'ioredis';
import { resolve } from 'path';
import { bookTickerUrl, futuresMarkUrl, futuresQuoteUrl, parseBookTicker, parseMarkPrice } from './binance';
import { ReconnectingStream } from './reconnecting-stream';
import { TickPublisher } from './tick-publisher';

config({ path: resolve(__dirname, '../../../.env'), quiet: true });

const log = (scope: string) => (message: string) =>
  console.log(`${new Date().toISOString()} [${scope}] ${message}`);

const symbols = (process.env.SYMBOLS ?? DEFAULT_SYMBOLS.join(',')).split(',').map((s) => s.trim().toUpperCase());
const spotBase = process.env.BINANCE_SPOT_WS ?? 'wss://stream.binance.com:9443';
const futuresBase = process.env.BINANCE_FUTURES_WS ?? 'wss://fstream.binance.com';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
redis.on('error', (error) => log('redis')(error.message));

const publisher = new TickPublisher((channel, payload) => {
  // Ticks are perishable: if Redis is down, drop them instead of queueing stale prices.
  if (redis.status === 'ready') void redis.publish(channel, payload);
});

const spot = new ReconnectingStream({
  url: bookTickerUrl(spotBase, symbols),
  log: log('spot'),
  onMessage: (message) => {
    const tick = parseBookTicker('SPOT', message);
    if (tick) publisher.push(tick);
  },
});

const futuresQuotes = new ReconnectingStream({
  url: futuresQuoteUrl(futuresBase, symbols),
  log: log('futures-quotes'),
  onMessage: (message) => {
    const tick = parseBookTicker('FUTURES', message);
    if (tick) publisher.push(tick);
  },
});

const futuresMarks = new ReconnectingStream({
  url: futuresMarkUrl(futuresBase, symbols),
  log: log('futures-marks'),
  onMessage: (message) => {
    const mark = parseMarkPrice(message);
    if (mark && redis.status === 'ready') void redis.publish(markChannel(mark.symbol), JSON.stringify(mark));
  },
});

const streams = [spot, futuresQuotes, futuresMarks];
for (const stream of streams) stream.start();
log('worker')(`streaming ${symbols.join(', ')}`);

const shutdown = () => {
  for (const stream of streams) stream.stop();
  publisher.stop();
  redis.disconnect();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
