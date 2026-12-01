// Read-only reporting queries for the admin panel. `includeBots` controls
// whether simulated players are counted.
import { getActiveRound, getLastSettledRound, roundView } from '../game/rounds.js';

const ms = (d) => (d ? d.getTime() : null);
const BOT_FILTER = '($INC::boolean OR NOT u.is_bot)';
const botFilter = (idx) => BOT_FILTER.replace('$INC', `$${idx}`);

// Per-number totals for one round, with what each number would pay out.
async function roundNumbers(db, round, includeBots) {
  const { rows } = await db.query(
    `SELECT n.number,
            coalesce(sum(b.amount), 0)::bigint AS points,
            count(b.id)::int AS bets,
            count(DISTINCT b.user_id)::int AS players,
            coalesce(sum(b.payout), 0)::bigint AS paid
     FROM generate_series(0, 9) AS n(number)
     LEFT JOIN (bets b JOIN users u ON u.id = b.user_id AND ${botFilter(2)})
       ON b.number = n.number AND b.round_id = $1
     GROUP BY n.number ORDER BY n.number`,
    [round.id, includeBots],
  );
  const total = rows.reduce((s, r) => s + r.points, 0);
  const mult = round.payout_multiplier;
  return {
    total,
    numbers: rows.map((r) => ({
      number: r.number,
      points: r.points,
      bets: r.bets,
      players: r.players,
      share: total ? r.points / total : 0,
      payoutIfWins: r.points * mult,
      houseNetIfWins: total - r.points * mult,
      paid: r.paid,
    })),
  };
}

function summarizeNumbers(numbers, total) {
  const top = [...numbers].sort((a, b) => b.points - a.points || a.number - b.number)[0];
  const exposure = [...numbers].sort((a, b) => b.payoutIfWins - a.payoutIfWins || a.number - b.number)[0];
  return {
    topNumber: top && top.points > 0 ? { number: top.number, points: top.points, share: top.share, players: top.players } : null,
    maxPayout: exposure && exposure.payoutIfWins > 0 ? { number: exposure.number, payout: exposure.payoutIfWins, houseNet: exposure.houseNetIfWins } : null,
    bestCaseHouseNet: total ? Math.max(...numbers.map((n) => n.houseNetIfWins)) : 0,
    worstCaseHouseNet: total ? Math.min(...numbers.map((n) => n.houseNetIfWins)) : 0,
  };
}

async function roundParticipation(db, roundId) {
  const { rows: [r] } = await db.query(
    `SELECT count(DISTINCT b.user_id)::int AS players,
            count(DISTINCT b.user_id) FILTER (WHERE NOT u.is_bot)::int AS real_players,
            count(b.id)::int AS bets,
            coalesce(sum(b.amount), 0)::bigint AS points,
            coalesce(sum(b.amount) FILTER (WHERE NOT u.is_bot), 0)::bigint AS real_points
     FROM bets b JOIN users u ON u.id = b.user_id WHERE b.round_id = $1`,
    [roundId],
  );
  return {
    players: r.players, realPlayers: r.real_players, simulatedPlayers: r.players - r.real_players,
    bets: r.bets, points: r.points, realPoints: r.real_points, simulatedPoints: r.points - r.real_points,
  };
}

function betRow(r) {
  return {
    id: r.id,
    roundId: r.round_id,
    number: r.number,
    amount: r.amount,
    status: r.status,
    payout: r.payout,
    placedAt: ms(r.placed_at),
    transactionId: r.transaction_id,
    user: { id: r.user_id, username: r.username, displayName: r.display_name, isBot: r.is_bot },
  };
}

export async function liveOverview(db, { includeBots }) {
  const row = (await getActiveRound(db)) ?? (await getLastSettledRound(db));
  if (!row) return { round: null };
  const [{ numbers, total }, participation, recent, prev] = await Promise.all([
    roundNumbers(db, row, includeBots),
    roundParticipation(db, row.id),
    db.query(
      `SELECT b.*, t.transaction_id, u.username, u.display_name, u.is_bot
       FROM bets b JOIN bet_tickets t ON t.id = b.ticket_id JOIN users u ON u.id = b.user_id
       WHERE b.round_id = $1 AND ${botFilter(2)} ORDER BY b.id DESC LIMIT 25`,
      [row.id, includeBots],
    ),
    db.query(`SELECT * FROM rounds WHERE status = 'SETTLED' AND id < $1 ORDER BY id DESC LIMIT 1`, [row.id]),
  ]);
  const prevRow = prev.rows[0];
  return {
    round: roundView(row),
    totals: { points: total, bets: numbers.reduce((s, n) => s + n.bets, 0), players: includeBots ? participation.players : participation.realPlayers },
    participation,
    numbers,
    ...summarizeNumbers(numbers, total),
    recentBets: recent.rows.map(betRow),
    previousRound: prevRow ? {
      ...roundView(prevRow),
      houseNet: (prevRow.total_wagered ?? 0) - (prevRow.total_payout ?? 0),
    } : null,
  };
}

export async function roundDetail(db, roundId, { includeBots }) {
  const { rows: [row] } = await db.query('SELECT * FROM rounds WHERE id = $1', [roundId]);
  if (!row) return null;
  const [{ numbers, total }, participation, bets] = await Promise.all([
    roundNumbers(db, row, includeBots),
    roundParticipation(db, row.id),
    db.query(
      `SELECT b.*, t.transaction_id, u.username, u.display_name, u.is_bot
       FROM bets b JOIN bet_tickets t ON t.id = b.ticket_id JOIN users u ON u.id = b.user_id
       WHERE b.round_id = $1 AND ${botFilter(2)} ORDER BY b.placed_at, b.id`,
      [row.id, includeBots],
    ),
  ]);
  const paid = numbers.reduce((s, n) => s + n.paid, 0);
  return {
    round: roundView(row),
    totals: { points: total, paid, houseNet: row.status === 'SETTLED' ? total - paid : null, bets: bets.rows.length },
    participation,
    numbers,
    ...summarizeNumbers(numbers, total),
    bets: bets.rows.map(betRow),
  };
}

export async function listRounds(db, { includeBots, limit, before }) {
  const { rows } = await db.query(
    `SELECT r.*, a.players, a.bets, a.points, a.paid, tn.number AS top_number, tn.points AS top_points
     FROM rounds r
     LEFT JOIN LATERAL (
       SELECT count(DISTINCT b.user_id)::int AS players, count(*)::int AS bets,
              coalesce(sum(b.amount), 0)::bigint AS points, coalesce(sum(b.payout), 0)::bigint AS paid
       FROM bets b JOIN users u ON u.id = b.user_id WHERE b.round_id = r.id AND ${botFilter(1)}
     ) a ON true
     LEFT JOIN LATERAL (
       SELECT b.number, sum(b.amount)::bigint AS points
       FROM bets b JOIN users u ON u.id = b.user_id WHERE b.round_id = r.id AND ${botFilter(1)}
       GROUP BY b.number ORDER BY sum(b.amount) DESC, b.number LIMIT 1
     ) tn ON true
     WHERE ($2::bigint IS NULL OR r.id < $2)
     ORDER BY r.id DESC LIMIT $3`,
    [includeBots, before, limit],
  );
  return rows.map((r) => ({
    ...roundView(r),
    players: r.players, bets: r.bets, points: r.points, paid: r.paid,
    houseNet: r.status === 'SETTLED' ? r.points - r.paid : null,
    topNumber: r.top_number, topPoints: r.top_points,
  }));
}

// Aggregate report over bets placed in [from, to).
export async function report(db, { from, to, includeBots, timeZone }) {
  const args = [from, to, includeBots];
  const where = `b.placed_at >= $1 AND b.placed_at < $2 AND ${botFilter(3)}`;
  const [summary, rounds, perNumber, wins, daily, topPlayers] = await Promise.all([
    db.query(
      `SELECT count(*)::int AS bets, count(DISTINCT b.round_id)::int AS rounds_with_bets,
              count(DISTINCT b.user_id)::int AS players,
              coalesce(sum(b.amount), 0)::bigint AS wagered,
              coalesce(sum(b.payout), 0)::bigint AS paid,
              coalesce(sum(b.amount) FILTER (WHERE b.status = 'PENDING'), 0)::bigint AS pending,
              count(*) FILTER (WHERE b.status = 'WON')::int AS winning_bets
       FROM bets b JOIN users u ON u.id = b.user_id WHERE ${where}`, args),
    db.query(
      `SELECT count(*)::int AS rounds FROM rounds
       WHERE status = 'SETTLED' AND result_declared_at >= $1 AND result_declared_at < $2`, [from, to]),
    db.query(
      `SELECT n.number, coalesce(x.points, 0)::bigint AS points, coalesce(x.bets, 0)::int AS bets,
              coalesce(x.players, 0)::int AS players, coalesce(x.paid, 0)::bigint AS paid
       FROM generate_series(0, 9) AS n(number)
       LEFT JOIN (
         SELECT b.number, sum(b.amount) AS points, count(*) AS bets, count(DISTINCT b.user_id) AS players, sum(b.payout) AS paid
         FROM bets b JOIN users u ON u.id = b.user_id WHERE ${where} GROUP BY b.number
       ) x ON x.number = n.number ORDER BY n.number`, args),
    db.query(
      `SELECT winning_number AS number, count(*)::int AS wins FROM rounds
       WHERE status = 'SETTLED' AND result_declared_at >= $1 AND result_declared_at < $2 GROUP BY 1`, [from, to]),
    db.query(
      `SELECT to_char(date_trunc('day', b.placed_at AT TIME ZONE $4), 'YYYY-MM-DD') AS day,
              count(DISTINCT b.round_id)::int AS rounds, count(*)::int AS bets, count(DISTINCT b.user_id)::int AS players,
              coalesce(sum(b.amount), 0)::bigint AS wagered, coalesce(sum(b.payout), 0)::bigint AS paid,
              coalesce(sum(b.amount) FILTER (WHERE b.status = 'PENDING'), 0)::bigint AS pending
       FROM bets b JOIN users u ON u.id = b.user_id WHERE ${where}
       GROUP BY 1 ORDER BY 1 DESC LIMIT 120`, [...args, timeZone]),
    db.query(
      `SELECT u.id, u.username, u.display_name, u.is_bot, u.balance, u.disabled_at,
              count(*)::int AS bets, coalesce(sum(b.amount), 0)::bigint AS wagered, coalesce(sum(b.payout), 0)::bigint AS returned,
              count(*) FILTER (WHERE b.status = 'WON')::int AS wins
       FROM bets b JOIN users u ON u.id = b.user_id WHERE ${where}
       GROUP BY u.id ORDER BY wagered DESC, u.id LIMIT 15`, args),
  ]);
  const s = summary.rows[0];
  const winsBy = new Map(wins.rows.map((w) => [w.number, w.wins]));
  const totalPoints = perNumber.rows.reduce((t, r) => t + r.points, 0);
  const settledWagered = s.wagered - s.pending;
  const numbers = perNumber.rows.map((r) => ({
    number: r.number, points: r.points, bets: r.bets, players: r.players, paid: r.paid,
    share: totalPoints ? r.points / totalPoints : 0, timesWon: winsBy.get(r.number) ?? 0,
  }));
  const top = [...numbers].sort((a, b) => b.points - a.points || a.number - b.number)[0];
  const mostWon = [...numbers].sort((a, b) => b.timesWon - a.timesWon || a.number - b.number)[0];
  return {
    range: { from: from.getTime(), to: to.getTime(), includeBots, timeZone },
    summary: {
      rounds: rounds.rows[0].rounds,
      roundsWithBets: s.rounds_with_bets,
      bets: s.bets,
      players: s.players,
      wagered: s.wagered,
      paid: s.paid,
      pending: s.pending,
      houseNet: settledWagered - s.paid,
      payoutRatio: settledWagered ? s.paid / settledWagered : 0,
      winningBets: s.winning_bets,
    },
    numbers,
    topNumber: top && top.points > 0 ? top : null,
    mostWonNumber: mostWon && mostWon.timesWon > 0 ? mostWon : null,
    daily: daily.rows.map((d) => ({ ...d, houseNet: d.wagered - d.pending - d.paid })),
    topPlayers: topPlayers.rows.map((p) => ({
      id: p.id, username: p.username, displayName: p.display_name, isBot: p.is_bot, suspended: Boolean(p.disabled_at),
      balance: p.balance, bets: p.bets, wins: p.wins, wagered: p.wagered, returned: p.returned, net: p.returned - p.wagered,
    })),
  };
}

export async function listUsers(db, { q, kind, limit, offset }) {
  const { rows } = await db.query(
    `SELECT u.*, coalesce(s.bets, 0)::int AS bets, coalesce(s.wagered, 0)::bigint AS wagered,
            coalesce(s.returned, 0)::bigint AS returned, s.last_bet_at, count(*) OVER ()::int AS total_count
     FROM users u
     LEFT JOIN LATERAL (
       SELECT count(*) AS bets, sum(amount) AS wagered, sum(payout) AS returned, max(placed_at) AS last_bet_at
       FROM bets WHERE user_id = u.id
     ) s ON true
     WHERE NOT u.is_admin
       AND ($1::text IS NULL OR u.username ILIKE '%' || $1 || '%' OR u.display_name ILIKE '%' || $1 || '%')
       AND ($2 = 'all' OR ($2 = 'players' AND NOT u.is_bot) OR ($2 = 'simulated' AND u.is_bot) OR ($2 = 'suspended' AND u.disabled_at IS NOT NULL))
     ORDER BY s.last_bet_at DESC NULLS LAST, u.id DESC
     LIMIT $3 OFFSET $4`,
    [q || null, kind, limit, offset],
  );
  return {
    total: rows[0]?.total_count ?? 0,
    users: rows.map((u) => ({
      id: u.id, username: u.username, displayName: u.display_name, isBot: u.is_bot, balance: u.balance,
      suspended: Boolean(u.disabled_at), createdAt: ms(u.created_at), lastLoginAt: ms(u.last_login_at), lastBetAt: ms(u.last_bet_at),
      bets: u.bets, wagered: u.wagered, returned: u.returned, net: u.returned - u.wagered,
    })),
  };
}

export async function userDetail(db, userId) {
  const { rows: [u] } = await db.query('SELECT * FROM users WHERE id = $1 AND NOT is_admin', [userId]);
  if (!u) return null;
  const [stats, bets, ledger, sessions] = await Promise.all([
    db.query(
      `SELECT count(*)::int AS bets, count(DISTINCT round_id)::int AS rounds, count(*) FILTER (WHERE status = 'WON')::int AS wins,
              coalesce(sum(amount), 0)::bigint AS wagered, coalesce(sum(payout), 0)::bigint AS returned,
              coalesce(max(payout), 0)::bigint AS biggest_win
       FROM bets WHERE user_id = $1`, [userId]),
    db.query(
      `SELECT b.*, t.transaction_id, r.winning_number FROM bets b
       JOIN bet_tickets t ON t.id = b.ticket_id JOIN rounds r ON r.id = b.round_id
       WHERE b.user_id = $1 ORDER BY b.id DESC LIMIT 50`, [userId]),
    db.query(
      `SELECT l.*, a.username AS actor_username FROM ledger_entries l LEFT JOIN users a ON a.id = l.actor_id
       WHERE l.user_id = $1 ORDER BY l.id DESC LIMIT 50`, [userId]),
    db.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND expires_at > clock_timestamp()', [userId]),
  ]);
  const st = stats.rows[0];
  return {
    user: {
      id: u.id, username: u.username, displayName: u.display_name, isBot: u.is_bot, balance: u.balance,
      createdAt: ms(u.created_at), lastLoginAt: ms(u.last_login_at),
      suspended: Boolean(u.disabled_at), suspendedAt: ms(u.disabled_at), suspendedReason: u.disabled_reason,
      activeSessions: sessions.rows[0].n,
    },
    stats: {
      bets: st.bets, rounds: st.rounds, wins: st.wins, wagered: st.wagered, returned: st.returned,
      net: st.returned - st.wagered, biggestWin: st.biggest_win,
    },
    bets: bets.rows.map((b) => ({
      id: b.id, roundId: b.round_id, number: b.number, amount: b.amount, status: b.status, payout: b.payout,
      placedAt: ms(b.placed_at), transactionId: b.transaction_id, winningNumber: b.winning_number,
    })),
    ledger: ledger.rows.map((l) => ({
      id: l.id, transactionId: l.transaction_id, type: l.type, amount: l.amount, balanceAfter: l.balance_after,
      roundId: l.round_id, memo: l.memo, createdAt: ms(l.created_at), actor: l.actor_username,
    })),
  };
}

export async function listAudit(db, { action, limit, before }) {
  const { rows } = await db.query(
    `SELECT a.*, u.username FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     WHERE ($1::text IS NULL OR a.action = $1) AND ($2::bigint IS NULL OR a.id < $2)
     ORDER BY a.id DESC LIMIT $3`,
    [action || null, before, limit],
  );
  return rows.map((a) => ({
    id: a.id, createdAt: ms(a.created_at), action: a.action, username: a.username, userId: a.user_id,
    roundId: a.round_id, ip: a.ip, details: a.details,
  }));
}

export async function auditActions(db) {
  const { rows } = await db.query('SELECT DISTINCT action FROM audit_log ORDER BY action');
  return rows.map((r) => r.action);
}
