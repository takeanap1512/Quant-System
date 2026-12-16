'use client';

import { CandlestickSeries, createChart, IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { Ticker } from '@/lib/realtime';

const INTERVALS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 } as const;
type Interval = keyof typeof INTERVALS;

interface Candle {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** History comes through our API (which proxies the exchange); the last candle is kept live from our ticker. */
async function loadCandles(market: 'SPOT' | 'FUTURES', symbol: string, interval: Interval): Promise<Candle[]> {
  const response = await fetch(`/api/market/klines/${market}/${symbol}?interval=${interval}&limit=500`);
  if (!response.ok) throw new Error(`Price history unavailable (HTTP ${response.status})`);
  const rows: [number, string, string, string, string][] = await response.json();
  return rows.map(([openTime, open, high, low, close]) => ({
    time: openTime as UTCTimestamp,
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
  }));
}

export function PriceChart({ market, symbol, ticker }: { market: 'SPOT' | 'FUTURES'; symbol: string; ticker: Ticker | null }) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const last = useRef<Candle | null>(null);
  const [interval, setInterval] = useState<Interval>('15m');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const instance = createChart(container.current, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: '#7f8a98', fontSize: 11 },
      grid: { vertLines: { color: '#1b2028' }, horzLines: { color: '#1b2028' } },
      rightPriceScale: { borderColor: '#262d37' },
      timeScale: { borderColor: '#262d37', timeVisible: true, secondsVisible: false },
      crosshair: { mode: 0 },
    });
    chart.current = instance;
    series.current = instance.addSeries(CandlestickSeries, {
      upColor: '#35b98a',
      downColor: '#e2605a',
      wickUpColor: '#35b98a',
      wickDownColor: '#e2605a',
      borderVisible: false,
    });
    return () => {
      instance.remove();
      chart.current = null;
      series.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    last.current = null;
    series.current?.setData([]);
    setError(null);
    loadCandles(market, symbol, interval)
      .then((candles) => {
        if (cancelled || !series.current) return;
        series.current.setData(candles);
        last.current = candles.at(-1) ?? null;
        chart.current?.timeScale().scrollToRealTime();
      })
      .catch((e) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, [market, symbol, interval]);

  useEffect(() => {
    if (!ticker || !series.current || !last.current) return;
    const price = (Number(ticker.bid) + Number(ticker.ask)) / 2;
    const bucket = (Math.floor(ticker.time / 1000 / INTERVALS[interval]) * INTERVALS[interval]) as UTCTimestamp;
    const previous = last.current;
    // Ticks older than the newest candle (history arrived after them) are ignored.
    if (bucket < previous.time) return;
    const candle: Candle =
      bucket === previous.time
        ? { ...previous, high: Math.max(previous.high, price), low: Math.min(previous.low, price), close: price }
        : { time: bucket, open: previous.close, high: Math.max(previous.close, price), low: Math.min(previous.close, price), close: price };
    last.current = candle;
    series.current.update(candle);
  }, [ticker, interval]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
        {(Object.keys(INTERVALS) as Interval[]).map((option) => (
          <button
            key={option}
            onClick={() => setInterval(option)}
            className={`rounded px-2 py-1 text-xs ${option === interval ? 'bg-raised text-text' : 'text-muted hover:text-text'}`}
          >
            {option}
          </button>
        ))}
        {error && <span className="ml-auto text-xs text-down">{error}</span>}
      </div>
      <div ref={container} className="min-h-0 flex-1" />
    </div>
  );
}
