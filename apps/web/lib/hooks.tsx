'use client';

import { useRouter } from 'next/navigation';
import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, onAuthChange, restoreSession } from './api';
import { useChannel } from './realtime';

type AuthState = 'loading' | 'signed-in' | 'signed-out';

const AuthContext = createContext<AuthState>('loading');

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>('loading');
  useEffect(() => {
    const off = onAuthChange((signedIn) => setState(signedIn ? 'signed-in' : 'signed-out'));
    void restoreSession().then((ok) => setState((current) => (current === 'loading' ? (ok ? 'signed-in' : 'signed-out') : current)));
    return off;
  }, []);
  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

/** Sends signed-out visitors to the login page. Returns true once the session is ready. */
export function useRequireAuth(): boolean {
  const state = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (state === 'signed-out') router.replace('/login');
  }, [state, router]);
  return state === 'signed-in';
}

/**
 * Loads a REST resource and keeps it current: refetches when the server pushes a private
 * event of one of the given types, so tables update without a page reload.
 */
export function useResource<T>(path: string | null, refreshOn: ('order' | 'account')[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const current = ++sequence.current;
    try {
      const result = await api<T>(path);
      // A slower, older response must not overwrite a newer one.
      if (current === sequence.current) {
        setData(result);
        setError(null);
      }
    } catch (e) {
      if (current === sequence.current) setError((e as Error).message);
    }
  }, [path]);

  useEffect(() => {
    setData(null);
    void reload();
  }, [reload]);

  useChannel(path && refreshOn.length > 0 ? 'user' : null, (_data, message) => {
    if (refreshOn.includes(message.type)) void reload();
  });

  return { data, error, reload };
}
