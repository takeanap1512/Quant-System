'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { signOut } from '@/lib/api';
import { useAuth } from '@/lib/hooks';
import { useConnectionStatus } from '@/lib/realtime';

const LINKS = [
  { href: '/trade/spot/BTCUSDT', match: '/trade/spot', label: 'Spot' },
  { href: '/trade/futures/BTCUSDT', match: '/trade/futures', label: 'Futures' },
  { href: '/wallet', match: '/wallet', label: 'Wallet' },
  { href: '/api-keys', match: '/api-keys', label: 'API keys' },
  { href: '/leaderboard', match: '/leaderboard', label: 'Leaderboard' },
];

export function Nav() {
  const pathname = usePathname();
  const router = useRouter();
  const auth = useAuth();
  const connected = useConnectionStatus();

  return (
    <header className="flex items-center gap-1 border-b border-line bg-panel px-4">
      <Link href="/" className="mr-4 py-3 font-semibold tracking-tight">
        QTS <span className="font-normal text-muted">paper</span>
      </Link>
      <nav className="flex flex-1 items-center overflow-x-auto">
        {LINKS.map((link) => {
          const active = pathname.startsWith(link.match);
          return (
            <Link
              key={link.href}
              href={link.href}
              className={`whitespace-nowrap border-b-2 px-3 py-3 ${active ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text'}`}
            >
              {link.label}
            </Link>
          );
        })}
      </nav>
      <span className="hidden items-center gap-2 text-xs text-muted sm:flex" title={connected ? 'Live prices connected' : 'Reconnecting'}>
        <span className={`h-2 w-2 rounded-full ${connected ? 'bg-up' : 'bg-down'}`} />
        {connected ? 'Live' : 'Offline'}
      </span>
      {auth === 'signed-in' && (
        <button
          className="btn ml-3 !py-1.5 text-sm"
          onClick={async () => {
            await signOut();
            router.push('/login');
          }}
        >
          Sign out
        </button>
      )}
      {auth === 'signed-out' && (
        <Link href="/login" className="btn btn-accent ml-3 !py-1.5 text-sm">
          Sign in
        </Link>
      )}
    </header>
  );
}
