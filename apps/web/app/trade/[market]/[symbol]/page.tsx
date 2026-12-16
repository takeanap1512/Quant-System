'use client';

import { notFound, useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { OrderForm, SymbolInfo } from '@/components/OrderForm';
import { PriceChart } from '@/components/PriceChart';
import { api } from '@/lib/api';
import { formatNumber, formatPrice, formatTime, signClass } from '@/lib/format';
import { useRequireAuth, useResource } from '@/lib/hooks';
import { useChannel, useTicker } from '@/lib/realtime';

interface Order {
  id: string;
  market: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  type: string;
  price: string | null;
  quantity: string;
  avgFillPrice: string | null;
  reduceOnly: boolean;
  status: string;
  createdAt: string;
}

interface Trade {
  id: string;
  market: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  price: string;
  quantity: string;
  fee: string;
  feeAsset: string;
  realizedPnl: string;
  executedAt: string;
}

interface Position {
  symbol: string;
  quantity: string;
  entryPrice: string;
  leverage: number;
  margin: string;
  liquidationPrice: string | null;
  markPrice: string | null;
  unrealizedPnl: string | null;
}

interface MarkData {
  markPrice: string;
  fundingRate: string;
  nextFundingTime: number;
}

const sideClass = (side: string) => (side === 'BUY' ? 'text-up' : 'text-down');

export default function TradePage() {
  const params = useParams<{ market: string; symbol: string }>();
  const router = useRouter();
  const ready = useRequireAuth();
  const market = params.market === 'futures' ? 'FUTURES' : params.market === 'spot' ? 'SPOT' : null;
  if (!market) notFound();
  const symbol = params.symbol.toUpperCase();
  const isFutures = market === 'FUTURES';

  const [tab, setTab] = useState<'open' | 'positions' | 'trades'>(isFutures ? 'positions' : 'open');
  const [mark, setMark] = useState<MarkData | null>(null);
  const ticker = useTicker(market, symbol);
  useChannel(isFutures ? `mark:${symbol}` : null, setMark);

  const symbols = useResource<SymbolInfo[]>('/market/symbols');
  const balances = useResource<any[]>(ready ? '/wallet/balances' : null, ['account']);
  const openOrders = useResource<Order[]>(ready ? `/orders?status=OPEN&market=${market}` : null, ['order']);
  const trades = useResource<Trade[]>(ready ? '/trades' : null, ['order']);
  const positions = useResource<Position[]>(ready && isFutures ? '/futures/positions' : null, ['account']);

  const marketSymbols = symbols.data?.filter((s) => s.market === market) ?? [];
  const info = marketSymbols.find((s) => s.symbol === symbol);
  const position = positions.data?.find((p) => p.symbol === symbol);
  const openPositions = positions.data?.filter((p) => Number(p.quantity) !== 0) ?? [];
  const marketTrades = trades.data?.filter((t) => t.market === market) ?? [];

  if (symbols.data && !info) notFound();

  async function cancel(id: string) {
    await api(`/orders/${id}`, { method: 'DELETE' }).catch(() => undefined);
    void openOrders.reload();
  }

  async function closePosition(target: Position) {
    const quantity = Number(target.quantity);
    await api('/orders', {
      body: {
        clientOrderId: `web-${crypto.randomUUID()}`,
        market: 'FUTURES',
        symbol: target.symbol,
        side: quantity > 0 ? 'SELL' : 'BUY',
        type: 'MARKET',
        quantity: target.quantity.replace('-', ''),
        reduceOnly: true,
      },
    }).catch((error) => alert((error as Error).message));
  }

  // Unrealized PnL follows the live mark price between server refreshes.
  const livePnl = (p: Position) => {
    const price = p.symbol === symbol && mark ? Number(mark.markPrice) : p.markPrice ? Number(p.markPrice) : null;
    return price === null ? null : (price - Number(p.entryPrice)) * Number(p.quantity);
  };

  const tabs = [
    ...(isFutures ? [{ id: 'positions' as const, label: `Positions (${openPositions.length})` }] : []),
    { id: 'open' as const, label: `Open orders (${openOrders.data?.length ?? 0})` },
    { id: 'trades' as const, label: 'Trade history' },
  ];

  return (
    <div className="grid gap-2 p-2 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section className="panel flex flex-wrap items-center gap-x-6 gap-y-2 px-3 py-2 lg:col-span-2">
        <select
          aria-label="Symbol"
          className="field !w-auto font-semibold"
          value={symbol}
          onChange={(event) => router.push(`/trade/${params.market}/${event.target.value}`)}
        >
          {(marketSymbols.length > 0 ? marketSymbols.map((s) => s.symbol) : [symbol]).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <Stat label="Bid" value={formatPrice(ticker?.bid)} className="text-up" />
        <Stat label="Ask" value={formatPrice(ticker?.ask)} className="text-down" />
        {isFutures && (
          <>
            <Stat label="Mark" value={formatPrice(mark?.markPrice)} />
            <Stat
              label="Funding / next"
              value={mark ? `${(Number(mark.fundingRate) * 100).toFixed(4)}% / ${new Date(mark.nextFundingTime).toLocaleTimeString('en-GB')}` : '-'}
            />
          </>
        )}
        {!ticker && <span className="text-xs text-muted">Waiting for live price…</span>}
      </section>

      <section className="panel h-[420px] overflow-hidden lg:h-[520px]">
        <PriceChart market={market} symbol={symbol} ticker={ticker} />
      </section>

      <section className="panel">
        {info ? (
          <OrderForm
            info={info}
            ticker={ticker}
            balances={balances.data ?? []}
            leverage={isFutures ? (position?.leverage ?? 10) : undefined}
            onLeverageChange={async (leverage) => {
              await api('/futures/leverage', { body: { symbol, leverage } });
              await positions.reload();
            }}
          />
        ) : (
          <p className="p-3 text-muted">Loading…</p>
        )}
      </section>

      <section className="panel overflow-hidden lg:col-span-2">
        <div className="flex border-b border-line">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`border-b-2 px-4 py-2.5 text-sm ${tab === t.id ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto">
          {tab === 'positions' && (
            <table className="table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Size</th>
                  <th>Entry</th>
                  <th>Mark</th>
                  <th>Liq. price</th>
                  <th>Margin</th>
                  <th>Unrealized PnL</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {openPositions.map((p) => {
                  const pnl = livePnl(p);
                  return (
                    <tr key={p.symbol}>
                      <td>
                        {p.symbol} <span className="text-muted">{p.leverage}x</span>
                      </td>
                      <td className={`num ${signClass(p.quantity)}`}>{formatNumber(p.quantity, 4)}</td>
                      <td className="num">{formatPrice(p.entryPrice)}</td>
                      <td className="num">{formatPrice(p.symbol === symbol && mark ? mark.markPrice : p.markPrice)}</td>
                      <td className="num text-accent">{formatPrice(p.liquidationPrice)}</td>
                      <td className="num">{formatNumber(p.margin, 2, 2)}</td>
                      <td className={`num ${signClass(pnl)}`}>{pnl === null ? '-' : formatNumber(pnl, 2, 2)}</td>
                      <td className="text-right">
                        <button className="btn !py-1 text-xs" onClick={() => closePosition(p)}>
                          Close at market
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {openPositions.length === 0 && <Empty columns={8} text="No open positions" />}
              </tbody>
            </table>
          )}

          {tab === 'open' && (
            <table className="table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th>Price</th>
                  <th>Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {openOrders.data?.map((order) => (
                  <tr key={order.id}>
                    <td className="num text-muted">{formatTime(order.createdAt)}</td>
                    <td>{order.symbol}</td>
                    <td className={sideClass(order.side)}>
                      {order.side} {order.reduceOnly && <span className="text-muted">(reduce)</span>}
                    </td>
                    <td className="num">{formatPrice(order.price)}</td>
                    <td className="num">{formatNumber(order.quantity)}</td>
                    <td className="text-right">
                      <button className="btn !py-1 text-xs" onClick={() => cancel(order.id)}>
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
                {openOrders.data?.length === 0 && <Empty columns={6} text="No open orders" />}
              </tbody>
            </table>
          )}

          {tab === 'trades' && (
            <table className="table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th>Price</th>
                  <th>Amount</th>
                  <th>Fee</th>
                  {isFutures && <th>Realized PnL</th>}
                </tr>
              </thead>
              <tbody>
                {marketTrades.map((trade) => (
                  <tr key={trade.id}>
                    <td className="num text-muted">{formatTime(trade.executedAt)}</td>
                    <td>{trade.symbol}</td>
                    <td className={sideClass(trade.side)}>{trade.side}</td>
                    <td className="num">{formatPrice(trade.price)}</td>
                    <td className="num">{formatNumber(trade.quantity)}</td>
                    <td className="num text-muted">
                      {formatNumber(trade.fee)} {trade.feeAsset}
                    </td>
                    {isFutures && <td className={`num ${signClass(trade.realizedPnl)}`}>{formatNumber(trade.realizedPnl, 2, 2)}</td>}
                  </tr>
                ))}
                {marketTrades.length === 0 && <Empty columns={7} text="No trades yet" />}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value, className = '' }: { label: string; value: string; className?: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className={`num text-base ${className}`}>{value}</div>
    </div>
  );
}

function Empty({ columns, text }: { columns: number; text: string }) {
  return (
    <tr>
      <td colSpan={columns} className="!py-8 text-center text-muted">
        {text}
      </td>
    </tr>
  );
}
