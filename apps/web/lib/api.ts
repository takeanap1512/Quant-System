/** Browser API client. Access token lives in memory; the refresh token persists in localStorage. */

const REFRESH_KEY = 'qts.refreshToken';

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const authListeners = new Set<(signedIn: boolean) => void>();

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

export function onAuthChange(listener: (signedIn: boolean) => void): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

export function getAccessToken(): string | null {
  return accessToken;
}

function setTokens(tokens: { accessToken: string; refreshToken: string } | null) {
  accessToken = tokens?.accessToken ?? null;
  if (tokens) localStorage.setItem(REFRESH_KEY, tokens.refreshToken);
  else localStorage.removeItem(REFRESH_KEY);
  for (const listener of authListeners) listener(accessToken !== null);
}

/** Exchanges the stored refresh token for a new pair. Concurrent callers share one request. */
export function restoreSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    if (!refreshToken) return false;
    const response = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    }).catch(() => null);
    if (!response?.ok) {
      // Only a definite rejection signs the user out; a network blip keeps the token for a retry.
      if (response) setTokens(null);
      return false;
    }
    setTokens(await response.json());
    return true;
  })().finally(() => (refreshing = null));
  return refreshing;
}

async function parseError(response: Response): Promise<ApiError> {
  const body = await response.json().catch(() => ({}));
  const message = Array.isArray(body.message) ? body.message.join('; ') : (body.message ?? response.statusText);
  return new ApiError(response.status, body.code, message);
}

export async function api<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const send = () =>
    fetch(`/api${path}`, {
      method: options.method ?? (options.body ? 'POST' : 'GET'),
      headers: {
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

  let response = await send();
  if (response.status === 401 && (await restoreSession())) response = await send();
  if (!response.ok) throw await parseError(response);
  return response.status === 204 ? (undefined as T) : response.json();
}

export async function signIn(mode: 'login' | 'register', email: string, password: string): Promise<void> {
  const response = await fetch(`/api/auth/${mode}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw await parseError(response);
  setTokens(await response.json());
}

export async function signOut(): Promise<void> {
  const refreshToken = localStorage.getItem(REFRESH_KEY);
  if (refreshToken) {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    }).catch(() => undefined);
  }
  setTokens(null);
}
