import { MarketName, MarkTick, Tick } from '@qts/shared';

export function bookTickerUrl(baseUrl: string, symbols: string[]): string {
  const streams = symbols.map((symbol) => `${symbol.toLowerCase()}@bookTicker`).join('/');
  return `${baseUrl.replace(/\/$/, '')}/stream?streams=${streams}`;
}

/** Parses a Binance combined-stream bookTicker message. Returns null for anything else. */
export function parseBookTicker(market: MarketName, message: unknown, recvTs = Date.now()): Tick | null {
  const data = (message as { data?: Record<string, unknown> } | null)?.data;
  if (data?.e !== undefined && data.e !== 'bookTicker') return null;
  if (!data || typeof data.s !== 'string' || typeof data.b !== 'string' || typeof data.a !== 'string') {
    return null;
  }
  if (!(Number(data.b) > 0) || !(Number(data.a) > 0)) return null;
  return { market, symbol: data.s, bid: data.b, ask: data.a, recvTs };
}

/**
 * Binance Futures serves quotes and mark price from different routes of the same host:
 * bookTicker under /public, markPrice under /market. Each needs its own connection.
 */
export function futuresQuoteUrl(baseUrl: string, symbols: string[]): string {
  const streams = symbols.map((symbol) => `${symbol.toLowerCase()}@bookTicker`).join('/');
  return `${baseUrl.replace(/\/$/, '')}/public/stream?streams=${streams}`;
}

export function futuresMarkUrl(baseUrl: string, symbols: string[]): string {
  const streams = symbols.map((symbol) => `${symbol.toLowerCase()}@markPrice@1s`).join('/');
  return `${baseUrl.replace(/\/$/, '')}/market/stream?streams=${streams}`;
}

/** Parses a Binance futures markPriceUpdate message. Returns null for anything else. */
export function parseMarkPrice(message: unknown, recvTs = Date.now()): MarkTick | null {
  const data = (message as { data?: Record<string, unknown> } | null)?.data;
  if (!data || data.e !== 'markPriceUpdate' || typeof data.s !== 'string' || typeof data.p !== 'string') return null;
  if (!(Number(data.p) > 0)) return null;
  return {
    symbol: data.s,
    markPrice: data.p,
    fundingRate: typeof data.r === 'string' && data.r !== '' ? data.r : '0',
    nextFundingTime: Number(data.T) || 0,
    recvTs,
  };
}
