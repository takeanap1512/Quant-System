'use client';

import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { decimalsOf, floorToStep, formatAssetAmount, formatNumber } from '@/lib/format';
import { Ticker } from '@/lib/realtime';

export interface SymbolInfo {
  market: 'SPOT' | 'FUTURES';
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  tickSize: string;
  stepSize: string;
  minNotional: string;
  makerFeeRate: string;
  takerFeeRate: string;
  maxLeverage: number;
}

interface Balance {
  walletType: 'SPOT' | 'FUTURES';
  asset: string;
  available: string;
  locked: string;
}

interface Props {
  info: SymbolInfo;
  ticker: Ticker | null;
  balances: Balance[];
  leverage?: number;
  onLeverageChange?: (leverage: number) => Promise<void>;
  onOrderSubmitted?: () => void;
}

const LEVERAGE_PRESETS = [1, 2, 3, 5, 10, 15, 20];
const SIZE_PCTS = [25, 50, 75, 100];

export function OrderForm({ info, ticker, balances, leverage, onLeverageChange, onOrderSubmitted }: Props) {
  const isFutures = info.market === 'FUTURES';
  const [type, setType] = useState<'LIMIT' | 'MARKET'>('LIMIT');
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const availableRaw = (asset: string) =>
    balances.find((b) => b.walletType === info.market && b.asset === asset)?.available ?? '0';

  const quoteAvailable = Number(availableRaw(info.quoteAsset));
  const baseAvailable = Number(availableRaw(info.baseAsset));
  const qtyNum = Number(quantity || 0);
  const priceDecimals = decimalsOf(info.tickSize);

  const buyReference = type === 'LIMIT' && price ? Number(price) : ticker ? Number(ticker.ask) : 0;
  const sellReference = type === 'LIMIT' && price ? Number(price) : ticker ? Number(ticker.bid) : 0;

  const buyNotional = buyReference * qtyNum;
  const sellNotional = sellReference * qtyNum;
  const activeLeverage = isFutures && leverage ? leverage : 1;
  const feeRate = type === 'LIMIT' ? Number(info.makerFeeRate) : Number(info.takerFeeRate);
  const minNotional = Number(info.minNotional);

  const belowMinNotional =
    qtyNum > 0 &&
    buyReference > 0 &&
    Math.min(buyNotional, sellNotional > 0 ? sellNotional : buyNotional) < minNotional;

  function applyPercent(pct: number) {
    const ref = buyReference;
    if (!Number.isFinite(ref) || ref <= 0 || !Number.isFinite(quoteAvailable) || quoteAvailable <= 0) return;
    const feeFactor = isFutures ? 1 - feeRate : 1 - Number(info.takerFeeRate);
    const budget = quoteAvailable * (pct / 100) * activeLeverage * (pct === 100 ? feeFactor : 1);
    const rawQty = budget / ref;
    const next = floorToStep(rawQty, info.stepSize);
    if (next) setQuantity(next);
  }

  function applyPrice(value: number) {
    if (!Number.isFinite(value) || value <= 0) return;
    setPrice(value.toFixed(priceDecimals));
  }

  async function submit(side: 'BUY' | 'SELL') {
    setBusy(true);
    setNotice(null);
    try {
      const order = await api<{ status: string; avgFillPrice: string | null }>('/orders', {
        body: {
          clientOrderId: `web-${crypto.randomUUID()}`,
          market: info.market,
          symbol: info.symbol,
          side,
          type,
          quantity,
          ...(type === 'LIMIT' ? { price } : {}),
          ...(isFutures && reduceOnly ? { reduceOnly: true } : {}),
        },
      });
      setNotice({
        ok: true,
        text: order.status === 'FILLED' ? `${side === 'BUY' ? 'Bought' : 'Sold'} at ${formatNumber(order.avgFillPrice, 2, 2)}` : 'Limit order placed',
      });
      setQuantity('');
      onOrderSubmitted?.();
    } catch (error) {
      setNotice({ ok: false, text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const invalid = !quantity || qtyNum <= 0 || (type === 'LIMIT' && (!price || Number(price) <= 0));
  const allowedLeverages = LEVERAGE_PRESETS.filter((x) => x <= info.maxLeverage);
  const midPrice = ticker ? (Number(ticker.bid) + Number(ticker.ask)) / 2 : 0;

  return (
    <form className="flex h-full flex-col gap-4 p-4" onSubmit={(event: FormEvent) => event.preventDefault()}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="section-title">Place order</h2>
        <span className="tag">{isFutures ? 'Isolated' : 'Spot'}</span>
      </div>

      <div role="group" aria-label="Order type" className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-shell p-1">
        {(['LIMIT', 'MARKET'] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={type === option}
            onClick={() => setType(option)}
            className={`h-8 rounded-md text-xs font-medium transition-colors ${
              type === option
                ? 'bg-raised text-text shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                : 'text-muted hover:text-text'
            }`}
          >
            {option === 'LIMIT' ? 'Limit' : 'Market'}
          </button>
        ))}
      </div>

      {isFutures && leverage !== undefined && (
        <div>
          <div className="label">
            <label htmlFor="leverage">Leverage</label>
            <span className="num text-accent">{leverage}x</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {allowedLeverages.map((x) => (
              <button
                key={x}
                type="button"
                aria-pressed={leverage === x}
                onClick={() =>
                  onLeverageChange?.(x).catch((error) => setNotice({ ok: false, text: (error as Error).message }))
                }
                className={`num h-7 flex-1 rounded-md border text-xs transition-colors ${
                  leverage === x
                    ? 'border-accent/40 bg-accent-soft font-medium text-accent'
                    : 'border-line bg-shell text-secondary hover:border-line-strong hover:text-text'
                }`}
              >
                {x}x
              </button>
            ))}
          </div>
        </div>
      )}

      {type === 'LIMIT' && (
        <div>
          <div className="label">
            <label htmlFor="price">Price ({info.quoteAsset})</label>
            {ticker && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => applyPrice(Number(ticker.bid))}
                  className="rounded px-1.5 py-0.5 text-[11px] text-up hover:bg-up-soft"
                >
                  Bid
                </button>
                <button
                  type="button"
                  onClick={() => applyPrice(midPrice)}
                  className="rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-raised"
                >
                  Mid
                </button>
                <button
                  type="button"
                  onClick={() => applyPrice(Number(ticker.ask))}
                  className="rounded px-1.5 py-0.5 text-[11px] text-down hover:bg-down-soft"
                >
                  Ask
                </button>
              </div>
            )}
          </div>
          <input
            id="price"
            className="field num"
            inputMode="decimal"
            placeholder={ticker ? Number(ticker.bid).toFixed(priceDecimals) : '0.00'}
            value={price}
            onChange={(event) => setPrice(event.target.value.trim())}
          />
        </div>
      )}

      <div>
        <div className="label">
          <label htmlFor="quantity">Amount ({info.baseAsset})</label>
          <span className="num text-[11px] text-muted">Step {info.stepSize}</span>
        </div>
        <input
          id="quantity"
          className="field num"
          inputMode="decimal"
          placeholder="0.00"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value.trim())}
        />
        <div className="mt-2 grid grid-cols-4 gap-1.5">
          {SIZE_PCTS.map((pct) => (
            <button
              key={pct}
              type="button"
              disabled={buyReference <= 0 || quoteAvailable <= 0}
              onClick={() => applyPercent(pct)}
              title={`Allocate ${pct}% of available ${info.quoteAsset}${isFutures ? ` at ${activeLeverage}x` : ''}`}
              className="num h-7 rounded-md border border-line bg-shell text-[11px] text-secondary transition-colors hover:border-line-strong hover:text-text disabled:opacity-40"
            >
              {pct}%
            </button>
          ))}
        </div>
        {!isFutures && baseAvailable > 0 && (
          <div className="mt-2 flex items-center justify-between text-[11px] text-muted">
            <span>Quick fill spot balance to sell</span>
            <button
              type="button"
              className="num text-accent hover:underline"
              onClick={() => {
                const next = floorToStep(baseAvailable, info.stepSize);
                if (next) setQuantity(next);
              }}
            >
              Max {info.baseAsset}
            </button>
          </div>
        )}
      </div>

      <dl className="flex flex-col gap-2 rounded-lg border border-line bg-shell/60 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">Available {info.quoteAsset}</dt>
          <dd className="num text-text">{formatAssetAmount(info.quoteAsset, availableRaw(info.quoteAsset))}</dd>
        </div>
        {!isFutures && (
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted">Available {info.baseAsset}</dt>
            <dd className="num text-text">{formatAssetAmount(info.baseAsset, availableRaw(info.baseAsset))}</dd>
          </div>
        )}
        <div className="border-t border-line pt-2" />
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">
            {isFutures ? 'Margin (buy / sell)' : type === 'MARKET' ? 'Est. buy value' : 'Order value'}
          </dt>
          <dd className="num text-text">
            {isFutures
              ? `${formatNumber(buyNotional / activeLeverage, 2, 2)} / ${formatNumber(sellNotional / activeLeverage, 2, 2)}`
              : `${formatNumber(buyNotional, 2, 2)} ${info.quoteAsset}`}
          </dd>
        </div>
        {!isFutures && type === 'MARKET' && (
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted">Est. sell value</dt>
            <dd className="num text-text">
              {formatNumber(sellNotional, 2, 2)} {info.quoteAsset}
            </dd>
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">
            Est. {type === 'LIMIT' ? 'maker' : 'taker'} fee ({(feeRate * 100).toFixed(3)}%)
          </dt>
          <dd className="num text-secondary">
            {formatNumber(buyNotional * feeRate, 2, 2)} {info.quoteAsset}
          </dd>
        </div>
      </dl>

      {belowMinNotional && (
        <p role="alert" className="flex items-center gap-1.5 text-xs text-accent">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          Minimum notional is {formatNumber(info.minNotional, 2, 2)} {info.quoteAsset}
        </p>
      )}

      {isFutures && (
        <label className="flex cursor-pointer items-center gap-2 text-xs text-secondary select-none">
          <input
            type="checkbox"
            className="checkbox"
            checked={reduceOnly}
            onChange={(event) => setReduceOnly(event.target.checked)}
          />
          Reduce only
        </label>
      )}

      <div className="mt-auto grid grid-cols-2 gap-2 pt-1">
        <button type="button" className="btn btn-up btn-lg" disabled={busy || invalid} onClick={() => submit('BUY')}>
          {isFutures ? 'Buy / Long' : `Buy ${info.baseAsset}`}
        </button>
        <button type="button" className="btn btn-down btn-lg" disabled={busy || invalid} onClick={() => submit('SELL')}>
          {isFutures ? 'Sell / Short' : `Sell ${info.baseAsset}`}
        </button>
      </div>

      <div role="status" className="min-h-5">
        {notice && (
          <p className={`flex items-center gap-1.5 text-xs ${notice.ok ? 'text-up' : 'text-down'}`}>
            {notice.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            )}
            <span>{notice.text}</span>
          </p>
        )}
      </div>
    </form>
  );
}
