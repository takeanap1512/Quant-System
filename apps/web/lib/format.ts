/** Display helpers. Values arrive as decimal strings; they are only converted to numbers for display. */

export function formatNumber(value: string | number | null | undefined, maxDecimals = 8, minDecimals = 0): string {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  if (!Number.isFinite(number)) return '-';
  return number.toLocaleString('en-US', { minimumFractionDigits: minDecimals, maximumFractionDigits: maxDecimals });
}

export function formatSignedNumber(value: string | number | null | undefined, maxDecimals = 2, minDecimals = 2): string {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  if (!Number.isFinite(number)) return '-';
  const formatted = Math.abs(number).toLocaleString('en-US', {
    minimumFractionDigits: minDecimals,
    maximumFractionDigits: maxDecimals,
  });
  if (number > 0) return `+${formatted}`;
  if (number < 0) return `-${formatted}`;
  return formatted;
}

export function formatSignedPercent(value: string | number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  if (!Number.isFinite(number)) return '-';
  const formatted = Math.abs(number).toFixed(decimals);
  if (number > 0) return `+${formatted}%`;
  if (number < 0) return `-${formatted}%`;
  return `${formatted}%`;
}

export const formatPrice = (value: string | number | null | undefined) => formatNumber(value, 2, 2);

/** Smart decimal display: stablecoin/USDT uses 2dp, crypto assets use up to 6dp trimmed cleanly. */
export function formatAssetAmount(asset: string, value: string | number | null | undefined): string {
  if (asset === 'USDT' || asset === 'USDC') return formatNumber(value, 2, 2);
  return formatNumber(value, 6, 0);
}

export function formatTime(value: string | number | Date): string {
  return new Date(value).toLocaleString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** Bid-ask spread in quote units and basis points. */
export function formatSpread(bid: string | undefined, ask: string | undefined): { absolute: string; bps: string } | null {
  if (!bid || !ask) return null;
  const b = Number(bid);
  const a = Number(ask);
  if (!Number.isFinite(b) || !Number.isFinite(a) || b <= 0 || a < b) return null;
  const diff = a - b;
  const mid = (a + b) / 2;
  const bps = (diff / mid) * 10_000;
  return {
    absolute: formatNumber(diff, diff < 1 ? 4 : 2, diff < 1 ? 4 : 2),
    bps: bps.toFixed(1),
  };
}

/** Formats remaining milliseconds until next funding event as HH:MM:SS. */
export function formatCountdown(targetEpochMs: number | undefined, nowMs: number): string {
  if (!targetEpochMs || !Number.isFinite(targetEpochMs)) return '-';
  const remainingSec = Math.max(0, Math.floor((targetEpochMs - nowMs) / 1000));
  const hours = Math.floor(remainingSec / 3600);
  const minutes = Math.floor((remainingSec % 3600) / 60);
  const seconds = remainingSec % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':');
}

export function signClass(value: string | number | null | undefined): string {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) return 'text-secondary';
  return number > 0 ? 'text-up' : 'text-down';
}

/** Number of decimals implied by a step such as "0.001". */
export function decimalsOf(step: string): number {
  const [, fraction = ''] = step.split('.');
  return fraction.replace(/0+$/, '').length;
}

/** Floors a positive number down to the nearest valid stepSize multiple. */
export function floorToStep(raw: number, step: string): string {
  const stepNum = Number(step);
  if (!Number.isFinite(raw) || raw <= 0 || !Number.isFinite(stepNum) || stepNum <= 0) return '';
  const decimals = decimalsOf(step);
  const steps = Math.floor(raw / stepNum + 1e-12);
  if (steps <= 0) return '';
  return (steps * stepNum).toFixed(decimals);
}
