import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Market } from '@qts/db';

export const KLINE_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
export type KlineInterval = (typeof KLINE_INTERVALS)[number];

/** [openTimeSeconds, open, high, low, close] */
export type Kline = [number, string, string, string, string];

const CACHE_MS = 5_000;
const MAX_ENTRIES = 200;

/**
 * Candle history for charts, fetched from the exchange's public REST API on behalf of browsers.
 * Proxying is required: the futures endpoint sends no CORS headers, and it keeps chart data
 * working for visitors whose own network cannot reach the exchange.
 */
@Injectable()
export class KlinesService {
  private readonly cache = new Map<string, { at: number; data: Promise<Kline[]> }>();

  constructor(private readonly config: ConfigService) {}

  get(market: Market, symbol: string, interval: string, limit: number): Promise<Kline[]> {
    if (!KLINE_INTERVALS.includes(interval as KlineInterval)) {
      throw new BadRequestException({ code: 'INVALID_INTERVAL', message: `Interval must be one of ${KLINE_INTERVALS.join(', ')}` });
    }
    const key = `${market}:${symbol}:${interval}:${limit}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.data;

    // Caching the promise means a burst of identical requests makes one upstream call.
    const data = this.fetch(market, symbol, interval, limit);
    this.cache.set(key, { at: Date.now(), data });
    data.catch(() => this.cache.delete(key));
    if (this.cache.size > MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    return data;
  }

  private async fetch(market: Market, symbol: string, interval: string, limit: number): Promise<Kline[]> {
    const base =
      market === Market.SPOT
        ? `${this.config.get('BINANCE_SPOT_REST', 'https://data-api.binance.vision')}/api/v3/klines`
        : `${this.config.get('BINANCE_FUTURES_REST', 'https://fapi.binance.com')}/fapi/v1/klines`;
    try {
      const response = await fetch(`${base}?symbol=${symbol}&interval=${interval}&limit=${limit}`, {
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rows = (await response.json()) as [number, string, string, string, string][];
      return rows.map((row) => [Math.floor(row[0] / 1000), row[1], row[2], row[3], row[4]]);
    } catch (error) {
      throw new BadGatewayException({ code: 'PRICE_HISTORY_UNAVAILABLE', message: `Price history unavailable: ${(error as Error).message}` });
    }
  }
}
