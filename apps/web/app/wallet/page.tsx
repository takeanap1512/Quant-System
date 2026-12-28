'use client';

import { AlertCircle, ArrowLeftRight, CheckCircle2 } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { InlineError, TableEmpty, TableSkeleton } from '@/components/BrandMark';
import { api } from '@/lib/api';
import { formatAssetAmount, formatNumber, formatSignedNumber, formatTime, signClass } from '@/lib/format';
import { useRequireAuth, useResource } from '@/lib/hooks';

interface Balance {
  walletType: 'SPOT' | 'FUTURES';
  asset: string;
  available: string;
  locked: string;
}

interface LedgerRow {
  id: string;
  walletType: string;
  asset: string;
  bucket: string;
  amount: string;
  balanceAfter: string;
  entryType: string;
  createdAt: string;
}

const ENTRY_LABELS: Record<string, string> = {
  DEPOSIT: 'Deposit',
  TRANSFER: 'Transfer',
  ORDER_LOCK: 'Order reserved',
  ORDER_UNLOCK: 'Order released',
  TRADE_SETTLE: 'Trade',
  FEE: 'Fee',
  MARGIN: 'Margin',
  REALIZED_PNL: 'Realized PnL',
  FUNDING: 'Funding',
  LIQUIDATION: 'Liquidation',
};

const QUICK_PCTS = [25, 50, 75, 100];

export default function WalletPage() {
  const ready = useRequireAuth();
  const balances = useResource<Balance[]>(ready ? '/wallet/balances' : null, ['account']);
  const ledger = useResource<LedgerRow[]>(ready ? '/wallet/ledger?limit=100' : null, ['account']);

  const [from, setFrom] = useState<'SPOT' | 'FUTURES'>('SPOT');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const to = from === 'SPOT' ? 'FUTURES' : 'SPOT';
  const sourceAvailable = balances.data?.find((b) => b.walletType === from && b.asset === 'USDT')?.available ?? '0';
  const sourceNum = Number(sourceAvailable);

  const spotUsdt = balances.data?.find((b) => b.walletType === 'SPOT' && b.asset === 'USDT');
  const futuresUsdt = balances.data?.find((b) => b.walletType === 'FUTURES' && b.asset === 'USDT');
  const spotTotal = spotUsdt ? Number(spotUsdt.available) + Number(spotUsdt.locked) : null;
  const futuresTotal = futuresUsdt ? Number(futuresUsdt.available) + Number(futuresUsdt.locked) : null;
  const totalUsdt = spotTotal !== null || futuresTotal !== null ? (spotTotal ?? 0) + (futuresTotal ?? 0) : null;
  const lockedUsdt = spotUsdt || futuresUsdt ? Number(spotUsdt?.locked ?? 0) + Number(futuresUsdt?.locked ?? 0) : null;

  function applyPercent(pct: number) {
    if (!Number.isFinite(sourceNum) || sourceNum <= 0) return;
    if (pct === 100) {
      setAmount(sourceAvailable);
      return;
    }
    setAmount((Math.floor(sourceNum * (pct / 100) * 100) / 100).toFixed(2));
  }

  async function transfer(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      await api('/wallet/transfer', { body: { from, to, asset: 'USDT', amount } });
      setNotice({
        ok: true,
        text: `Transferred ${formatNumber(amount, 2, 2)} USDT to ${to === 'SPOT' ? 'Spot' : 'Futures'}`,
      });
      setAmount('');
      void balances.reload();
      void ledger.reload();
    } catch (error) {
      setNotice({ ok: false, text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-shell page-enter flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="page-title">Wallet</h1>
        <p className="text-sm text-muted">Spot and perpetual-futures balances with double-entry ledger history</p>
      </div>

      <section aria-label="USDT balance summary" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="stat-card">
          <p className="text-xs text-muted">Total USDT</p>
          <p className="stat-value mt-2">{totalUsdt === null ? '-' : formatNumber(totalUsdt, 2, 2)}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs text-muted">Spot USDT</p>
          <p className="stat-value mt-2">{spotTotal === null ? '-' : formatNumber(spotTotal, 2, 2)}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs text-muted">Futures USDT</p>
          <p className="stat-value mt-2">{futuresTotal === null ? '-' : formatNumber(futuresTotal, 2, 2)}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs text-muted">In orders / margin</p>
          <p className="stat-value mt-2 text-secondary">{lockedUsdt === null ? '-' : formatNumber(lockedUsdt, 2, 2)}</p>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="panel overflow-hidden">
          <div className="panel-header">
            <h2 className="section-title">Balances</h2>
            {balances.data && <span className="num text-xs text-muted">{balances.data.length} accounts</span>}
          </div>
          {balances.error && <InlineError message={balances.error} onRetry={() => void balances.reload()} />}
          <div tabIndex={0} role="region" aria-label="Wallet balances" className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th>Asset</th>
                  <th className="col-num">Available</th>
                  <th className="col-num">In orders / margin</th>
                </tr>
              </thead>
              <tbody>
                {balances.data === null && !balances.error && <TableSkeleton colSpan={4} rows={4} />}
                {balances.data?.map((b) => (
                  <tr key={`${b.walletType}-${b.asset}`}>
                    <td>
                      <span className={`tag ${b.walletType === 'FUTURES' ? 'tag-accent' : ''}`}>
                        {b.walletType === 'SPOT' ? 'Spot' : 'Futures'}
                      </span>
                    </td>
                    <td className="font-medium text-text">{b.asset}</td>
                    <td className="col-num">{formatAssetAmount(b.asset, b.available)}</td>
                    <td className="col-num text-muted">{formatAssetAmount(b.asset, b.locked)}</td>
                  </tr>
                ))}
                {balances.data?.length === 0 && (
                  <TableEmpty colSpan={4} title="No balances found" description="Account balances appear here once created." />
                )}
              </tbody>
            </table>
          </div>
        </section>

        <form onSubmit={transfer} className="panel flex flex-col gap-4 self-start p-5">
          <div>
            <h2 className="section-title">Transfer USDT</h2>
            <p className="mt-1 text-xs text-muted">Move collateral between Spot and Futures wallets</p>
          </div>

          <div className="flex items-center gap-2 rounded-lg border border-line bg-shell p-1.5">
            <div className="flex-1 rounded-md bg-raised px-3 py-2 text-center">
              <span className="block text-[11px] text-muted">From</span>
              <span className="text-sm font-medium text-text">{from === 'SPOT' ? 'Spot' : 'Futures'}</span>
            </div>
            <button
              type="button"
              onClick={() => setFrom(to)}
              aria-label="Swap transfer direction"
              className="btn btn-sm h-8 w-8 shrink-0 p-0"
            >
              <ArrowLeftRight className="h-4 w-4 text-accent" strokeWidth={1.5} aria-hidden="true" />
            </button>
            <div className="flex-1 rounded-md bg-raised px-3 py-2 text-center">
              <span className="block text-[11px] text-muted">To</span>
              <span className="text-sm font-medium text-text">{to === 'SPOT' ? 'Spot' : 'Futures'}</span>
            </div>
          </div>

          <div>
            <div className="label">
              <label htmlFor="amount">Amount (USDT)</label>
              <span className="num text-secondary">Avail. {formatNumber(sourceAvailable, 2, 2)}</span>
            </div>
            <input
              id="amount"
              className="field num"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value.trim())}
            />
            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {QUICK_PCTS.map((pct) => (
                <button
                  key={pct}
                  type="button"
                  disabled={!Number.isFinite(sourceNum) || sourceNum <= 0}
                  onClick={() => applyPercent(pct)}
                  className="num h-7 rounded-md border border-line bg-shell text-[11px] text-secondary transition-colors hover:border-line-strong hover:text-text disabled:opacity-40"
                >
                  {pct === 100 ? 'Max' : `${pct}%`}
                </button>
              ))}
            </div>
          </div>

          <button type="submit" className="btn btn-accent btn-lg w-full" disabled={busy || !amount || Number(amount) <= 0}>
            {busy ? 'Transferring...' : `Transfer to ${to === 'SPOT' ? 'Spot' : 'Futures'}`}
          </button>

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
      </div>

      <section className="panel overflow-hidden">
        <div className="panel-header">
          <h2 className="section-title">Ledger history</h2>
          <span className="num text-xs text-muted">Latest 100 entries</span>
        </div>
        {ledger.error && <InlineError message={ledger.error} onRetry={() => void ledger.reload()} />}
        <div tabIndex={0} role="region" aria-label="Ledger history" className="table-wrap max-h-[480px]">
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Type</th>
                <th>Wallet</th>
                <th>Asset</th>
                <th className="col-num">Change</th>
                <th className="col-num">Balance after</th>
              </tr>
            </thead>
            <tbody>
              {ledger.data === null && !ledger.error && <TableSkeleton colSpan={6} rows={6} />}
              {ledger.data?.map((row) => (
                <tr key={row.id}>
                  <td className="num text-muted">{formatTime(row.createdAt)}</td>
                  <td className="font-medium text-text">{ENTRY_LABELS[row.entryType] ?? row.entryType}</td>
                  <td className="text-secondary">
                    {row.walletType === 'SPOT' ? 'Spot' : 'Futures'} ·{' '}
                    <span className="text-muted">{row.bucket === 'AVAILABLE' ? 'available' : 'locked'}</span>
                  </td>
                  <td>{row.asset}</td>
                  <td className={`col-num ${signClass(row.amount)}`}>
                    {formatSignedNumber(row.amount, row.asset === 'USDT' ? 2 : 6, row.asset === 'USDT' ? 2 : 0)}
                  </td>
                  <td className="col-num">{formatAssetAmount(row.asset, row.balanceAfter)}</td>
                </tr>
              ))}
              {ledger.data?.length === 0 && (
                <TableEmpty colSpan={6} title="No ledger entries yet" description="Deposits, transfers, trades, fees, and funding entries are recorded here." />
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
