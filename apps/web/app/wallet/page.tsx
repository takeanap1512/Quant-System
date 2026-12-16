'use client';

import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { formatNumber, formatTime, signClass } from '@/lib/format';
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

export default function WalletPage() {
  const ready = useRequireAuth();
  const balances = useResource<Balance[]>(ready ? '/wallet/balances' : null, ['account']);
  const ledger = useResource<LedgerRow[]>(ready ? '/wallet/ledger?limit=100' : null, ['account']);

  const [from, setFrom] = useState<'SPOT' | 'FUTURES'>('SPOT');
  const [amount, setAmount] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const to = from === 'SPOT' ? 'FUTURES' : 'SPOT';
  const sourceAvailable = balances.data?.find((b) => b.walletType === from && b.asset === 'USDT')?.available ?? '0';

  async function transfer(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    try {
      await api('/wallet/transfer', { body: { from, to, asset: 'USDT', amount } });
      setNotice({ ok: true, text: `Moved ${amount} USDT to ${to.toLowerCase()}` });
      setAmount('');
      void balances.reload();
      void ledger.reload();
    } catch (error) {
      setNotice({ ok: false, text: (error as Error).message });
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl gap-2 p-2 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section className="panel overflow-x-auto">
        <h1 className="border-b border-line px-4 py-3 font-semibold">Balances</h1>
        <table className="table">
          <thead>
            <tr>
              <th>Wallet</th>
              <th>Asset</th>
              <th>Available</th>
              <th>In orders / margin</th>
            </tr>
          </thead>
          <tbody>
            {balances.data?.map((b) => (
              <tr key={`${b.walletType}-${b.asset}`}>
                <td>{b.walletType === 'SPOT' ? 'Spot' : 'Futures'}</td>
                <td>{b.asset}</td>
                <td className="num">{formatNumber(b.available)}</td>
                <td className="num text-muted">{formatNumber(b.locked)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <form onSubmit={transfer} className="panel flex flex-col gap-3 p-4">
        <h2 className="font-semibold">Transfer USDT</h2>
        <div className="flex items-center gap-2 text-sm">
          <span className="rounded bg-raised px-2 py-1">{from === 'SPOT' ? 'Spot' : 'Futures'}</span>
          <button type="button" className="btn !px-2 !py-1 text-xs" onClick={() => setFrom(to)} aria-label="Swap direction">
            ⇄
          </button>
          <span className="rounded bg-raised px-2 py-1">{to === 'SPOT' ? 'Spot' : 'Futures'}</span>
        </div>
        <div>
          <label className="label" htmlFor="amount">
            Amount (available {formatNumber(sourceAvailable, 2, 2)})
          </label>
          <div className="flex gap-2">
            <input id="amount" className="field num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.trim())} />
            <button type="button" className="btn text-xs" onClick={() => setAmount(sourceAvailable)}>
              Max
            </button>
          </div>
        </div>
        <button className="btn btn-accent" disabled={!amount || Number(amount) <= 0}>
          Transfer
        </button>
        <p role="status" className={`min-h-5 text-sm ${notice?.ok ? 'text-up' : 'text-down'}`}>
          {notice?.text}
        </p>
      </form>

      <section className="panel overflow-x-auto lg:col-span-2">
        <h2 className="border-b border-line px-4 py-3 font-semibold">Ledger history</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Type</th>
              <th>Wallet</th>
              <th>Asset</th>
              <th>Change</th>
              <th>Balance after</th>
            </tr>
          </thead>
          <tbody>
            {ledger.data?.map((row) => (
              <tr key={row.id}>
                <td className="num text-muted">{formatTime(row.createdAt)}</td>
                <td>{ENTRY_LABELS[row.entryType] ?? row.entryType}</td>
                <td className="text-muted">
                  {row.walletType === 'SPOT' ? 'Spot' : 'Futures'} · {row.bucket === 'AVAILABLE' ? 'available' : 'locked'}
                </td>
                <td>{row.asset}</td>
                <td className={`num ${signClass(row.amount)}`}>{formatNumber(row.amount)}</td>
                <td className="num">{formatNumber(row.balanceAfter)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
