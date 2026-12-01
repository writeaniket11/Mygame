'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Bot, Search } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import { api } from '@/lib/api';
import { fmtDateTime, fmtPoints, fmtSigned } from '@/lib/format';

const KINDS = [
  { key: 'players', label: 'Real players' },
  { key: 'simulated', label: 'Simulated' },
  { key: 'suspended', label: 'Suspended' },
  { key: 'all', label: 'All' },
];
const PAGE = 30;

export default function Players() {
  const [kind, setKind] = useState('players');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => { const t = setTimeout(() => { setQuery(q.trim()); setOffset(0); }, 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    let cancelled = false;
    api(`/admin/users?kind=${kind}&limit=${PAGE}&offset=${offset}${query ? `&q=${encodeURIComponent(query)}` : ''}`)
      .then((d) => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [kind, query, offset]);

  return (
    <div className="page admin-page">
      <PageHeader title="Players" subtitle="Search accounts, review activity, adjust points or suspend access." />
      <div className="filters">
        <label className="search-box">
          <Search size={16} aria-hidden />
          <input placeholder="Search username or name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search players" />
        </label>
        <div className="tabs" role="tablist">
          {KINDS.map((k) => (
            <button key={k.key} type="button" role="tab" aria-selected={kind === k.key} className={kind === k.key ? 'on' : ''}
              onClick={() => { setKind(k.key); setOffset(0); }}>{k.label}</button>
          ))}
        </div>
      </div>
      {error && <p className="form-error">{error}</p>}
      <section className="card table-card">
        <div className="table-scroll">
          <table className="table">
            <thead><tr><th>Player</th><th>Status</th><th className="num">Balance</th><th className="num">Bets</th><th className="num">Wagered</th>
              <th className="num">Net</th><th>Last bet</th><th>Last login</th></tr></thead>
            <tbody>
              {data?.users.map((u) => (
                <tr key={u.id}>
                  <td><Link href={`/admin/players/${u.id}`}>{u.displayName}</Link> <span className="muted small">@{u.username}</span>
                    {u.isBot && <span className="tag tag-bot"><Bot size={11} /> sim</span>}</td>
                  <td>{u.suspended ? <span className="tag tag-lost">Suspended</span> : <span className="tag tag-won">Active</span>}</td>
                  <td className="num">{fmtPoints(u.balance)}</td><td className="num">{fmtPoints(u.bets)}</td><td className="num">{fmtPoints(u.wagered)}</td>
                  <td className={`num ${u.net >= 0 ? 'pos' : 'neg'}`}>{fmtSigned(u.net)}</td>
                  <td>{fmtDateTime(u.lastBetAt)}</td><td>{u.isBot ? <span className="muted">—</span> : fmtDateTime(u.lastLoginAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.users.length === 0 && <p className="empty">No accounts match.</p>}
        </div>
        {data && data.total > PAGE && (
          <div className="pager">
            <button type="button" className="btn btn-ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
            <span className="muted">{offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}</span>
            <button type="button" className="btn btn-ghost" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
          </div>
        )}
      </section>
    </div>
  );
}
