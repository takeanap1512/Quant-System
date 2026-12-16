'use client';

import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { formatNumber } from '@/lib/format';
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
}

export function OrderForm({ info, ticker, balances, leverage, onLeverageChange }: Props) {
  const isFutures = info.market === 'FUTURES';
  const [type, setType] = useState<'LIMIT' | 'MARKET'>('LIMIT');
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const available = (asset: string) => balances.find((b) => b.walletType === info.market && b.asset === asset)?.available ?? '0';
  const reference = type === 'LIMIT' && price ? Number(price) : ticker ? Number(ticker.ask) : 0;
  const notional = reference * Number(quantity || 0);
  const cost = isFutures && leverage ? notional / leverage : notional;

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
        text: order.status === 'FILLED' ? `Filled at ${formatNumber(order.avgFillPrice, 2, 2)}` : 'Order placed',
      });
      setQuantity('');
    } catch (error) {
      setNotice({ ok: false, text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const invalid = !quantity || Number(quantity) <= 0 || (type === 'LIMIT' && (!price || Number(price) <= 0));

  return (
    <form className="flex flex-col gap-3 p-3" onSubmit={(event: FormEvent) => event.preventDefault()}>
      <div className="grid grid-cols-2 gap-1 rounded bg-ink p-1">
        {(['LIMIT', 'MARKET'] as const).map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setType(option)}
            className={`rounded py-1.5 text-sm ${type === option ? 'bg-raised text-text' : 'text-muted'}`}
          >
            {option === 'LIMIT' ? 'Limit' : 'Market'}
          </button>
        ))}
      </div>

      {isFutures && leverage !== undefined && (
        <div>
          <label className="label" htmlFor="leverage">
            Leverage (isolated)
          </label>
          <select
            id="leverage"
            className="field"
            value={leverage}
            onChange={(event) =>
              onLeverageChange?.(Number(event.target.value)).catch((error) => setNotice({ ok: false, text: (error as Error).message }))
            }
          >
            {[1, 2, 3, 5, 10, 15, 20].filter((x) => x <= info.maxLeverage).map((x) => (
              <option key={x} value={x}>
                {x}x
              </option>
            ))}
          </select>
        </div>
      )}

      {type === 'LIMIT' && (
        <div>
          <label className="label" htmlFor="price">
            Price ({info.quoteAsset})
          </label>
          <div className="flex gap-2">
            <input
              id="price"
              className="field num"
              inputMode="decimal"
              placeholder={ticker?.bid ?? '0.00'}
              value={price}
              onChange={(event) => setPrice(event.target.value.trim())}
            />
            <button type="button" className="btn text-xs" disabled={!ticker} onClick={() => ticker && setPrice(ticker.bid)}>
              Bid
            </button>
          </div>
        </div>
      )}

      <div>
        <label className="label" htmlFor="quantity">
          Amount ({info.baseAsset}), step {info.stepSize}
        </label>
        <input
          id="quantity"
          className="field num"
          inputMode="decimal"
          placeholder="0.00"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value.trim())}
        />
      </div>

      <dl className="grid grid-cols-2 gap-y-1 text-xs text-muted">
        <dt>Available</dt>
        <dd className="num text-right text-text">
          {formatNumber(available(info.quoteAsset), 2, 2)} {info.quoteAsset}
        </dd>
        {!isFutures && (
          <>
            <dt />
            <dd className="num text-right text-text">
              {formatNumber(available(info.baseAsset), 6)} {info.baseAsset}
            </dd>
          </>
        )}
        <dt>{isFutures ? 'Margin required' : 'Order value'}</dt>
        <dd className="num text-right text-text">
          {formatNumber(cost, 2, 2)} {info.quoteAsset}
        </dd>
      </dl>

      {isFutures && (
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={reduceOnly} onChange={(event) => setReduceOnly(event.target.checked)} />
          Reduce only
        </label>
      )}

      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="btn btn-up" disabled={busy || invalid} onClick={() => submit('BUY')}>
          {isFutures ? 'Buy / Long' : `Buy ${info.baseAsset}`}
        </button>
        <button type="button" className="btn btn-down" disabled={busy || invalid} onClick={() => submit('SELL')}>
          {isFutures ? 'Sell / Short' : `Sell ${info.baseAsset}`}
        </button>
      </div>

      <p role="status" className={`min-h-5 text-sm ${notice?.ok ? 'text-up' : 'text-down'}`}>
        {notice?.text}
      </p>
    </form>
  );
}
