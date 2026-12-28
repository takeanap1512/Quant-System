'use client';

import { RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { InlineError, TableEmpty, TableSkeleton } from '@/components/BrandMark';
import { formatNumber, formatSignedNumber, formatSignedPercent, signClass } from '@/lib/format';
import { useResource } from '@/lib/hooks';

interface Row {
  rank: number;
  trader: string;
  equity: string;
  pnl: string;
  pnlPercent: string;
}

export default function LeaderboardPage() {
  const board = useResource<Row[]>('/leaderboard');

  useEffect(() => {
    const timer = window.setInterval(() => void board.reload(), 15_000);
    return () => window.clearInterval(timer);
  }, [board.reload]);

  const rows = board.data ?? [];
  const topRow = rows[0];
  const maxAbsReturn = rows.reduce((max, row) => Math.max(max, Math.abs(Number(row.pnlPercent))), 0);

  return (
    <div className="page-shell page-enter flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="page-title">Leaderboard</h1>
          <p className="text-sm text-muted">Ranked by total profit across spot and futures, updated every 15s</p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void board.reload()}>
          <RefreshCw className="h-3.5 w-3.5 text-muted" strokeWidth={1.5} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <section aria-label="Leaderboard summary" className="grid gap-4 sm:grid-cols-3">
        <div className="stat-card">
          <p className="text-xs text-muted">Ranked traders</p>
          <p className="stat-value mt-2">{board.data ? rows.length : '-'}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs text-muted">Top PnL (USDT)</p>
          <p className={`stat-value mt-2 ${topRow ? signClass(topRow.pnl) : 'text-secondary'}`}>
            {topRow ? formatSignedNumber(topRow.pnl, 2, 2) : '-'}
          </p>
        </div>
        <div className="stat-card">
          <p className="text-xs text-muted">Top return</p>
          <p className={`stat-value mt-2 ${topRow ? signClass(topRow.pnlPercent) : 'text-secondary'}`}>
            {topRow ? formatSignedPercent(topRow.pnlPercent, 2) : '-'}
          </p>
        </div>
      </section>

      <section className="panel overflow-hidden">
        <div className="panel-header">
          <h2 className="section-title">Standings</h2>
          <span className="num text-xs text-muted">Top 50</span>
        </div>
        {board.error && <InlineError message={board.error} onRetry={() => void board.reload()} />}
        <div tabIndex={0} role="region" aria-label="Trader rankings" className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="w-16">Rank</th>
                <th>Trader</th>
                <th className="col-num">Equity (USDT)</th>
                <th className="col-num">PnL (USDT)</th>
                <th className="col-num w-52">Return</th>
              </tr>
            </thead>
            <tbody>
              {board.data === null && !board.error && <TableSkeleton colSpan={5} rows={6} />}
              {rows.map((row) => {
                const ret = Number(row.pnlPercent);
                const barWidth = maxAbsReturn > 0 ? Math.min(100, (Math.abs(ret) / maxAbsReturn) * 100) : 0;
                const isTop = row.rank === 1;
                return (
                  <tr key={row.rank}>
                    <td className="num">
                      <span className={isTop ? 'font-medium text-accent' : 'text-muted'}>
                        #{row.rank}
                      </span>
                    </td>
                    <td className="font-medium text-text">{row.trader}</td>
                    <td className="col-num">{formatNumber(row.equity, 2, 2)}</td>
                    <td className={`col-num ${signClass(row.pnl)}`}>{formatSignedNumber(row.pnl, 2, 2)}</td>
                    <td className="col-num">
                      <div className="flex items-center justify-end gap-3">
                        <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-raised sm:block" aria-hidden="true">
                          <div
                            className={`h-full rounded-full ${ret >= 0 ? 'bg-up' : 'bg-down'}`}
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                        <span className={`min-w-[68px] text-right ${signClass(row.pnlPercent)}`}>
                          {formatSignedPercent(row.pnlPercent, 2)}
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {board.data?.length === 0 && (
                <TableEmpty
                  colSpan={5}
                  title="No traders ranked yet"
                  description="Rankings populate as soon as accounts with deposits are valued."
                />
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
