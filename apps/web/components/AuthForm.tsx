'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { signIn } from '@/lib/api';

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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
    <div className="mx-auto mt-16 w-full max-w-sm px-4">
      <form onSubmit={submit} className="panel flex flex-col gap-4 p-6">
        <div>
          <h1 className="text-lg font-semibold">{isRegister ? 'Create your account' : 'Sign in'}</h1>
          {isRegister && <p className="mt-1 text-sm text-muted">New accounts start with 10,000 virtual USDT.</p>}
        </div>
        <div>
          <label className="label" htmlFor="email">
            Email
          </label>
          <input id="email" type="email" required autoComplete="email" className="field" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="password">
            Password {isRegister && '(at least 8 characters)'}
          </label>
          <input
            id="password"
            type="password"
            required
            minLength={8}
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            className="field"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-down">
            {error}
          </p>
        )}
        <button className="btn btn-accent" disabled={busy}>
          {isRegister ? 'Create account' : 'Sign in'}
        </button>
        <p className="text-sm text-muted">
          {isRegister ? 'Already have an account? ' : 'No account yet? '}
          <Link className="text-accent" href={isRegister ? '/login' : '/register'}>
            {isRegister ? 'Sign in' : 'Create one'}
          </Link>
        </p>
      </form>
    </div>
  );
}
