'use client';

import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in insecure contexts.
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="btn btn-sm"
      aria-label={copied ? `${label} copied` : label}
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 text-up" strokeWidth={1.5} aria-hidden="true" />
          Copied
        </>
      ) : (
        <>
          <Copy className="h-3.5 w-3.5 text-muted" strokeWidth={1.5} aria-hidden="true" />
          {label}
        </>
      )}
    </button>
  );
}
