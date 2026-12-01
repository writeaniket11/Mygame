'use client';

import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import { useToast } from '@/components/ui/Toasts';
import { api } from '@/lib/api';
import { fmtDateTime, fmtRound } from '@/lib/format';

function summarize(details) {
  if (!details || typeof details !== 'object') return '';
  return Object.entries(details)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
    .join(' · ');
}

export default function AuditLog() {
  const toast = useToast();
  const [action, setAction] = useState('');
  const [rows, setRows] = useState([]);
  const [actions, setActions] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [check, setCheck] = useState(null);

  const load = useCallback(async (before) => {
    setLoading(true);
    try {
      const d = await api(`/admin/audit?limit=50${action ? `&action=${encodeURIComponent(action)}` : ''}${before ? `&before=${before}` : ''}`);
      setRows((prev) => (before ? [...prev, ...d.entries] : d.entries));
      setActions(d.actions);
      setHasMore(d.hasMore);
    } catch (e) {
      toast.error('Could not load the audit log', e.message);
    } finally {
      setLoading(false);
    }
  }, [action, toast]);
  useEffect(() => { load(null); }, [load]);

  const verify = async () => {
    setCheck({ running: true });
    try {
      setCheck(await api('/admin/ledger/verify', { method: 'POST' }));
    } catch (e) {
      setCheck(null);
      toast.error('Ledger check failed', e.message);
    }
  };

  return (
    <div className="page admin-page">
      <PageHeader title="Audit Log" subtitle="Append-only record of sign-ins, bets, rejections, round results and admin actions.">
        <button type="button" className="btn btn-ghost" onClick={verify} disabled={check?.running}><ShieldCheck size={16} /> {check?.running ? 'Checking…' : 'Verify points ledger'}</button>
      </PageHeader>
      {check && !check.running && (
        <p className={check.ok ? 'ok-banner' : 'form-error'}>
          {check.ok
            ? `Ledger verified: all ${check.usersChecked} balances match their transactions, every bet was debited once and every win credited once.`
            : `Ledger problems found – balances: ${check.balanceMismatches}, tickets: ${check.ticketMismatches}, payouts: ${check.payoutMismatches}.`}
        </p>
      )}
      <div className="filters">
        <label className="select-box">Action
          <select value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All actions</option>
            {actions.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>
      </div>
      <section className="card table-card">
        <div className="table-scroll">
          <table className="table audit-table">
            <thead><tr><th>Time</th><th>Action</th><th>Account</th><th>Round</th><th>IP</th><th>Details</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{fmtDateTime(r.createdAt)}</td>
                  <td><span className={`tag ${/REJECT|FAILED|SUSPEND/.test(r.action) ? 'tag-lost' : /ADMIN/.test(r.action) ? 'tag-locked' : 'tag-grant'}`}>{r.action}</span></td>
                  <td>{r.username ?? '—'}</td>
                  <td className="mono">{r.roundId ? fmtRound(r.roundId) : '—'}</td>
                  <td className="mono small">{r.ip ?? '—'}</td>
                  <td className="muted small audit-details">{summarize(r.details)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && rows.length === 0 && <p className="empty">No entries.</p>}
        </div>
        {hasMore && <button type="button" className="btn btn-ghost load-more" disabled={loading} onClick={() => load(rows.at(-1).id)}>{loading ? 'Loading…' : 'Load more'}</button>}
      </section>
    </div>
  );
}
