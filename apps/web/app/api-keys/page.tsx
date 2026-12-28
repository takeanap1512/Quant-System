'use client';

import { AlertCircle, ExternalLink, ShieldAlert } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { InlineError, TableEmpty, TableSkeleton } from '@/components/BrandMark';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CopyButton } from '@/components/CopyButton';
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
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<ApiKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const ipWhitelist = ips
        .split(',')
        .map((ip) => ip.trim())
        .filter(Boolean);
      const key = await api<ApiKey>('/api-keys', {
        body: {
          label,
          permissions: trade ? ['READ', 'TRADE'] : ['READ'],
          ...(ipWhitelist.length > 0 ? { ipWhitelist } : {}),
        },
      });
      setCreated(key);
      setLabel('');
      setIps('');
      void keys.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return;
    setRevokeBusy(true);
    try {
      await api(`/api-keys/${revokeTarget.id}`, { method: 'DELETE' });
      if (created?.id === revokeTarget.id) setCreated(null);
      void keys.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRevokeBusy(false);
      setRevokeTarget(null);
    }
  }

  return (
    <div className="page-shell page-enter flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="page-title">API keys</h1>
          <p className="text-sm text-muted">HMAC-SHA256 credentials for automated trading bots and read-only scripts</p>
        </div>
        <a href="/api/docs" target="_blank" rel="noreferrer" className="btn btn-sm">
          API reference
          <ExternalLink className="h-3.5 w-3.5 text-muted" strokeWidth={1.5} aria-hidden="true" />
        </a>
      </div>

      <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <form onSubmit={create} className="panel flex flex-col gap-4 self-start p-5">
          <div>
            <h2 className="section-title">Create API key</h2>
            <p className="mt-1 text-xs text-muted">
              Sign each request with timestamp, method, path, and body. See <code className="keycap">examples/bot.py</code>
            </p>
          </div>

          <div>
            <label className="label" htmlFor="key-label">
              Label
            </label>
            <input
              id="key-label"
              className="field"
              required
              maxLength={64}
              placeholder="Grid bot"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-shell px-3 py-2.5 text-sm text-secondary select-none">
            <input
              type="checkbox"
              className="checkbox"
              checked={trade}
              onChange={(e) => setTrade(e.target.checked)}
            />
            <span>Allow trading (otherwise read-only)</span>
          </label>

          <div>
            <label className="label" htmlFor="ips">
              <span>Allowed IPs</span>
              <span className="text-muted">Optional</span>
            </label>
            <input
              id="ips"
              className="field num"
              placeholder="203.0.113.7, 198.51.100.4"
              value={ips}
              onChange={(e) => setIps(e.target.value)}
            />
          </div>

          {error && (
            <p role="alert" className="flex items-start gap-1.5 text-xs text-down">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}

          <button type="submit" className="btn btn-accent btn-lg w-full" disabled={busy}>
            {busy ? 'Creating key...' : 'Create key'}
          </button>
        </form>

        <div className="flex min-w-0 flex-col gap-4">
          {created?.secret && (
            <section className="panel overflow-hidden border-l-2 border-l-accent">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
                <div className="flex items-start gap-3">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-accent" strokeWidth={1.5} aria-hidden="true" />
                  <div>
                    <h2 className="section-title text-accent">Copy your secret now</h2>
                    <p className="mt-1 text-xs text-muted">
                      This is the only time the signing secret is shown. Store it in a secret manager before closing this card.
                    </p>
                  </div>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => setCreated(null)}>
                  Done
                </button>
              </div>
              <dl className="flex flex-col gap-3 p-5">
                <div>
                  <div className="label">
                    <dt>API key</dt>
                    <CopyButton value={created.publicKey} label="Copy key" />
                  </div>
                  <dd className="num break-all rounded-lg border border-line bg-shell px-3 py-2.5 text-xs text-text">
                    {created.publicKey}
                  </dd>
                </div>
                <div>
                  <div className="label">
                    <dt>Secret</dt>
                    <CopyButton value={created.secret} label="Copy secret" />
                  </div>
                  <dd className="num break-all rounded-lg border border-line bg-shell px-3 py-2.5 text-xs text-text">
                    {created.secret}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          <section className="panel overflow-hidden">
            <div className="panel-header">
              <h2 className="section-title">Active keys</h2>
              {keys.data && <span className="num text-xs text-muted">{keys.data.length} total</span>}
            </div>
            {keys.error && <InlineError message={keys.error} onRetry={() => void keys.reload()} />}
            <div tabIndex={0} role="region" aria-label="Active API keys" className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Label</th>
                    <th>API key</th>
                    <th>Permissions</th>
                    <th>Allowed IPs</th>
                    <th className="col-num">Last used</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {keys.data === null && !keys.error && <TableSkeleton colSpan={6} rows={3} />}
                  {keys.data?.map((key) => (
                    <tr key={key.id}>
                      <td className="font-medium text-text">{key.label}</td>
                      <td className="num text-xs text-secondary">{key.publicKey}</td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          {key.permissions.map((perm) => (
                            <span key={perm} className={`tag text-[11px] ${perm === 'TRADE' ? 'tag-accent' : ''}`}>
                              {perm}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="num text-xs text-muted">{key.ipWhitelist.join(', ') || 'Any'}</td>
                      <td className="col-num text-muted">{key.lastUsedAt ? formatTime(key.lastUsedAt) : 'Never'}</td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-sm btn-danger-outline"
                          onClick={() => setRevokeTarget(key)}
                        >
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                  {keys.data?.length === 0 && (
                    <TableEmpty
                      colSpan={6}
                      title="No API keys yet"
                      description="Create a key to authenticate bots against the signed REST API."
                    />
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={revokeTarget !== null}
        title={revokeTarget ? `Revoke "${revokeTarget.label}"` : 'Revoke API key'}
        description="Bots authenticating with this key stop working immediately. This action cannot be undone."
        confirmLabel="Revoke key"
        tone="danger"
        busy={revokeBusy}
        onConfirm={() => void confirmRevoke()}
        onClose={() => setRevokeTarget(null)}
      />
    </div>
  );
}
