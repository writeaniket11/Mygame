'use client';

// Animated 10-segment wheel. The winning number always comes from the
// server; the animation is a pure function of (previous result, winning
// number, round id, server spin start/end, synced server clock), so every
// client shows the same motion and lands on the same segment – including
// clients that join mid-spin.
import { useEffect, useMemo, useRef } from 'react';
import { NUMBER_COLORS } from '@/lib/numbers';

const SEG = 36;
const SPINS = 6;
const R_OUT = 176;
const R_IN = 50;
const R_TEXT = 128;

const mod = (a, n) => ((a % n) + n) % n;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Short smooth acceleration, fast spin, long gradual deceleration.
// Velocity ramps linearly for the first 12%, then decays as (1-s)^3.
export function spinEase(p) {
  const a = 0.12;
  const total = a / 2 + (1 - a) / 4;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  if (p < a) return (p * p) / (2 * a) / total;
  const s = (p - a) / (1 - a);
  return (a / 2 + ((1 - a) * (1 - (1 - s) ** 4)) / 4) / total;
}

// Small deterministic offset inside the segment so landings look natural
// but are identical on every client.
function jitter(roundId) {
  if (!roundId) return 0;
  let h = Math.imul(roundId, 2654435761) >>> 0;
  h ^= h >>> 15;
  return (h % 2000) / 100 - 10; // [-10, 10) degrees, segment half-width is 18
}

export const restAngle = (n, roundId) => (n === null || n === undefined ? 0 : -n * SEG + jitter(roundId));

const pt = (r, deg) => {
  const rad = (deg * Math.PI) / 180;
  return [r * Math.sin(rad), -r * Math.cos(rad)];
};

function segmentPath(i) {
  const a0 = i * SEG - SEG / 2;
  const a1 = a0 + SEG;
  const [x0, y0] = pt(R_IN, a0);
  const [x1, y1] = pt(R_OUT, a0);
  const [x2, y2] = pt(R_OUT, a1);
  const [x3, y3] = pt(R_IN, a1);
  const f = (v) => v.toFixed(2);
  return `M${f(x0)} ${f(y0)}L${f(x1)} ${f(y1)}A${R_OUT} ${R_OUT} 0 0 1 ${f(x2)} ${f(y2)}L${f(x3)} ${f(y3)}A${R_IN} ${R_IN} 0 0 0 ${f(x0)} ${f(y0)}Z`;
}

export default function Wheel({ round, previous, getNow, phase }) {
  const rotorRef = useRef(null);
  const pointerRef = useRef(null);
  const wrapRef = useRef(null);
  const segments = useMemo(() => NUMBER_COLORS.map((c, i) => ({ i, c, d: segmentPath(i) })), []);
  const bulbs = useMemo(() => Array.from({ length: 30 }, (_, i) => pt(194, i * 12)), []);

  const hasResult = round && round.winningNumber !== null && round.winningNumber !== undefined && round.spinStartedAt;
  const showWinner = hasResult && phase === 'RESULT';

  useEffect(() => {
    const rotor = rotorRef.current;
    if (!rotor) return undefined;
    const from = previous ? restAngle(previous.winningNumber, previous.id) : 0;
    let raf = 0;
    let lastSeg = null;

    if (!hasResult) {
      rotor.setAttribute('transform', `rotate(${from})`);
      wrapRef.current?.classList.remove('is-spinning');
      return undefined;
    }
    const target = restAngle(round.winningNumber, round.id);
    const travel = SPINS * 360 + mod(target - from, 360);
    const duration = Math.max(1, round.spinEndsAt - round.spinStartedAt);

    const frame = () => {
      const p = clamp((getNow() - round.spinStartedAt) / duration, 0, 1);
      const angle = from + travel * spinEase(p);
      rotor.setAttribute('transform', `rotate(${angle.toFixed(3)})`);
      // flick the pointer each time a segment boundary passes under it
      const seg = Math.floor((angle + SEG / 2) / SEG);
      if (lastSeg !== null && seg !== lastSeg && p < 0.985 && pointerRef.current?.animate) {
        pointerRef.current.animate(
          [{ transform: 'rotate(-16deg)' }, { transform: 'rotate(0deg)' }],
          { duration: Math.min(140, 40 + p * 160), easing: 'ease-out' },
        );
      }
      lastSeg = seg;
      wrapRef.current?.classList.toggle('is-spinning', p > 0 && p < 1);
      if (p < 1) raf = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [hasResult, round?.id, round?.winningNumber, round?.spinStartedAt, round?.spinEndsAt, previous?.id, previous?.winningNumber, getNow]);

  return (
    <div className={`wheel ${showWinner ? 'has-winner' : ''}`} ref={wrapRef}>
      <svg viewBox="-215 -222 430 437" role="img" aria-label={showWinner ? `Wheel stopped on ${round.winningNumber}` : 'Number wheel 0 to 9'}>
        <defs>
          <radialGradient id="wheel-glow" r="0.5">
            <stop offset="0.7" stopColor="#f5c542" stopOpacity="0.25" />
            <stop offset="1" stopColor="#f5c542" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="rim-gold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fff1b8" />
            <stop offset="0.35" stopColor="#f5c542" />
            <stop offset="0.65" stopColor="#a8761a" />
            <stop offset="1" stopColor="#ffe08a" />
          </linearGradient>
          <radialGradient id="hub-gold" cx="0.4" cy="0.35" r="0.75">
            <stop offset="0" stopColor="#fff4c7" />
            <stop offset="0.45" stopColor="#f5c542" />
            <stop offset="1" stopColor="#8a5e12" />
          </radialGradient>
          {segments.map(({ i, c }) => (
            <radialGradient key={i} id={`seg-${i}`} cx="0" cy="0" r={R_OUT} gradientUnits="userSpaceOnUse">
              <stop offset="0.28" stopColor="#0a0e1d" />
              <stop offset="0.7" stopColor={c} stopOpacity="0.55" />
              <stop offset="1" stopColor={c} stopOpacity="0.95" />
            </radialGradient>
          ))}
        </defs>

        <circle r="214" fill="url(#wheel-glow)" />
        <circle r="194" fill="#0a0d1a" stroke="url(#rim-gold)" strokeWidth="16" />
        <g className="wheel-bulbs">
          {bulbs.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r="3.2" className={i % 2 ? 'bulb bulb-b' : 'bulb bulb-a'} />
          ))}
        </g>

        <g ref={rotorRef} className="wheel-rotor">
          {segments.map(({ i, d }) => (
            <path
              key={i}
              d={d}
              fill={`url(#seg-${i})`}
              stroke="#f5c542"
              strokeOpacity="0.55"
              strokeWidth="1.5"
              className={showWinner && round.winningNumber === i ? 'seg seg-win' : 'seg'}
              style={{ '--c': NUMBER_COLORS[i] }}
            />
          ))}
          {segments.map(({ i }) => {
            const [x, y] = pt(R_TEXT, i * SEG);
            return (
              <text key={i} x={x} y={y} transform={`rotate(${i * SEG} ${x} ${y})`} className="seg-label" dominantBaseline="central" textAnchor="middle">
                {i}
              </text>
            );
          })}
          <circle r={R_OUT} fill="none" stroke="#f5c542" strokeOpacity="0.35" strokeWidth="2" />
        </g>

        <circle r={R_IN + 2} fill="url(#hub-gold)" stroke="#5c3d08" strokeWidth="2" />
        <circle r={R_IN - 8} fill="#0b0f1f" stroke="#f5c542" strokeOpacity="0.6" strokeWidth="1.5" />
        <text className={`hub-label ${showWinner ? 'is-result' : ''}`} textAnchor="middle" dominantBaseline="central"
          style={showWinner ? { fill: NUMBER_COLORS[round.winningNumber] } : undefined}>
          {showWinner ? round.winningNumber : '★'}
        </text>

        <g ref={pointerRef} className="wheel-pointer">
          <path d="M0 -168 L-17 -212 Q0 -222 17 -212 Z" fill="url(#rim-gold)" stroke="#5c3d08" strokeWidth="1.5" />
          <circle cx="0" cy="-204" r="4" fill="#fff6d0" />
        </g>
      </svg>
    </div>
  );
}
