export type MarketName = 'SPOT' | 'FUTURES';

/** Best bid/ask for one symbol. Prices are decimal strings, never floats. */
export interface Tick {
  market: MarketName;
  symbol: string;
  bid: string;
  ask: string;
  /** Epoch milliseconds when the worker received the update from the exchange. */
  recvTs: number;
}

/** Futures mark price and funding data for one symbol, about once per second. */
export interface MarkTick {
  symbol: string;
  markPrice: string;
  /** Funding rate that will be applied at nextFundingTime. */
  fundingRate: string;
  nextFundingTime: number;
  recvTs: number;
}

export const TICK_CHANNEL_PATTERN = 'tick:*';

export function tickChannel(market: MarketName, symbol: string): string {
  return `tick:${market}:${symbol}`;
}

export const MARK_CHANNEL_PATTERN = 'mark:*';

export function markChannel(symbol: string): string {
  return `mark:${symbol}`;
}

export const DEFAULT_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];

// --- Bot API request signing -------------------------------------------------

export const API_KEY_HEADER = 'x-api-key';
export const SIGNATURE_HEADER = 'x-signature';
export const TIMESTAMP_HEADER = 'x-timestamp';

/** Signed requests whose timestamp differs from server time by more than this are refused. */
export const MAX_CLOCK_SKEW_MS = 5_000;

/**
 * The string a client signs with HMAC-SHA256 (hex), keyed with its API secret:
 * timestamp + METHOD + path including query string + raw request body.
 * Example: 1700000000000POST/api/orders{"symbol":"BTCUSDT"}
 */
export function signaturePayload(timestamp: string | number, method: string, pathWithQuery: string, body = ''): string {
  return `${timestamp}${method.toUpperCase()}${pathWithQuery}${body}`;
}
