'use client';

import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { useRequireAuth, useResource } from '@/lib/hooks';

interface ApiKey {
  id: string;
  label: string;
  publicKey: string;
  permissions: string[];
  ipWhitelist: string[];
  lastUsedAt: string | null;
  createdAt: string;
  secret?: string;
}

export default function ApiKeysPage() {
  const ready = useRequireAuth();
  const keys = useResource<ApiKey[]>(ready ? '/api-keys' : null);
  const [label, setLabel] = useState('');
  const [trade, setTrade] = useState(true);
  const [ips, setIps] = useState('');
  const [created, setCreated] = useState<ApiKey | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      const ipWhitelist = ips.split(',').map((ip) => ip.trim()).filter(Boolean);
      const key = await api<ApiKey>('/api-keys', {
        body: { label, permissions: trade ? ['READ', 'TRADE'] : ['READ'], ...(ipWhitelist.length > 0 ? { ipWhitelist } : {}) },
      });
      setCreated(key);
      setLabel('');
      setIps('');
      void keys.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function revoke(key: ApiKey) {
    if (!confirm(`Revoke "${key.label}"? Bots using this key stop working immediately.`)) return;
    await api(`/api-keys/${key.id}`, { method: 'DELETE' });
    if (created?.id === key.id) setCreated(null);
    void keys.reload();
  }

  return (
    <div className="mx-auto grid max-w-6xl gap-2 p-2 lg:grid-cols-[320px_minmax(0,1fr)]">
      <form onSubmit={create} className="panel flex flex-col gap-3 self-start p-4">
        <h1 className="font-semibold">Create API key</h1>
        <div>
          <label className="label" htmlFor="label">
            Label
          </label>
          <input id="label" className="field" required maxLength={64} placeholder="e.g. grid bot" value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={trade} onChange={(e) => setTrade(e.target.checked)} />
          Allow trading (otherwise read-only)
        </label>
        <div>
          <label className="label" htmlFor="ips">
            Allowed IPs, comma-separated (optional)
          </label>
          <input id="ips" className="field num" placeholder="203.0.113.7" value={ips} onChange={(e) => setIps(e.target.value)} />
        </div>
        {error && (
          <p role="alert" className="text-sm text-down">
            {error}
          </p>
        )}
        <button className="btn btn-accent">Create key</button>
        <p className="text-xs text-muted">
          Bots sign each request with HMAC-SHA256. See <code>examples/bot.py</code> and the API reference at{' '}
          <a className="text-accent" href="/api/docs" target="_blank" rel="noreferrer">
            /api/docs
          </a>
          .
        </p>
      </form>

      <div className="flex flex-col gap-2">
        {created?.secret && (
          <section className="panel border-accent p-4">
            <h2 className="font-semibold text-accent">Copy your secret now</h2>
            <p className="mt-1 text-sm text-muted">This is the only time the secret is shown. It cannot be recovered later.</p>
            <dl className="mt-3 grid gap-2 text-sm">
              <div>
                <dt className="label">API key</dt>
                <dd className="num break-all rounded bg-ink p-2">{created.publicKey}</dd>
              </div>
              <div>
                <dt className="label">Secret</dt>
                <dd className="num break-all rounded bg-ink p-2">{created.secret}</dd>
              </div>
            </dl>
            <button className="btn mt-3 text-sm" onClick={() => setCreated(null)}>
              I have saved it
            </button>
          </section>
        )}

        <section className="panel overflow-x-auto">
          <h2 className="border-b border-line px-4 py-3 font-semibold">Your keys</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Label</th>
                <th>API key</th>
                <th>Permissions</th>
                <th>Allowed IPs</th>
                <th>Last used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {keys.data?.map((key) => (
                <tr key={key.id}>
                  <td>{key.label}</td>
                  <td className="num text-muted">{key.publicKey}</td>
                  <td>{key.permissions.join(', ')}</td>
                  <td className="num text-muted">{key.ipWhitelist.join(', ') || 'Any'}</td>
                  <td className="num text-muted">{key.lastUsedAt ? formatTime(key.lastUsedAt) : 'Never'}</td>
                  <td className="text-right">
                    <button className="btn !py-1 text-xs" onClick={() => revoke(key)}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
              {keys.data?.length === 0 && (
                <tr>
                  <td colSpan={6} className="!py-8 text-center text-muted">
                    No API keys yet
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
