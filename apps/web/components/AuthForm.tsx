'use client';

import { AlertCircle, BookOpen, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { signIn } from '@/lib/api';

const CAPABILITIES = [
  {
    icon: BookOpen,
    title: 'Double-entry virtual ledger',
    description: 'Every balance change, fill, fee, and funding payment is reconciled as a zero-sum transaction.',
  },
  {
    icon: ShieldCheck,
    title: 'Spot and isolated perpetual futures',
    description: 'Trade against live exchange bid/ask quotes with mark-price PnL, leverage controls, and liquidation rules.',
  },
  {
    icon: KeyRound,
    title: 'HMAC-signed bot API',
    description: 'Generate scoped read or trade API keys with optional IP allowlists for automated strategies.',
  },
];

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isRegister = mode === 'register';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(mode, email, password);
      router.push('/trade/spot/BTCUSDT');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="page-enter mx-auto grid min-h-[calc(100vh-56px)] max-w-5xl items-center gap-12 px-4 py-12 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-16 lg:px-6">
      <section className="hidden flex-col gap-8 lg:flex">
        <div>
          <h1 className="max-w-lg text-[36px] font-medium leading-[1.12] tracking-[-0.02em] text-text">
            Crypto paper trading built like an execution desk
          </h1>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-secondary">
            Test manual setups and automated trading bots on live market data with 10,000 virtual USDT at no financial risk.
          </p>
        </div>

        <ul className="flex flex-col gap-5 border-t border-line pt-6">
          {CAPABILITIES.map(({ icon: Icon, title, description }) => (
            <li key={title} className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface">
                <Icon className="h-4 w-4 text-accent" strokeWidth={1.5} aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-sm font-medium text-text">{title}</h2>
                <p className="mt-1 text-sm text-muted">{description}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel mx-auto w-full max-w-[400px] p-6 sm:p-8">
        <div>
          <h2 className="text-xl font-medium tracking-[-0.015em] text-text">
            {isRegister ? 'Create your account' : 'Sign in to QTS'}
          </h2>
          <p className="mt-2 text-sm text-muted">
            {isRegister
              ? 'New accounts start with 10,000.00 virtual USDT'
              : 'Enter your email and password to access the terminal'}
          </p>
        </div>

        <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
          <div>
            <label className="label" htmlFor="email">
              Email
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              placeholder="trader@example.com"
              className="field"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div>
            <label className="label" htmlFor="password">
              <span>Password</span>
              {isRegister && <span className="text-muted">Min 8 characters</span>}
            </label>
            <div className="relative">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={isRegister ? 8 : undefined}
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                placeholder={isRegister ? 'Create a password' : 'Enter password'}
                className="field pr-10"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted hover:text-text"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-down/30 bg-down-soft px-3 py-2.5 text-sm text-down">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn btn-accent btn-lg mt-2 w-full" disabled={busy}>
            {busy ? (isRegister ? 'Creating account...' : 'Signing in...') : isRegister ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <p className="mt-6 border-t border-line pt-4 text-center text-sm text-muted">
          {isRegister ? 'Already have an account? ' : 'Need a paper account? '}
          <Link className="font-medium text-accent hover:underline" href={isRegister ? '/login' : '/register'}>
            {isRegister ? 'Sign in' : 'Create one'}
          </Link>
        </p>
      </section>
    </div>
  );
}
