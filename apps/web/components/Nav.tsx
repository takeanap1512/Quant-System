'use client';

import { CandlestickChart, KeyRound, Layers, LogOut, Menu, Trophy, Wallet, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { signOut } from '@/lib/api';
import { useAuth } from '@/lib/hooks';
import { useConnectionStatus } from '@/lib/realtime';
import { BrandMark } from './BrandMark';

const LINKS = [
  { href: '/trade/spot/BTCUSDT', match: '/trade/spot', label: 'Spot', icon: CandlestickChart },
  { href: '/trade/futures/BTCUSDT', match: '/trade/futures', label: 'Futures', icon: Layers },
  { href: '/wallet', match: '/wallet', label: 'Wallet', icon: Wallet },
  { href: '/api-keys', match: '/api-keys', label: 'API keys', icon: KeyRound },
  { href: '/leaderboard', match: '/leaderboard', label: 'Leaderboard', icon: Trophy },
];

export function Nav() {
  const pathname = usePathname();
  const router = useRouter();
  const auth = useAuth();
  const connected = useConnectionStatus();
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const isAuthPage = pathname === '/login' || pathname === '/register';

  function closeMobileMenu() {
    const el = menuRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    if (el?.matches?.(':popover-open')) {
      el.hidePopover?.();
    }
    setMenuOpen(false);
  }

  async function handleSignOut() {
    closeMobileMenu();
    await signOut();
    router.push('/login');
  }

  if (isAuthPage) {
    return (
      <header className="sticky top-0 z-30 h-14 border-b border-line bg-shell">
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between gap-4 px-4 lg:px-6">
          <Link href="/" className="rounded-md py-1">
            <BrandMark />
          </Link>
          <div className="flex items-center gap-3">
            <Link href="/leaderboard" className="btn btn-ghost btn-sm">
              Leaderboard
            </Link>
            <Link href={pathname === '/login' ? '/register' : '/login'} className="btn btn-sm">
              {pathname === '/login' ? 'Create account' : 'Sign in'}
            </Link>
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-shell">
      <div className="mx-auto flex h-full max-w-[1600px] items-center justify-between gap-4 px-4 lg:px-6">
        <div className="flex h-full min-w-0 items-center gap-6">
          <Link href="/" className="shrink-0 rounded-md py-1">
            <BrandMark />
          </Link>

          <nav aria-label="Primary" className="hidden h-full items-center gap-1 md:flex">
            {LINKS.map(({ href, match, label, icon: Icon }) => {
              const active = pathname.startsWith(match);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className="tab-btn h-full px-3"
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-muted'}`}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div
            className="hidden items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-secondary sm:flex"
            title={connected ? 'Market feed connected' : 'Market feed disconnected — reconnecting'}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-up' : 'bg-down'}`}
              aria-hidden="true"
            />
            <span className="num text-[11px]">{connected ? 'Live' : 'Offline'}</span>
          </div>

          {auth === 'signed-in' && (
            <button type="button" className="btn hidden md:inline-flex" onClick={handleSignOut}>
              <LogOut className="h-4 w-4 text-muted" strokeWidth={1.5} aria-hidden="true" />
              Sign out
            </button>
          )}
          {auth === 'signed-out' && (
            <Link href="/login" className="btn btn-accent hidden md:inline-flex">
              Sign in
            </Link>
          )}

          <button
            type="button"
            className="btn md:hidden"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls="mobile-nav-menu"
            {...({ popovertarget: 'mobile-nav-menu', popovertargetaction: 'toggle' } as Record<string, string>)}
          >
            {menuOpen ? (
              <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Menu className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            )}
            <span>Menu</span>
          </button>

          <div
            ref={menuRef}
            id="mobile-nav-menu"
            className="mobile-menu-popover md:hidden"
            {...({ popover: 'auto' } as Record<string, string>)}
            onToggle={(e) => {
              const native = e.nativeEvent as Event & { newState?: string };
              setMenuOpen(native.newState === 'open');
            }}
          >
            <nav aria-label="Mobile" className="flex flex-col gap-1">
              {LINKS.map(({ href, match, label, icon: Icon }) => {
                const active = pathname.startsWith(match);
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    onClick={closeMobileMenu}
                    className={`flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors ${
                      active
                        ? 'bg-raised font-medium text-text'
                        : 'text-secondary hover:bg-raised hover:text-text'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-muted'}`}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    {label}
                  </Link>
                );
              })}
              <div className="my-1 border-t border-line" />
              <div className="flex items-center justify-between px-3 py-2 text-xs text-muted">
                <span>Market feed</span>
                <span className="inline-flex items-center gap-2 text-secondary">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-up' : 'bg-down'}`}
                    aria-hidden="true"
                  />
                  <span className="num">{connected ? 'Live' : 'Offline'}</span>
                </span>
              </div>
              {auth === 'signed-in' && (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="flex h-10 items-center gap-3 rounded-lg px-3 text-left text-sm text-secondary hover:bg-raised hover:text-text"
                >
                  <LogOut className="h-4 w-4 text-muted" strokeWidth={1.5} aria-hidden="true" />
                  Sign out
                </button>
              )}
              {auth === 'signed-out' && (
                <Link
                  href="/login"
                  onClick={closeMobileMenu}
                  className="btn btn-accent mt-1 w-full"
                >
                  Sign in
                </Link>
              )}
            </nav>
          </div>
        </div>
      </div>
    </header>
  );
}
