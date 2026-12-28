'use client';

import { CandlestickSeries, createChart, IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPrice, formatSignedPercent } from '@/lib/format';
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
  const hovering = useRef(false);

  const [interval, setInterval] = useState<Interval>('15m');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [readout, setReadout] = useState<Candle | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const retry = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!container.current) return;
    const styles = getComputedStyle(document.documentElement);
    const mutedColor = styles.getPropertyValue('--color-muted').trim() || '#84848c';
    const raisedColor = styles.getPropertyValue('--color-raised').trim() || '#222226';
    const upColor = styles.getPropertyValue('--color-up').trim() || '#3eb489';
    const downColor = styles.getPropertyValue('--color-down').trim() || '#e05c56';
    const accentColor = styles.getPropertyValue('--color-accent').trim() || '#d9a441';
    const monoFont = styles.getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace';

    const instance = createChart(container.current, {
      autoSize: true,
      layout: {
        background: { color: 'transparent' },
        textColor: mutedColor,
        fontSize: 11,
        fontFamily: monoFont,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: 'rgba(237, 237, 237, 0.04)' },
        horzLines: { color: 'rgba(237, 237, 237, 0.04)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(237, 237, 237, 0.08)',
        scaleMargins: { top: 0.12, bottom: 0.1 },
      },
      timeScale: {
        borderColor: 'rgba(237, 237, 237, 0.08)',
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: 0,
        vertLine: { color: 'rgba(217, 164, 65, 0.35)', width: 1, style: 2, labelBackgroundColor: raisedColor },
        horzLine: { color: 'rgba(217, 164, 65, 0.35)', width: 1, style: 2, labelBackgroundColor: accentColor },
      },
    });

    const candleSeries = instance.addSeries(CandlestickSeries, {
      upColor,
      downColor,
      wickUpColor: upColor,
      wickDownColor: downColor,
      borderVisible: false,
    });

    instance.subscribeCrosshairMove((param) => {
      if (!param.time || !candleSeries) {
        hovering.current = false;
        setReadout(last.current);
        return;
      }
      const data = param.seriesData.get(candleSeries) as Candle | undefined;
      if (data && typeof data.open === 'number') {
        hovering.current = true;
        setReadout(data);
      } else {
        hovering.current = false;
        setReadout(last.current);
      }
    });

    chart.current = instance;
    series.current = candleSeries;
    return () => {
      instance.remove();
      chart.current = null;
      series.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    last.current = null;
    hovering.current = false;
    series.current?.setData([]);
    setReadout(null);
    setError(null);
    setLoading(true);
    loadCandles(market, symbol, interval)
      .then((candles) => {
        if (cancelled || !series.current) return;
        series.current.setData(candles);
        const latest = candles.at(-1) ?? null;
        last.current = latest;
        setReadout(latest);
        setLoading(false);
        chart.current?.timeScale().scrollToRealTime();
      })
      .catch((e) => {
        if (cancelled) return;
        setError((e as Error).message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [market, symbol, interval, reloadKey]);

  useEffect(() => {
    if (!ticker || !series.current || !last.current) return;
    const price = (Number(ticker.bid) + Number(ticker.ask)) / 2;
    const bucket = (Math.floor(ticker.time / 1000 / INTERVALS[interval]) * INTERVALS[interval]) as UTCTimestamp;
    const previous = last.current;
    if (bucket < previous.time) return;
    const candle: Candle =
      bucket === previous.time
        ? { ...previous, high: Math.max(previous.high, price), low: Math.min(previous.low, price), close: price }
        : { time: bucket, open: previous.close, high: Math.max(previous.close, price), low: Math.min(previous.close, price), close: price };
    last.current = candle;
    series.current.update(candle);
    if (!hovering.current) setReadout(candle);
  }, [ticker, interval]);

  const deltaPct = readout && readout.open > 0 ? ((readout.close - readout.open) / readout.open) * 100 : null;
  const candleTone = readout ? (readout.close >= readout.open ? 'text-up' : 'text-down') : 'text-secondary';

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-2">
        <div role="group" aria-label="Chart timeframe" className="flex items-center gap-1">
          {(Object.keys(INTERVALS) as Interval[]).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === interval}
              onClick={() => setInterval(option)}
              className={`num h-7 rounded-md px-2.5 text-xs transition-colors ${
                option === interval
                  ? 'bg-raised font-medium text-text shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                  : 'text-muted hover:bg-raised/60 hover:text-text'
              }`}
            >
              {option}
            </button>
          ))}
        </div>

        {readout ? (
          <div className="hidden flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:flex">
            <span className="text-muted">
              O <span className={`num ${candleTone}`}>{formatPrice(readout.open)}</span>
            </span>
            <span className="text-muted">
              H <span className={`num ${candleTone}`}>{formatPrice(readout.high)}</span>
            </span>
            <span className="text-muted">
              L <span className={`num ${candleTone}`}>{formatPrice(readout.low)}</span>
            </span>
            <span className="text-muted">
              C <span className={`num ${candleTone}`}>{formatPrice(readout.close)}</span>
            </span>
            {deltaPct !== null && (
              <span className={`num ${candleTone}`}>{formatSignedPercent(deltaPct, 2)}</span>
            )}
          </div>
        ) : null}
      </div>

      <div className="relative min-h-0 flex-1">
        <div ref={container} className="h-full w-full" />

        {loading && !error && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface/60 text-xs text-muted">
            <span className="skeleton-bar w-32" />
            <span>Loading {interval} candles</span>
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface/90 px-4 text-center">
            <p className="text-sm text-down">{error}</p>
            <button type="button" className="btn btn-sm" onClick={retry}>
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              Retry
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
