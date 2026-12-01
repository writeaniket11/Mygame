'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Ban, Bot, Coins, RotateCcw } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import NumberBall from '@/components/game/NumberBall';
import Modal from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toasts';
import { StatTile, newKey } from './ui';
import { api } from '@/lib/api';
import { fmtDateTime, fmtPoints, fmtRound, fmtSigned } from '@/lib/format';

const TYPE_LABEL = { GRANT: 'Welcome points', BET_DEBIT: 'Bet placed', WIN_CREDIT: 'Winning bet', REFILL: 'Practice refill', ADMIN_ADJUST: 'Admin adjustment' };

export default function PlayerDetail({ id }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [adjust, setAdjust] = useState({ direction: 'add', amount: '', reason: '' });
  const [suspendReason, setSuspendReason] = useState('');
  const [confirm, setConfirm] = useState(null); // { kind: 'adjust' | 'suspend' | 'reactivate', key }
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api(`/admin/users/${id}`).then(setData).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="page"><p className="form-error">{error}</p></div>;
  if (!data) return <div className="loading-stage"><div className="spinner" /> Loading player…</div>;
  const { user, stats, bets, ledger } = data;
  const amount = Number(adjust.amount);
  const signed = adjust.direction === 'add' ? amount : -amount;
  const adjustValid = Number.isInteger(amount) && amount > 0 && amount <= 1_000_000 && adjust.reason.trim().length >= 3;

  const run = async () => {
    setBusy(true);
    try {
      if (confirm.kind === 'adjust') {
        const r = await api(`/admin/users/${id}/adjust`, { method: 'POST', body: { amount: signed, reason: adjust.reason, idempotencyKey: confirm.key } });
        toast.success('Points adjusted', `${fmtSigned(signed)} pts · new balance ${fmtPoints(r.balance)} · ${r.entry.transactionId}`);
        setAdjust({ direction: 'add', amount: '', reason: '' });
      } else {
        const suspended = confirm.kind === 'suspend';
        await api(`/admin/users/${id}/suspend`, { method: 'POST', body: { suspended, reason: suspendReason } });
        toast.success(suspended ? 'Account suspended' : 'Account reactivated', suspended ? 'The player was signed out and cannot log in or bet.' : 'The player can sign in again.');
        setSuspendReason('');
      }
      setConfirm(null);
      await load();
    } catch (e) {
      toast.error('Action failed', e.message);
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page admin-page">
      <Link href="/admin/players" className="back-link"><ArrowLeft size={15} /> All players</Link>
      <PageHeader title={user.displayName} subtitle={`@${user.username} · joined ${fmtDateTime(user.createdAt)}${user.lastLoginAt ? ` · last login ${fmtDateTime(user.lastLoginAt)}` : ''}`}>
        {user.isBot && <span className="tag tag-bot"><Bot size={12} /> Simulated player</span>}
        {user.suspended ? <span className="tag tag-lost">Suspended</span> : <span className="tag tag-won">Active</span>}
      </PageHeader>
      {user.suspended && <p className="closed-banner"><Ban size={16} /> Suspended {fmtDateTime(user.suspendedAt)} – {user.suspendedReason}</p>}

      <div className="admin-tiles">
        <StatTile label="Balance" value={fmtPoints(user.balance)} tone="gold" sub="simulated points" />
        <StatTile label="Bets" value={fmtPoints(stats.bets)} sub={`${stats.rounds} rounds · ${stats.wins} wins`} />
        <StatTile label="Wagered" value={fmtPoints(stats.wagered)} />
        <StatTile label="Net result" value={fmtSigned(stats.net)} tone={stats.net >= 0 ? 'pos' : 'neg'} sub={`biggest win ${fmtPoints(stats.biggestWin)}`} />
      </div>

      <div className="admin-split">
        <section className="card admin-card admin-form">
          <header className="card-head"><h2><Coins size={17} /> Adjust points</h2></header>
          <div className="segmented" role="radiogroup" aria-label="Direction">
            {['add', 'remove'].map((d) => (
              <button key={d} type="button" role="radio" aria-checked={adjust.direction === d} className={adjust.direction === d ? 'on' : ''}
                onClick={() => setAdjust((a) => ({ ...a, direction: d }))}>{d === 'add' ? 'Add points' : 'Remove points'}</button>
            ))}
          </div>
          <label>Points<input inputMode="numeric" value={adjust.amount} placeholder="e.g. 500"
            onChange={(e) => setAdjust((a) => ({ ...a, amount: e.target.value.replace(/[^\d]/g, '').slice(0, 7) }))} /></label>
          <label>Reason (recorded in the ledger and audit log)<input value={adjust.reason} maxLength={200} placeholder="e.g. Compensation for a connection issue"
            onChange={(e) => setAdjust((a) => ({ ...a, reason: e.target.value }))} /></label>
          <button type="button" className="btn btn-gold" disabled={!adjustValid} onClick={() => setConfirm({ kind: 'adjust', key: newKey() })}>
            Review adjustment
          </button>
        </section>

        <section className="card admin-card admin-form">
          <header className="card-head"><h2><Ban size={17} /> Account access</h2></header>
          {user.suspended ? (
            <>
              <p className="muted">This account is suspended. Reactivating lets the player sign in and bet again.</p>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirm({ kind: 'reactivate' })}><RotateCcw size={16} /> Reactivate account</button>
            </>
          ) : (
            <>
              <p className="muted">Suspending signs the player out everywhere and blocks sign-in and betting. Bets already placed still settle normally.</p>
              <label>Reason<input value={suspendReason} maxLength={200} placeholder="Required" onChange={(e) => setSuspendReason(e.target.value)} /></label>
              <button type="button" className="btn btn-danger" disabled={suspendReason.trim().length < 3} onClick={() => setConfirm({ kind: 'suspend' })}>
                <Ban size={16} /> Suspend account
              </button>
            </>
          )}
        </section>
      </div>

      <section className="card table-card">
        <header className="card-head"><h2>Recent bets</h2></header>
        <div className="table-scroll">
          <table className="table">
            <thead><tr><th>Round</th><th>Number</th><th className="num">Points</th><th>Placed</th><th>Status</th><th className="num">Outcome</th><th>Transaction ID</th></tr></thead>
            <tbody>
              {bets.map((b) => (
                <tr key={b.id}>
                  <td><Link href={`/admin/rounds/${b.roundId}`} className="mono">{fmtRound(b.roundId)}</Link></td>
                  <td><NumberBall n={b.number} size="sm" /></td><td className="num">{fmtPoints(b.amount)}</td><td>{fmtDateTime(b.placedAt)}</td>
                  <td><span className={`tag ${b.status === 'WON' ? 'tag-won' : b.status === 'LOST' ? 'tag-lost' : 'tag-locked'}`}>{b.status === 'PENDING' ? 'Locked' : b.status === 'WON' ? 'Won' : 'Lost'}</span></td>
                  <td className={`num ${b.status === 'WON' ? 'pos' : b.status === 'LOST' ? 'neg' : 'muted'}`}>{b.status === 'PENDING' ? '—' : b.status === 'WON' ? `+${fmtPoints(b.payout)}` : `−${fmtPoints(b.amount)}`}</td>
                  <td className="mono small">{b.transactionId}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {bets.length === 0 && <p className="empty">No bets yet.</p>}
        </div>
      </section>

      <section className="card table-card">
        <header className="card-head"><h2>Points ledger</h2></header>
        <div className="table-scroll">
          <table className="table">
            <thead><tr><th>Time</th><th>Type</th><th>Transaction ID</th><th>Details</th><th className="num">Amount</th><th className="num">Balance after</th></tr></thead>
            <tbody>
              {ledger.map((l) => (
                <tr key={l.id}>
                  <td>{fmtDateTime(l.createdAt)}</td>
                  <td><span className={`tag tag-${l.type.toLowerCase()}`}>{TYPE_LABEL[l.type] ?? l.type}</span></td>
                  <td className="mono small">{l.transactionId}</td>
                  <td className="muted small">{l.memo}{l.actor ? ` · by ${l.actor}` : ''}</td>
                  <td className={`num ${l.amount >= 0 ? 'pos' : 'neg'}`}>{fmtSigned(l.amount)}</td>
                  <td className="num">{fmtPoints(l.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {confirm && (
        <Modal
          title={confirm.kind === 'adjust' ? 'Confirm point adjustment' : confirm.kind === 'suspend' ? 'Suspend this account?' : 'Reactivate this account?'}
          onClose={busy ? undefined : () => setConfirm(null)}
          footer={(
            <>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
              <button type="button" className={`btn ${confirm.kind === 'suspend' ? 'btn-danger' : 'btn-gold'}`} data-autofocus disabled={busy} onClick={run}>
                {busy ? 'Working…' : 'Confirm'}
              </button>
            </>
          )}
        >
          {confirm.kind === 'adjust' ? (
            <dl className="kv">
              <dt>Player</dt><dd>{user.displayName} (@{user.username})</dd>
              <dt>Change</dt><dd className={signed >= 0 ? 'pos' : 'neg'}>{fmtSigned(signed)} pts</dd>
              <dt>Balance after</dt><dd>{fmtPoints(user.balance + signed)} pts</dd>
              <dt>Reason</dt><dd>{adjust.reason}</dd>
            </dl>
          ) : (
            <p className="muted">{confirm.kind === 'suspend' ? `Reason: ${suspendReason}` : `${user.displayName} will be able to sign in and bet again.`}</p>
          )}
          <p className="warn-note">This action is recorded permanently in the audit log under your admin account.</p>
        </Modal>
      )}
    </div>
  );
}
