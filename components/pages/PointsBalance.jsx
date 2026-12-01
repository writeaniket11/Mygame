'use client';

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import { useGame } from '@/components/game/GameProvider';
import { useToast } from '@/components/ui/Toasts';
import { usePaged } from '@/lib/usePaged';
import { api } from '@/lib/api';
import { fmtDateTime, fmtPoints, fmtRound, fmtSigned } from '@/lib/format';

const TYPE_LABEL = {
  GRANT: 'Welcome points',
  BET_DEBIT: 'Bet placed',
  WIN_CREDIT: 'Winning bet',
  REFILL: 'Practice refill',
};

export default function PointsBalance() {
  const { me, config, setBalance } = useGame();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const { items, hasMore, loading, error, loadMore } = usePaged('/ledger', 'entries', {
    limit: 40, refreshKey: `${refreshKey}:${me?.balance}`,
  });
  const canRefill = me && config && me.balance < config.minBet;

  const refill = async () => {
    setBusy(true);
    try {
      const r = await api('/points/refill', { method: 'POST' });
      setBalance(r.balance);
      setRefreshKey((k) => k + 1);
      toast.success('Points refilled', `${fmtPoints(r.entry.amount)} practice points added.`);
    } catch (err) {
      toast.error('Refill unavailable', err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader title="Points Balance" subtitle="Your balance is computed from an append-only ledger. Every change has a transaction ID." />
      <section className="card balance-hero">
        <div>
          <span className="label">Available points</span>
          <strong className="balance-big">{me ? fmtPoints(me.balance) : '—'}</strong>
          <span className="muted">Simulated points have no cash value and cannot be withdrawn, exchanged or redeemed.</span>
        </div>
        <div className="balance-actions">
          <button type="button" className="btn btn-ghost" disabled={!canRefill || busy} onClick={refill}
            title={canRefill ? '' : `Available when your balance is below ${config?.minBet ?? 10} points`}>
            <RefreshCw size={16} /> {busy ? 'Refilling…' : 'Refill practice points'}
          </button>
          <span className="muted small">Available once your balance drops below the minimum bet.</span>
        </div>
      </section>

      <section className="card table-card">
        <header className="card-head"><h2>Ledger</h2></header>
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr><th>Time</th><th>Type</th><th>Round</th><th>Transaction ID</th><th>Details</th><th className="num">Amount</th><th className="num">Balance after</th></tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id}>
                  <td>{fmtDateTime(e.createdAt)}</td>
                  <td><span className={`tag tag-${e.type.toLowerCase()}`}>{TYPE_LABEL[e.type] ?? e.type}</span></td>
                  <td className="mono">{e.roundId ? fmtRound(e.roundId) : '—'}</td>
                  <td className="mono small">{e.transactionId}</td>
                  <td className="muted small">{e.memo}</td>
                  <td className={`num ${e.amount >= 0 ? 'pos' : 'neg'}`}>{fmtSigned(e.amount)}</td>
                  <td className="num">{fmtPoints(e.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && items.length === 0 && <p className="empty">No ledger entries yet.</p>}
          {error && <p className="form-error">{error}</p>}
        </div>
        {hasMore && <button type="button" className="btn btn-ghost load-more" disabled={loading} onClick={loadMore}>{loading ? 'Loading…' : 'Load more'}</button>}
      </section>
    </div>
  );
}
