'use client';

import { ChevronDown } from 'lucide-react';
import { notFound, useParams, useRouter } from 'next/navigation';
import { KeyboardEvent, useEffect, useState } from 'react';
import { InlineError, TableEmpty, TableSkeleton } from '@/components/BrandMark';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { OrderForm, SymbolInfo } from '@/components/OrderForm';
import { PriceChart } from '@/components/PriceChart';
import { api } from '@/lib/api';
import {
  formatCountdown,
  formatNumber,
  formatPrice,
  formatSignedNumber,
  formatSpread,
  formatTime,
  signClass,
} from '@/lib/format';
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

type TabId = 'open' | 'positions' | 'trades';

const sideClass = (side: string) => (side === 'BUY' ? 'text-up' : 'text-down');

export default function TradePage() {
  const params = useParams<{ market: string; symbol: string }>();
  const router = useRouter();
  const ready = useRequireAuth();
  const market = params.market === 'futures' ? 'FUTURES' : params.market === 'spot' ? 'SPOT' : null;
  if (!market) notFound();
  const symbol = params.symbol.toUpperCase();
  const isFutures = market === 'FUTURES';

  const [tab, setTab] = useState<TabId>(isFutures ? 'positions' : 'open');
  const [mark, setMark] = useState<MarkData | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [closingTarget, setClosingTarget] = useState<Position | null>(null);
  const [closingBusy, setClosingBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const ticker = useTicker(market, symbol);
  useChannel(isFutures ? `mark:${symbol}` : null, setMark);

  useEffect(() => {
    if (!isFutures && tab === 'positions') setTab('open');
  }, [isFutures, tab]);

  useEffect(() => {
    if (!isFutures) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isFutures]);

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
  const spread = formatSpread(ticker?.bid, ticker?.ask);

  if (symbols.data && !info) notFound();

  function refreshAccountData() {
    void balances.reload();
    void openOrders.reload();
    void trades.reload();
    if (isFutures) void positions.reload();
  }

  async function cancel(id: string) {
    setActionError(null);
    try {
      await api(`/orders/${id}`, { method: 'DELETE' });
      void openOrders.reload();
    } catch (error) {
      setActionError((error as Error).message);
    }
  }

  async function confirmClosePosition() {
    if (!closingTarget) return;
    setClosingBusy(true);
    setActionError(null);
    const quantity = Number(closingTarget.quantity);
    try {
      await api('/orders', {
        body: {
          clientOrderId: `web-${crypto.randomUUID()}`,
          market: 'FUTURES',
          symbol: closingTarget.symbol,
          side: quantity > 0 ? 'SELL' : 'BUY',
          type: 'MARKET',
          quantity: closingTarget.quantity.replace('-', ''),
          reduceOnly: true,
        },
      });
      refreshAccountData();
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setClosingBusy(false);
      setClosingTarget(null);
    }
  }

  const livePnl = (p: Position) => {
    const price = p.symbol === symbol && mark ? Number(mark.markPrice) : p.markPrice ? Number(p.markPrice) : null;
    return price === null ? null : (price - Number(p.entryPrice)) * Number(p.quantity);
  };

  const tabs: { id: TabId; label: string; count?: number }[] = [
    ...(isFutures ? [{ id: 'positions' as const, label: 'Positions', count: openPositions.length }] : []),
    { id: 'open', label: 'Open orders', count: openOrders.data?.length ?? 0 },
    { id: 'trades', label: 'Trade history', count: trades.data ? marketTrades.length : undefined },
  ];

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else return;
    event.preventDefault();
    setTab(tabs[nextIndex].id);
    const container = event.currentTarget.parentElement;
    const buttons = container?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons?.[nextIndex]?.focus();
  }

  const tradeColCount = isFutures ? 7 : 6;

  return (
    <div className="trade-shell page-enter grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="panel flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 lg:col-span-2">
        <div className="flex items-center gap-3">
          <div className="relative flex items-center">
            <select
              aria-label="Trading symbol"
              className="field field-sm num appearance-none pr-8 font-medium"
              value={symbol}
              onChange={(event) => router.push(`/trade/${params.market}/${event.target.value}`)}
            >
              {(marketSymbols.length > 0 ? marketSymbols.map((s) => s.symbol) : [symbol]).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-muted" strokeWidth={1.5} aria-hidden="true" />
          </div>
          <span className={`tag ${isFutures ? 'tag-accent' : ''}`}>
            {isFutures ? 'Perp' : 'Spot'}
          </span>
        </div>

        <div className="hidden h-7 w-px bg-line sm:block" aria-hidden="true" />

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <TickerStat label="Bid" value={formatPrice(ticker?.bid)} className="text-up" />
          <TickerStat label="Ask" value={formatPrice(ticker?.ask)} className="text-down" />
          <TickerStat
            label="Spread"
            value={spread ? `${spread.absolute} (${spread.bps} bps)` : '-'}
            className="text-secondary"
          />
          {isFutures && (
            <>
              <TickerStat label="Mark" value={formatPrice(mark?.markPrice)} className="text-text" />
              <TickerStat
                label="Funding / next"
                value={
                  mark
                    ? `${(Number(mark.fundingRate) * 100).toFixed(4)}% · ${formatCountdown(mark.nextFundingTime, nowMs)}`
                    : '-'
                }
                className={mark ? (Number(mark.fundingRate) >= 0 ? 'text-accent' : 'text-up') : 'text-secondary'}
              />
            </>
          )}
        </div>

        {!ticker && (
          <span className="ml-auto inline-flex items-center gap-2 text-xs text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-muted" aria-hidden="true" />
            Awaiting feed
          </span>
        )}
      </section>

      <section className="panel h-[440px] overflow-hidden lg:h-[580px]">
        <PriceChart market={market} symbol={symbol} ticker={ticker} />
      </section>

      <section className="panel flex flex-col lg:min-h-[580px]">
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
            onOrderSubmitted={refreshAccountData}
          />
        ) : symbols.error ? (
          <div className="p-4">
            <InlineError message={symbols.error} onRetry={() => void symbols.reload()} />
          </div>
        ) : (
          <div className="flex flex-col gap-4 p-4" aria-hidden="true">
            <span className="skeleton-bar h-8 w-full" />
            <span className="skeleton-bar h-10 w-full" />
            <span className="skeleton-bar h-10 w-full" />
            <span className="skeleton-bar h-24 w-full" />
          </div>
        )}
      </section>

      <section className="panel overflow-hidden lg:col-span-2">
        <div role="tablist" aria-label="Account activity" className="flex overflow-x-auto border-b border-line px-2">
          {tabs.map((t, index) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              className="tab-btn"
            >
              <span>{t.label}</span>
              {t.count !== undefined && <span className="num text-xs text-muted">{t.count}</span>}
            </button>
          ))}
        </div>

        {actionError && <InlineError message={actionError} />}

        <div tabIndex={0} role="region" aria-labelledby={`tab-${tab}`} className="table-wrap max-h-[420px]">
          {tab === 'positions' && (
            <>
              {positions.error && <InlineError message={positions.error} onRetry={() => void positions.reload()} />}
              <table className="table">
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th className="col-num">Size</th>
                    <th className="col-num">Entry</th>
                    <th className="col-num">Mark</th>
                    <th className="col-num">Liq. price</th>
                    <th className="col-num">Margin</th>
                    <th className="col-num">Unrealized PnL</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.data === null && !positions.error && <TableSkeleton colSpan={8} rows={3} />}
                  {openPositions.map((p) => {
                    const pnl = livePnl(p);
                    return (
                      <tr key={p.symbol}>
                        <td>
                          <span className="font-medium text-text">{p.symbol}</span>
                          <span className="tag tag-accent ml-2 num text-[11px]">{p.leverage}x</span>
                        </td>
                        <td className={`col-num ${signClass(p.quantity)}`}>{formatNumber(p.quantity, 4, 4)}</td>
                        <td className="col-num">{formatPrice(p.entryPrice)}</td>
                        <td className="col-num">{formatPrice(p.symbol === symbol && mark ? mark.markPrice : p.markPrice)}</td>
                        <td className="col-num text-accent">{formatPrice(p.liquidationPrice)}</td>
                        <td className="col-num">{formatNumber(p.margin, 2, 2)}</td>
                        <td className={`col-num ${signClass(pnl)}`}>{pnl === null ? '-' : formatSignedNumber(pnl, 2, 2)}</td>
                        <td className="text-right">
                          <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => setClosingTarget(p)}>
                            Close market
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {positions.data !== null && openPositions.length === 0 && (
                    <TableEmpty colSpan={8} title="No open positions" description="Positions opened on perpetual contracts appear here with live mark PnL." />
                  )}
                </tbody>
              </table>
            </>
          )}

          {tab === 'open' && (
            <>
              {openOrders.error && <InlineError message={openOrders.error} onRetry={() => void openOrders.reload()} />}
              <table className="table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th className="col-num">Price</th>
                    <th className="col-num">Amount</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {openOrders.data === null && !openOrders.error && <TableSkeleton colSpan={6} rows={3} />}
                  {openOrders.data?.map((order) => (
                    <tr key={order.id}>
                      <td className="num text-muted">{formatTime(order.createdAt)}</td>
                      <td className="font-medium text-text">{order.symbol}</td>
                      <td>
                        <span className={sideClass(order.side)}>{order.side}</span>
                        {order.reduceOnly && <span className="ml-2 text-xs text-muted">reduce</span>}
                      </td>
                      <td className="col-num">{formatPrice(order.price)}</td>
                      <td className="col-num">{formatNumber(order.quantity, 6, 0)}</td>
                      <td className="text-right">
                        <button type="button" className="btn btn-sm" onClick={() => cancel(order.id)}>
                          Cancel
                        </button>
                      </td>
                    </tr>
                  ))}
                  {openOrders.data?.length === 0 && (
                    <TableEmpty colSpan={6} title="No open orders" description="Resting limit orders appear here until filled or cancelled." />
                  )}
                </tbody>
              </table>
            </>
          )}

          {tab === 'trades' && (
            <>
              {trades.error && <InlineError message={trades.error} onRetry={() => void trades.reload()} />}
              <table className="table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th className="col-num">Price</th>
                    <th className="col-num">Amount</th>
                    <th className="col-num">Fee</th>
                    {isFutures && <th className="col-num">Realized PnL</th>}
                  </tr>
                </thead>
                <tbody>
                  {trades.data === null && !trades.error && <TableSkeleton colSpan={tradeColCount} rows={3} />}
                  {marketTrades.map((trade) => (
                    <tr key={trade.id}>
                      <td className="num text-muted">{formatTime(trade.executedAt)}</td>
                      <td className="font-medium text-text">{trade.symbol}</td>
                      <td className={sideClass(trade.side)}>{trade.side}</td>
                      <td className="col-num">{formatPrice(trade.price)}</td>
                      <td className="col-num">{formatNumber(trade.quantity, 6, 0)}</td>
                      <td className="col-num text-muted">
                        {formatNumber(trade.fee, 4, 2)} {trade.feeAsset}
                      </td>
                      {isFutures && (
                        <td className={`col-num ${signClass(trade.realizedPnl)}`}>
                          {formatSignedNumber(trade.realizedPnl, 2, 2)}
                        </td>
                      )}
                    </tr>
                  ))}
                  {trades.data !== null && marketTrades.length === 0 && (
                    <TableEmpty colSpan={tradeColCount} title="No trades yet" description="Executed fills for this market are logged here." />
                  )}
                </tbody>
              </table>
            </>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={closingTarget !== null}
        title={closingTarget ? `Close ${closingTarget.symbol} position` : 'Close position'}
        description={
          closingTarget
            ? `Submit a reduce-only market order for ${closingTarget.quantity.replace('-', '')} ${closingTarget.symbol} at the current book price.`
            : ''
        }
        confirmLabel="Close at market"
        tone="danger"
        busy={closingBusy}
        onConfirm={() => void confirmClosePosition()}
        onClose={() => setClosingTarget(null)}
      />
    </div>
  );
}

function TickerStat({ label, value, className = '' }: { label: string; value: string; className?: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-[11px] leading-4 text-muted">{label}</span>
      <span className={`num text-sm font-medium leading-5 ${className}`}>{value}</span>
    </div>
  );
}
