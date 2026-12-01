'use client';

// Real-time game state. Holds the authoritative round pushed by the server,
// keeps a clock offset synced with the server (so every client shows the same
// countdown) and exposes the player's balance and current-round bets.
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { derivePhase } from '@/lib/phase';

const GameContext = createContext(null);

// "ws": WebSocket push from the long-running server. "poll": serverless hosts
// (Vercel) – the client polls the state endpoint, timed to phase boundaries.
const TRANSPORT = process.env.NEXT_PUBLIC_LS_TRANSPORT === 'poll' ? 'poll' : 'ws';
const POLL_MS = 2_000;
const POLL_FAST_MS = 1_000;
const POLL_HIDDEN_MS = 10_000;

function nextBoundary(round, serverNow, config) {
  if (!round) return null;
  const marks = [round.bettingClosesAt, round.endsAt, round.spinEndsAt];
  if (round.status === 'SETTLED' && round.settledAt && config) marks.push(round.settledAt + config.resultDisplayMs);
  return marks.filter((t) => t && t > serverNow).sort((a, b) => a - b)[0] ?? null;
}

function startPolling({ dispatch, addSample }) {
  let stopped = false;
  let timer;
  let failures = 0;
  let offset = 0;

  const schedule = (ms) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(poll, Math.max(50, ms));
  };

  async function poll() {
    if (stopped) return;
    const t0 = Date.now();
    try {
      const snap = await api('/game/state');
      const t1 = Date.now();
      offset = snap.serverNow + (t1 - t0) / 2 - t1;
      addSample(offset, t1 - t0);
      failures = 0;
      dispatch({ type: 'CONN', conn: 'open' });
      dispatch({ type: 'HELLO', msg: snap });
      if (document.visibilityState === 'hidden') return schedule(POLL_HIDDEN_MS);
      const serverNow = Date.now() + offset;
      const busy = snap.round && snap.round.status !== 'OPEN';
      let delay = busy ? POLL_FAST_MS : POLL_MS;
      // land a poll just after the next phase boundary so transitions show promptly
      const boundary = nextBoundary(snap.round, serverNow, snap.config);
      if (boundary && boundary - serverNow + 120 < delay) delay = boundary - serverNow + 120;
      schedule(delay);
    } catch (err) {
      if (err?.status === 401) return; // api() redirects to the login page
      failures += 1;
      dispatch({ type: 'CONN', conn: 'reconnecting' });
      schedule(Math.min(15_000, 1_000 * 2 ** Math.min(failures, 4)));
    }
  }

  const onVisible = () => { if (document.visibilityState === 'visible') schedule(0); };
  document.addEventListener('visibilitychange', onVisible);
  poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

const initialState = {
  conn: 'connecting',
  ready: false,
  config: null,
  round: null,
  recent: [],
  history: [],
  me: null,
  roundBets: [],
  roundBetsRoundId: null,
  pool: null,
  myResults: {},
  lastResult: null,
};

function mineFromBets(bets, round) {
  if (!bets.length) return null;
  const wagered = bets.reduce((s, b) => s + b.amount, 0);
  const payout = bets
    .filter((b) => b.number === round.winningNumber)
    .reduce((s, b) => s + b.amount * round.payoutMultiplier, 0);
  return { wagered, payout, net: payout - wagered, numbers: bets.map((b) => b.number) };
}

function mergeBets(existing, incoming) {
  const byId = new Map(existing.map((b) => [b.id, b]));
  for (const b of incoming) byId.set(b.id, b);
  return [...byId.values()].sort((a, b) => a.placedAt - b.placedAt || a.number - b.number);
}

function reducer(state, action) {
  switch (action.type) {
    case 'HELLO': {
      const { me, ...msg } = action.msg;
      const { roundBets, ...user } = me;
      const settledMine = msg.round && msg.history.find((h) => h.id === msg.round.id)?.mine;
      return {
        ...state,
        lastResult: settledMine
          ? { roundId: msg.round.id, winningNumber: msg.round.winningNumber, ...settledMine }
          : state.lastResult?.roundId === msg.round?.id ? state.lastResult : null,
        ready: true,
        config: msg.config,
        round: msg.round,
        recent: msg.recent,
        history: msg.history,
        me: user,
        // bets are append-only, so merging never resurrects anything – it just
        // avoids a stale in-flight poll briefly hiding a bet placed just now
        roundBets: msg.round && msg.round.id === state.roundBetsRoundId ? mergeBets(state.roundBets, roundBets) : roundBets,
        roundBetsRoundId: msg.round?.id ?? null,
        pool: msg.pool,
      };
    }
    case 'CONN':
      return { ...state, conn: action.conn };
    case 'ROUND': {
      const r = action.round;
      if (state.round && r.id < state.round.id) return state; // stale
      const next = { ...state, round: r };
      if (r.id !== state.roundBetsRoundId) {
        next.roundBets = [];
        next.roundBetsRoundId = r.id;
      }
      if (r.status === 'OPEN' && state.round?.id !== r.id) next.lastResult = null;
      return next;
    }
    case 'SETTLED': {
      const r = action.round;
      const recent = [r, ...state.recent.filter((x) => x.id !== r.id)].slice(0, 20);
      const local = state.roundBetsRoundId === r.id ? mineFromBets(state.roundBets, r) : null;
      const mine = state.myResults[r.id] ?? local;
      const history = [{ ...r, mine }, ...state.history.filter((h) => h.id !== r.id)].slice(0, 20);
      return { ...state, round: state.round?.id === r.id ? r : state.round, recent, history };
    }
    case 'MY_RESULT': {
      const m = action.msg;
      const mine = { wagered: m.wagered, payout: m.payout, net: m.net, numbers: m.numbers };
      return {
        ...state,
        me: state.me ? { ...state.me, balance: m.balance } : state.me,
        myResults: { ...state.myResults, [m.roundId]: mine },
        history: state.history.map((h) => (h.id === m.roundId ? { ...h, mine } : h)),
        lastResult: { roundId: m.roundId, winningNumber: m.winningNumber, ...mine },
      };
    }
    case 'POOL':
      if (state.round && action.pool.roundId !== state.round.id) return state;
      return { ...state, pool: action.pool };
    case 'ME': {
      const sameRound = action.msg.roundId === state.round?.id;
      return {
        ...state,
        me: state.me ? { ...state.me, balance: action.msg.balance } : state.me,
        roundBets: sameRound ? mergeBets(state.roundBets, action.msg.roundBets) : state.roundBets,
        roundBetsRoundId: sameRound ? action.msg.roundId : state.roundBetsRoundId,
      };
    }
    case 'BALANCE':
      return { ...state, me: state.me ? { ...state.me, balance: action.balance } : state.me };
    case 'BET_PLACED': {
      const { ticket, balance } = action.result;
      const sameRound = ticket.roundId === state.round?.id;
      return {
        ...state,
        me: state.me ? { ...state.me, balance } : state.me,
        roundBets: sameRound ? mergeBets(state.roundBets, ticket.bets) : state.roundBets,
      };
    }
    default:
      return state;
  }
}

export function GameProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const offsetRef = useRef(0);
  const samplesRef = useRef([]);
  const wsRef = useRef(null);

  const getNow = useCallback(() => Date.now() + offsetRef.current, []);

  const addSample = useCallback((offset, rtt) => {
    const samples = [...samplesRef.current, { offset, rtt }].slice(-8);
    samplesRef.current = samples;
    // the lowest-latency sample gives the most accurate offset
    const best = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    offsetRef.current = best.offset;
  }, []);

  useEffect(() => {
    if (TRANSPORT === 'poll') return startPolling({ dispatch, addSample });
    let stopped = false;
    let retry = 0;
    let reconnectTimer;
    let timeTimer;
    let burstTimers = [];

    const sendTime = () => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'time', t0: Date.now() }));
    };

    const handle = (msg) => {
      switch (msg.type) {
        case 'hello':
          if (samplesRef.current.length === 0) offsetRef.current = msg.serverNow - Date.now();
          dispatch({ type: 'HELLO', msg });
          break;
        case 'time': {
          const now = Date.now();
          const rtt = now - msg.t0;
          if (rtt >= 0 && rtt < 10_000) addSample(msg.serverNow + rtt / 2 - now, rtt);
          break;
        }
        case 'round':
          dispatch({ type: 'ROUND', round: msg.round });
          break;
        case 'settled':
          dispatch({ type: 'SETTLED', round: msg.round });
          break;
        case 'my_result':
          dispatch({ type: 'MY_RESULT', msg });
          break;
        case 'pool':
          dispatch({ type: 'POOL', pool: msg.pool });
          break;
        case 'me':
          dispatch({ type: 'ME', msg });
          break;
        case 'balance':
          dispatch({ type: 'BALANCE', balance: msg.balance });
          break;
        default:
      }
    };

    const connect = () => {
      if (stopped) return;
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        samplesRef.current = [];
        dispatch({ type: 'CONN', conn: 'open' });
        burstTimers = [0, 250, 600, 1200].map((d) => setTimeout(sendTime, d));
      };
      ws.onmessage = (e) => {
        try {
          handle(JSON.parse(e.data));
        } catch {
          /* ignore malformed */
        }
      };
      ws.onclose = (e) => {
        if (stopped) return;
        if (e.code === 4001) {
          window.location.assign('/login');
          return;
        }
        dispatch({ type: 'CONN', conn: 'reconnecting' });
        retry += 1;
        if (retry >= 2) api('/me').catch(() => {}); // redirects to login if the session is gone
        reconnectTimer = setTimeout(connect, Math.min(10_000, 400 * 2 ** retry));
      };
    };

    connect();
    timeTimer = setInterval(sendTime, 15_000);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resync' }));
        sendTime();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stopped = true;
      clearTimeout(reconnectTimer);
      clearInterval(timeTimer);
      burstTimers.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', onVisible);
      wsRef.current?.close();
    };
  }, [addSample]);

  const betPlaced = useCallback((result) => dispatch({ type: 'BET_PLACED', result }), []);
  const setBalance = useCallback((balance) => dispatch({ type: 'BALANCE', balance }), []);

  const value = useMemo(
    () => ({ ...state, getNow, betPlaced, setBalance }),
    [state, getNow, betPlaced, setBalance],
  );
  return <GameContext.Provider value={value}>{children}</GameContext.Provider>;
}

export function useGame() {
  const ctx = useContext(GameContext);
  if (!ctx) throw new Error('useGame must be used inside <GameProvider>');
  return ctx;
}

// Server-synced "now", re-rendering the caller every `intervalMs`.
export function useServerNow(intervalMs = 200) {
  const { getNow } = useGame();
  const [now, setNow] = useState(() => getNow());
  useEffect(() => {
    const id = setInterval(() => setNow(getNow()), intervalMs);
    return () => clearInterval(id);
  }, [getNow, intervalMs]);
  return now;
}

// Current UI phase; only re-renders the caller when the phase changes.
export function usePhase() {
  const { round, getNow } = useGame();
  const [phase, setPhase] = useState(() => derivePhase(round, getNow()));
  useEffect(() => {
    setPhase(derivePhase(round, getNow()));
    const id = setInterval(() => setPhase(derivePhase(round, getNow())), 100);
    return () => clearInterval(id);
  }, [round, getNow]);
  return phase;
}
