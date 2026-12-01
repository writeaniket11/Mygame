'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Lock, ShieldCheck, Users, Coins } from 'lucide-react';
import { useGame, usePhase } from './GameProvider';
import Wheel from './Wheel';
import CountdownRing from './CountdownRing';
import StatusPill from './StatusPill';
import NumberGrid from './NumberGrid';
import NumberBall from './NumberBall';
import BetSlip, { validateAmount } from './BetSlip';
import Modal from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toasts';
import { api } from '@/lib/api';
import { fmtPoints, fmtRound, fmtSigned, fmtTime, plural } from '@/lib/format';

const DEFAULT_AMOUNT = 100;

function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function ResultAnnouncement({ round, lastResult, phase }) {
  if (phase !== 'RESULT' || !round || round.winningNumber === null) return null;
  const mine = lastResult?.roundId === round.id ? lastResult : null;
  return (
    <div className="result-banner" role="status" aria-live="assertive">
      <span className="result-kicker">Round {fmtRound(round.id)} · Winning Number</span>
      <NumberBall n={round.winningNumber} size="xl" className="pop" />
      {mine ? (
        mine.payout > 0
          ? <strong className="result-win">You won {fmtPoints(mine.payout)} pts! <small>({fmtSigned(mine.net)} net)</small></strong>
          : <strong className="result-lose">No win this time · {fmtSigned(mine.net)} pts</strong>
      ) : (
        <span className="result-none">{round.status === 'SETTLED' ? 'You did not play this round' : 'Settling bets…'}</span>
      )}
    </div>
  );
}

export default function PlayScreen() {
  const game = useGame();
  const { config, round, recent, me, roundBets, pool, lastResult, getNow, betPlaced, conn } = game;
  const phase = usePhase();
  const toast = useToast();

  const [slip, setSlip] = useState(() => new Map()); // number -> raw amount string
  const [active, setActive] = useState(null);
  const [applyAll, setApplyAll] = useState(true);
  const [defaultAmount, setDefaultAmount] = useState(DEFAULT_AMOUNT);
  const [modal, setModal] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const pendingRef = useRef(null); // { signature, key } kept only across network failures
  const inFlight = useRef(false);

  const closed = phase !== 'OPEN';
  const locked = useMemo(() => new Map(roundBets.map((b) => [b.number, b.amount])), [roundBets]);
  const previous = useMemo(() => (round ? recent.find((r) => r.id < round.id) ?? null : recent[0] ?? null), [recent, round]);
  const lastSettled = recent[0] ?? null;

  // Numbers that became locked (e.g. from another tab) leave the slip.
  useEffect(() => {
    setSlip((prev) => {
      if (![...prev.keys()].some((n) => locked.has(n))) return prev;
      const next = new Map(prev);
      for (const n of locked.keys()) next.delete(n);
      return next;
    });
  }, [locked]);

  const entries = useMemo(
    () => [...slip.entries()].sort((a, b) => a[0] - b[0]).map(([number, raw]) => ({
      number, raw, error: config ? validateAmount(raw, config) : null,
    })),
    [slip, config],
  );
  const total = entries.reduce((s, e) => s + (e.error ? 0 : Number(e.raw)), 0);
  const invalidCount = entries.filter((e) => e.error).length;

  const setAmount = useCallback((n, raw) => setSlip((prev) => new Map(prev).set(n, raw)), []);

  const step = useCallback((n, dir) => {
    if (!config) return;
    const ladder = config.quickAmounts;
    setSlip((prev) => {
      const cur = Number(prev.get(n)) || 0;
      let v;
      if (dir > 0) v = ladder.find((a) => a > cur) ?? config.maxBet;
      else v = [...ladder].reverse().find((a) => a < cur) ?? config.minBet;
      return new Map(prev).set(n, String(Math.min(config.maxBet, Math.max(config.minBet, v))));
    });
  }, [config]);

  const quick = useCallback((amount) => {
    setDefaultAmount(amount);
    setSlip((prev) => {
      const next = new Map(prev);
      if (applyAll || active === null) for (const n of next.keys()) next.set(n, String(amount));
      else if (next.has(active)) next.set(active, String(amount));
      return next;
    });
  }, [applyAll, active]);

  const remove = useCallback((n) => {
    setSlip((prev) => { const next = new Map(prev); next.delete(n); return next; });
    setActive((a) => (a === n ? null : a));
  }, []);

  const toggle = useCallback((n) => {
    if (slip.has(n)) {
      remove(n);
      return;
    }
    setSlip((prev) => new Map(prev).set(n, String(defaultAmount)));
    setActive(n);
  }, [slip, defaultAmount, remove]);

  const confirmBet = useCallback(async () => {
    if (inFlight.current || !round) return; // hard guard against double submission
    const bets = entries.map((e) => ({ number: e.number, amount: Number(e.raw) }));
    const signature = JSON.stringify({ roundId: round.id, bets });
    const key = pendingRef.current?.signature === signature ? pendingRef.current.key : newIdempotencyKey();
    pendingRef.current = { signature, key };
    inFlight.current = true;
    setSubmitting(true);
    try {
      const result = await api('/bets', { method: 'POST', body: { roundId: round.id, idempotencyKey: key, bets } });
      pendingRef.current = null;
      betPlaced(result);
      setSlip(new Map());
      setActive(null);
      setModal({ stage: 'done', result });
    } catch (err) {
      if (err.code !== 'NETWORK') pendingRef.current = null; // retry with the same key only after network errors
      setModal(null);
      toast.error(err.code === 'BETTING_CLOSED' ? 'Betting Closed' : 'Bet not placed', err.message);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [entries, round, betPlaced, toast]);

  if (!config || !round || !me) {
    return <div className="loading-stage"><div className="spinner" /> Connecting to the live table…</div>;
  }

  const lockedTotal = roundBets.reduce((s, b) => s + b.amount, 0);

  return (
    <div className="play">
      <section className="card stage" aria-label="Live round">
        <div className="stage-side">
          <div className="stage-round">
            <span className="label">Round</span>
            <strong className="round-no">{fmtRound(round.id)}</strong>
          </div>
          <CountdownRing />
          <StatusPill />
          <div className="pool-stats">
            <span><Users size={14} /> {plural(pool?.players ?? 0, 'player')}</span>
            <span><Coins size={14} /> {fmtPoints(pool?.points ?? 0)} pts in play</span>
          </div>
          {conn !== 'open' && <span className="conn-warn">Reconnecting to live updates…</span>}
        </div>

        <div className="stage-wheel">
          <Wheel round={round} previous={previous} getNow={getNow} phase={phase} />
          <ResultAnnouncement round={round} lastResult={lastResult} phase={phase} />
        </div>

        <div className="stage-side stage-right">
          <div className="last-win">
            <span className="label">Last winning number</span>
            <NumberBall n={lastSettled?.winningNumber} size="xl" />
          </div>
          <div className="prev-round">
            <span className="label">Previous round</span>
            {lastSettled ? (
              <>
                <strong>{fmtRound(lastSettled.id)} → {lastSettled.winningNumber}</strong>
                <span className="muted">{fmtTime(lastSettled.resultDeclaredAt)}</span>
                {lastSettled.totals && (
                  <span className="muted">{plural(lastSettled.totals.players, 'player')} · {fmtPoints(lastSettled.totals.wagered)} pts</span>
                )}
              </>
            ) : <span className="muted">No rounds yet</span>}
          </div>
          <div className="fair-note"><ShieldCheck size={14} /> Server-drawn result (CSPRNG)</div>
        </div>
      </section>

      {closed && phase !== 'WAITING' && (
        <div className="closed-banner" role="alert">
          <Lock size={18} /> Betting Closed – Please wait for the next round.
        </div>
      )}

      <section className={`card picker ${closed ? 'is-closed' : ''}`} aria-labelledby="picker-title">
        <header className="card-head">
          <h2 id="picker-title">Pick your numbers</h2>
          <div className="picker-meta">
            <span className="count-badge">{slip.size} selected</span>
            {locked.size > 0 && <span className="count-badge is-locked"><Lock size={12} /> {locked.size} locked · {fmtPoints(lockedTotal)} pts</span>}
          </div>
        </header>
        <NumberGrid numbers={config.numbers} selected={new Set(slip.keys())} locked={locked} disabled={closed} onToggle={toggle} />
        <p className="picker-foot muted">
          {fmtPoints(config.minBet)}–{fmtPoints(config.maxBet)} pts per number · a winning number pays {config.payoutMultiplier}× · submitted bets are final
        </p>
      </section>

      <BetSlip
        config={config}
        entries={entries}
        active={active}
        applyAll={applyAll}
        closed={closed}
        balance={me.balance}
        total={total}
        invalidCount={invalidCount}
        submitting={submitting}
        onAmount={setAmount}
        onStep={step}
        onRemove={remove}
        onActivate={setActive}
        onQuick={quick}
        onApplyAll={setApplyAll}
        onClear={() => { setSlip(new Map()); setActive(null); }}
        onSubmit={() => setModal({ stage: 'review' })}
      />

      {modal?.stage === 'review' && (
        <Modal
          title="Confirm your bet"
          onClose={submitting ? undefined : () => setModal(null)}
          footer={(
            <>
              <button type="button" className="btn btn-ghost" disabled={submitting} onClick={() => setModal(null)}>Back</button>
              <button type="button" className="btn btn-gold" data-autofocus disabled={closed || submitting || !entries.length || invalidCount > 0}
                onClick={confirmBet}>
                {closed ? 'Betting Closed' : submitting ? 'Placing…' : `Confirm · ${fmtPoints(total)} pts`}
              </button>
            </>
          )}
        >
          <p className="muted">Round {fmtRound(round.id)}</p>
          <ul className="confirm-lines">
            {entries.map((e) => (
              <li key={e.number}><NumberBall n={e.number} size="sm" /> <span>Number {e.number}</span> <strong>{fmtPoints(Number(e.raw))} pts</strong></li>
            ))}
          </ul>
          <div className="confirm-total"><span>Total</span><strong className="gold">{fmtPoints(total)} pts</strong></div>
          {closed
            ? <p className="slip-hint is-closed"><Lock size={14} /> Betting Closed – Please wait for the next round.</p>
            : <p className="warn-note"><Lock size={14} /> Once submitted, bets are locked for this round and cannot be changed or cancelled.</p>}
        </Modal>
      )}

      {modal?.stage === 'done' && (
        <Modal
          title="Bet confirmed"
          tone="success"
          onClose={() => setModal(null)}
          footer={<button type="button" className="btn btn-gold" data-autofocus onClick={() => setModal(null)}>Done</button>}
        >
          <div className="confirm-hero">
            <CheckCircle2 size={40} />
            <strong>{fmtPoints(modal.result.ticket.totalAmount)} pts locked in</strong>
            <span className="muted">Round {fmtRound(modal.result.ticket.roundId)}</span>
          </div>
          <ul className="confirm-lines">
            {modal.result.ticket.bets.map((b) => (
              <li key={b.id}><NumberBall n={b.number} size="sm" /> <span>Number {b.number}</span> <strong>{fmtPoints(b.amount)} pts</strong> <Lock size={13} className="muted" /></li>
            ))}
          </ul>
          <dl className="kv">
            <dt>Transaction ID</dt><dd className="mono">{modal.result.ticket.transactionId}</dd>
            <dt>Submitted</dt><dd>{fmtTime(modal.result.ticket.createdAt)}</dd>
            <dt>New balance</dt><dd>{fmtPoints(modal.result.balance)} pts</dd>
          </dl>
        </Modal>
      )}
    </div>
  );
}
