const nf = new Intl.NumberFormat('en-US');

export const fmtPoints = (n) => (n === null || n === undefined ? '—' : nf.format(n));

export function fmtSigned(n) {
  if (n === null || n === undefined) return '—';
  if (n === 0) return '0';
  return `${n > 0 ? '+' : '−'}${nf.format(Math.abs(n))}`;
}

export function fmtCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const fmtTime = (ms) =>
  ms ? new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';

export const fmtDate = (ms) =>
  ms ? new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export const fmtDateTime = (ms) => (ms ? `${fmtDate(ms)} · ${fmtTime(ms)}` : '—');

export const fmtRound = (id) => (id ? `#${String(id).padStart(5, '0')}` : '—');

export const plural = (n, one, many = `${one}s`) => `${fmtPoints(n)} ${n === 1 ? one : many}`;
