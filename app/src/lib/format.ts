export function usd(n: number, max = 2): string {
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: max,
    maximumFractionDigits: max,
  });
}

export function compact(n: number): string {
  return Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function shortKey(key: string, chars = 4): string {
  return `${key.slice(0, chars)}…${key.slice(-chars)}`;
}

export function bps(n: number): string {
  return `${(n / 100).toFixed(n % 100 === 0 ? 0 : 1)}%`;
}
