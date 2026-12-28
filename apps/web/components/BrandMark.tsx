import { ArrowRight } from 'lucide-react';

/** Flat single-color geometric mark representing balanced order-book / candlestick bars. */
export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 select-none">
      <svg
        width="20"
        height="20"
        viewBox="0 0 20 20"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect x="3" y="9" width="3" height="8" rx="1" fill="#d9a441" fillOpacity="0.45" />
        <rect x="8.5" y="4" width="3" height="13" rx="1" fill="#d9a441" />
        <rect x="14" y="7" width="3" height="10" rx="1" fill="#d9a441" fillOpacity="0.7" />
      </svg>
      <span className="text-[15px] font-semibold leading-none tracking-[-0.015em] text-text">QTS</span>
      {!compact && <span className="keycap">Paper</span>}
    </span>
  );
}

/** Shared empty state row for data tables. */
export function TableEmpty({ colSpan, title, description }: { colSpan: number; title: string; description?: string }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-12 text-center">
        <p className="text-sm font-medium text-secondary">{title}</p>
        {description && <p className="mt-1 text-xs text-muted">{description}</p>}
      </td>
    </tr>
  );
}

/** Shared calm loading skeleton rows (static, no pulsing slop). */
export function TableSkeleton({ colSpan, rows = 4 }: { colSpan: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, index) => (
        <tr key={index} aria-hidden="true">
          <td colSpan={colSpan} className="px-4 py-3">
            <span className="skeleton-bar" style={{ width: `${72 - (index % 3) * 14}%` }} />
          </td>
        </tr>
      ))}
    </>
  );
}

/** Shared inline error banner with optional retry. */
export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-down-soft px-4 py-3 text-sm text-down">
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          Retry
          <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
