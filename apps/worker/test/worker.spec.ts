import { AddressInfo } from 'net';
import { WebSocketServer } from 'ws';
import { bookTickerUrl, futuresMarkUrl, futuresQuoteUrl, parseBookTicker, parseMarkPrice } from '../src/binance';
import { ReconnectingStream } from '../src/reconnecting-stream';
import { TickPublisher } from '../src/tick-publisher';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('binance helpers', () => {
  it('builds the combined stream url', () => {
    expect(bookTickerUrl('wss://x.test/', ['BTCUSDT', 'ETHUSDT'])).toBe(
      'wss://x.test/stream?streams=btcusdt@bookTicker/ethusdt@bookTicker',
    );
  });

  it('parses bookTicker payloads and ignores everything else', () => {
    const message = { stream: 'btcusdt@bookTicker', data: { u: 1, s: 'BTCUSDT', b: '50000.10', B: '1', a: '50000.20', A: '2' } };
    expect(parseBookTicker('SPOT', message, 123)).toEqual({
      market: 'SPOT',
      symbol: 'BTCUSDT',
      bid: '50000.10',
      ask: '50000.20',
      recvTs: 123,
    });
    expect(parseBookTicker('SPOT', { result: null, id: 1 })).toBeNull();
    expect(parseBookTicker('SPOT', { data: { s: 'BTCUSDT', b: '0', a: '1' } })).toBeNull();
  });
});

describe('futures helpers', () => {
  it('uses the /public route for quotes and the /market route for mark price', () => {
    expect(futuresQuoteUrl('wss://f.test', ['BTCUSDT', 'ETHUSDT'])).toBe('wss://f.test/public/stream?streams=btcusdt@bookTicker/ethusdt@bookTicker');
    expect(futuresMarkUrl('wss://f.test/', ['BTCUSDT'])).toBe('wss://f.test/market/stream?streams=btcusdt@markPrice@1s');
  });

  it('tells mark price updates apart from quotes', () => {
    const mark = { data: { e: 'markPriceUpdate', s: 'BTCUSDT', p: '50010.5', r: '0.0001', T: 1700000000000 } };
    const book = { data: { e: 'bookTicker', s: 'BTCUSDT', b: '50000.1', a: '50000.2' } };
    expect(parseMarkPrice(mark, 5)).toEqual({ symbol: 'BTCUSDT', markPrice: '50010.5', fundingRate: '0.0001', nextFundingTime: 1700000000000, recvTs: 5 });
    expect(parseMarkPrice(book)).toBeNull();
    expect(parseBookTicker('FUTURES', mark)).toBeNull();
    expect(parseBookTicker('FUTURES', book, 5)).toMatchObject({ market: 'FUTURES', bid: '50000.1', ask: '50000.2' });
  });
});

describe('ReconnectingStream', () => {
  it('reconnects after the server drops the connection and after silence', async () => {
    const server = new WebSocketServer({ port: 0 });
    const port = (server.address() as AddressInfo).port;
    let connections = 0;
    server.on('connection', (socket) => {
      connections += 1;
      socket.send(JSON.stringify({ n: connections }));
      // 1st connection: dropped by the server. 2nd: left silent. 3rd: stays healthy.
      if (connections === 1) socket.close();
      if (connections === 3) setInterval(() => socket.readyState === 1 && socket.send('{"n":3}'), 20).unref();
    });

    const received: number[] = [];
    const stream = new ReconnectingStream({
      url: `ws://127.0.0.1:${port}`,
      onMessage: (message) => received.push((message as { n: number }).n),
      staleMs: 150,
      minBackoffMs: 20,
      maxBackoffMs: 50,
    });
    stream.start();
    await sleep(800);
    stream.stop();
    await new Promise((resolve) => server.close(resolve));

    expect(connections).toBe(3);
    expect(received.slice(0, 3)).toEqual([1, 2, 3]);
  });
});

describe('TickPublisher', () => {
  it('sends the first tick immediately, coalesces bursts and always delivers the latest', async () => {
    const sent: { channel: string; bid: string }[] = [];
    const publisher = new TickPublisher((channel, payload) => sent.push({ channel, bid: JSON.parse(payload).bid }), 30);

    for (let i = 1; i <= 50; i++) {
      publisher.push({ market: 'SPOT', symbol: 'BTCUSDT', bid: String(i), ask: String(i + 1), recvTs: Date.now() });
    }
    expect(sent).toEqual([{ channel: 'tick:SPOT:BTCUSDT', bid: '1' }]);

    await sleep(80);
    expect(sent).toEqual([
      { channel: 'tick:SPOT:BTCUSDT', bid: '1' },
      { channel: 'tick:SPOT:BTCUSDT', bid: '50' },
    ]);
  });
});
