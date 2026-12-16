/** Display helpers. Values arrive as decimal strings; they are only converted to numbers for display. */

export function formatNumber(value: string | number | null | undefined, maxDecimals = 8, minDecimals = 0): string {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  if (!Number.isFinite(number)) return '-';
  return number.toLocaleString('en-US', { minimumFractionDigits: minDecimals, maximumFractionDigits: maxDecimals });
}

export const formatPrice = (value: string | number | null | undefined) => formatNumber(value, 2, 2);

export function formatTime(value: string | number | Date): string {
  return new Date(value).toLocaleString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function signClass(value: string | number | null | undefined): string {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) return '';
  return number > 0 ? 'text-up' : 'text-down';
}

/** Number of decimals implied by a step such as "0.001". */
export function decimalsOf(step: string): number {
  const [, fraction = ''] = step.split('.');
  return fraction.replace(/0+$/, '').length;
}
