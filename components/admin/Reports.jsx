'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Bot, Download } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import NumberBall from '@/components/game/NumberBall';
import NumberBars from './NumberBars';
import { PlayersFilter, StatTile, pct, usePlayersFilter } from './ui';
import { api } from '@/lib/api';
import { fmtDate, fmtPoints, fmtSigned, plural } from '@/lib/format';

const DAY = 86_400_000;
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const toInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const PRESETS = [
  { key: 'today', label: 'Today', range: () => [startOfDay(new Date()), new Date(Date.now() + 60_000)] },
  { key: 'yesterday', label: 'Yesterday', range: () => [new Date(startOfDay(new Date()) - DAY), startOfDay(new Date())] },
  { key: '7d', label: 'Last 7 days', range: () => [new Date(startOfDay(new Date()) - 6 * DAY), new Date(Date.now() + 60_000)] },
  { key: '30d', label: 'Last 30 days', range: () => [new Date(startOfDay(new Date()) - 29 * DAY), new Date(Date.now() + 60_000)] },
  { key: '90d', label: 'Last 90 days', range: () => [new Date(startOfDay(new Date()) - 89 * DAY), new Date(Date.now() + 60_000)] },
];

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadCsv(report, label) {
  const { summary: s, numbers, daily, topPlayers, range } = report;
  const rows = [
    ['LuckySpin report (simulated points only)'],
    ['Range', new Date(range.from).toISOString(), new Date(range.to).toISOString()],
    ['Players included', range.includeBots ? 'All players (incl. simulated)' : 'Real players only'],
    [],
    ['Summary'],
    ['Rounds played', s.rounds], ['Bets', s.bets], ['Players', s.players], ['Points wagered', s.wagered],
    ['Points paid out', s.paid], ['Points pending (unsettled)', s.pending], ['House net', s.houseNet], ['Payout ratio', s.payoutRatio.toFixed(4)],
    [],
    ['By number'],
    ['Number', 'Points wagered', 'Share', 'Bets', 'Players', 'Times won', 'Points paid'],
    ...numbers.map((n) => [n.number, n.points, n.share.toFixed(4), n.bets, n.players, n.timesWon, n.paid]),
    [],
    ['Daily'],
    ['Date', 'Rounds', 'Bets', 'Players', 'Points wagered', 'Points paid', 'House net'],
    ...daily.map((d) => [d.day, d.rounds, d.bets, d.players, d.wagered, d.paid, d.houseNet]),
    [],
    ['Top players'],
    ['Username', 'Display name', 'Simulated', 'Bets', 'Wins', 'Wagered', 'Returned', 'Net', 'Balance'],
    ...topPlayers.map((p) => [p.username, p.displayName, p.isBot ? 'yes' : 'no', p.bets, p.wins, p.wagered, p.returned, p.net, p.balance]),
  ];
  const blob = new Blob([rows.map((r) => r.map(csvEscape).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `luckyspin-report-${label}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1_000);
}

export default function Reports() {
  const [players, setPlayers] = usePlayersFilter();
  const [preset, setPreset] = useState('today');
  const [custom, setCustom] = useState(() => ({ from: toInput(new Date(Date.now() - 6 * DAY)), to: toInput(new Date()) }));
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const [from, to] = useMemo(() => {
    if (preset !== 'custom') return PRESETS.find((p) => p.key === preset).range();
    const f = new Date(`${custom.from}T00:00:00`);
    const t = new Date(new Date(`${custom.to}T00:00:00`).getTime() + DAY);
    return [f, t];
  }, [preset, custom]);

  useEffect(() => {
    if (!(from < to)) { setError('The start date must be before the end date.'); return undefined; }
    let cancelled = false;
    setLoading(true);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    api(`/admin/reports?from=${from.getTime()}&to=${to.getTime()}&players=${players}&tz=${encodeURIComponent(tz)}`)
      .then((d) => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [from, to, players]);

  const s = data?.summary;
  const label = preset === 'custom' ? `${custom.from}_to_${custom.to}` : preset;

  return (
    <div className="page admin-page">
      <PageHeader title="Reports" subtitle="Betting activity for any period. Points are simulated and have no cash value.">
        <button type="button" className="btn btn-ghost" disabled={!data} onClick={() => downloadCsv(data, label)}>
          <Download size={16} /> Export CSV
        </button>
      </PageHeader>

      <div className="filters">
        <div className="tabs" role="tablist" aria-label="Date range">
          {PRESETS.map((p) => (
            <button key={p.key} type="button" role="tab" aria-selected={preset === p.key} className={preset === p.key ? 'on' : ''} onClick={() => setPreset(p.key)}>{p.label}</button>
          ))}
          <button type="button" role="tab" aria-selected={preset === 'custom'} className={preset === 'custom' ? 'on' : ''} onClick={() => setPreset('custom')}>Custom</button>
        </div>
        {preset === 'custom' && (
          <div className="date-range">
            <label>From <input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
            <label>To <input type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></label>
          </div>
        )}
        <PlayersFilter value={players} onChange={setPlayers} />
        {loading && <span className="spinner small-spinner" aria-label="Loading" />}
      </div>

      {error && <p className="form-error">{error}</p>}

      {s && (
        <>
          <div className="admin-tiles">
            <StatTile label="Rounds played" value={fmtPoints(s.rounds)} sub={`${fmtPoints(s.roundsWithBets)} with bets`} />
            <StatTile label="Bets placed" value={fmtPoints(s.bets)} sub={plural(s.players, 'player')} />
            <StatTile label="Points wagered" value={fmtPoints(s.wagered)} tone="gold" sub={s.pending ? `${fmtPoints(s.pending)} still in play` : 'all settled'} />
            <StatTile label="Points paid out" value={fmtPoints(s.paid)} sub={`${plural(s.winningBets, 'winning bet')}`} />
            <StatTile label="House net" value={fmtSigned(s.houseNet)} tone={s.houseNet >= 0 ? 'pos' : 'neg'} sub={`payout ratio ${pct(s.payoutRatio)}`} />
          </div>

          <div className="callouts">
            <div className="card callout">
              <span className="label">Most bet number</span>
              {data.topNumber ? (
                <div className="callout-body"><NumberBall n={data.topNumber.number} size="xl" />
                  <div><strong>{fmtPoints(data.topNumber.points)} pts</strong><span className="muted">{pct(data.topNumber.share)} of all points · {plural(data.topNumber.bets, 'bet')} · {plural(data.topNumber.players, 'player')}</span></div>
                </div>
              ) : <p className="muted">No bets in this period.</p>}
            </div>
            <div className="card callout">
              <span className="label">Most frequent winning number</span>
              {data.mostWonNumber ? (
                <div className="callout-body"><NumberBall n={data.mostWonNumber.number} size="xl" />
                  <div><strong>{plural(data.mostWonNumber.timesWon, 'win')}</strong><span className="muted">out of {plural(s.rounds, 'round')} · draws are independent and uniformly random</span></div>
                </div>
              ) : <p className="muted">No rounds settled in this period.</p>}
            </div>
          </div>

          <section className="card admin-card">
            <header className="card-head"><h2>Points wagered by number</h2><span className="muted small">{fmtDate(data.range.from)} – {fmtDate(data.range.to - 1)}</span></header>
            <NumberBars
              numbers={data.numbers}
              highlight={data.topNumber?.number ?? null}
              tip={(n) => [`${fmtPoints(n.points)} pts · ${pct(n.share)}`, `${plural(n.bets, 'bet')} · ${plural(n.players, 'player')}`, `Won ${plural(n.timesWon, 'time')} · paid ${fmtPoints(n.paid)}`]}
            />
          </section>

          <section className="card table-card">
            <header className="card-head"><h2>Breakdown by number</h2></header>
            <div className="table-scroll">
              <table className="table">
                <thead><tr><th>Number</th><th className="num">Points wagered</th><th className="num">Share</th><th className="num">Bets</th><th className="num">Players</th><th className="num">Times won</th><th className="num">Points paid</th></tr></thead>
                <tbody>
                  {data.numbers.map((n) => (
                    <tr key={n.number} className={data.topNumber?.number === n.number ? 'row-top' : ''}>
                      <td><NumberBall n={n.number} size="sm" />{data.topNumber?.number === n.number && <span className="tag tag-locked">Most bet</span>}</td>
                      <td className="num">{fmtPoints(n.points)}</td><td className="num">{pct(n.share)}</td><td className="num">{fmtPoints(n.bets)}</td>
                      <td className="num">{n.players}</td><td className="num">{n.timesWon}</td><td className="num">{fmtPoints(n.paid)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

            <section className="card table-card">
              <header className="card-head"><h2>Daily</h2></header>
              <div className="table-scroll">
                <table className="table">
                  <thead><tr><th>Date</th><th className="num">Rounds</th><th className="num">Bets</th><th className="num">Players</th><th className="num">Wagered</th><th className="num">Paid</th><th className="num">House net</th></tr></thead>
                  <tbody>
                    {data.daily.map((d) => (
                      <tr key={d.day}>
                        <td>{fmtDate(new Date(`${d.day}T12:00:00`).getTime())}</td><td className="num">{d.rounds}</td><td className="num">{fmtPoints(d.bets)}</td>
                        <td className="num">{d.players}</td><td className="num">{fmtPoints(d.wagered)}</td><td className="num">{fmtPoints(d.paid)}</td>
                        <td className={`num ${d.houseNet >= 0 ? 'pos' : 'neg'}`}>{fmtSigned(d.houseNet)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.daily.length === 0 && <p className="empty">No bets in this period.</p>}
              </div>
            </section>

            <section className="card table-card">
              <header className="card-head"><h2>Top players by points wagered</h2></header>
              <div className="table-scroll">
                <table className="table">
                  <thead><tr><th>Player</th><th className="num">Bets</th><th className="num">Wagered</th><th className="num">Net</th><th className="num">Balance</th></tr></thead>
                  <tbody>
                    {data.topPlayers.map((p) => (
                      <tr key={p.id}>
                        <td><Link href={`/admin/players/${p.id}`}>{p.displayName}</Link> <span className="muted small">@{p.username}</span>
                          {p.isBot && <span className="tag tag-bot"><Bot size={11} /> sim</span>}{p.suspended && <span className="tag tag-lost">suspended</span>}</td>
                        <td className="num">{p.bets}</td><td className="num">{fmtPoints(p.wagered)}</td>
                        <td className={`num ${p.net >= 0 ? 'pos' : 'neg'}`}>{fmtSigned(p.net)}</td><td className="num">{fmtPoints(p.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.topPlayers.length === 0 && <p className="empty">No players in this period.</p>}
              </div>
            </section>
        </>
      )}
    </div>
  );
}
