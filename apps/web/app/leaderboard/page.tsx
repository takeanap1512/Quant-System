'use client';

import { useEffect } from 'react';
import { formatNumber, signClass } from '@/lib/format';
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
    const timer = setInterval(() => void board.reload(), 15_000);
    return () => clearInterval(timer);
  }, [board.reload]);

  return (
    <div className="mx-auto max-w-4xl p-2">
      <section className="panel overflow-x-auto">
        <div className="border-b border-line px-4 py-3">
          <h1 className="font-semibold">Leaderboard</h1>
          <p className="text-sm text-muted">Ranked by total profit: realized plus unrealized, across spot and futures.</p>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>#</th>
              <th>Trader</th>
              <th>Equity (USDT)</th>
              <th>PnL (USDT)</th>
              <th>Return</th>
            </tr>
          </thead>
          <tbody>
            {board.data?.map((row) => (
              <tr key={row.rank}>
                <td className="num text-muted">{row.rank}</td>
                <td>{row.trader}</td>
                <td className="num">{formatNumber(row.equity, 2, 2)}</td>
                <td className={`num ${signClass(row.pnl)}`}>{formatNumber(row.pnl, 2, 2)}</td>
                <td className={`num ${signClass(row.pnlPercent)}`}>{formatNumber(row.pnlPercent, 2, 2)}%</td>
              </tr>
            ))}
            {board.data?.length === 0 && (
              <tr>
                <td colSpan={5} className="!py-8 text-center text-muted">
                  No traders yet
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {board.error && <p className="p-4 text-sm text-down">{board.error}</p>}
      </section>
    </div>
  );
}
