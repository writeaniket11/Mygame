'use client';

import { Clock, Lock, ShieldCheck, Sparkles, Target, Trophy } from 'lucide-react';
import PageHeader from '@/components/ui/PageHeader';
import { useGame } from '@/components/game/GameProvider';
import { fmtPoints } from '@/lib/format';

export default function GameRules() {
  const { config } = useGame();
  const c = config ?? { roundDurationMs: 60000, lockWindowMs: 10000, minBet: 10, maxBet: 1000, payoutMultiplier: 9, spinDurationMs: 8000 };
  const s = (ms) => `${Math.round(ms / 1000)} seconds`;
  return (
    <div className="page rules-page">
      <PageHeader title="Game Rules" subtitle="LuckySpin is a points-only entertainment simulation. There is no real money anywhere in the game." />

      <div className="rules-grid">
        <section className="card rule">
          <Target className="rule-icon" />
          <h2>How to play</h2>
          <ul>
            <li>Pick one or more numbers from <strong>0 to 9</strong>.</li>
            <li>Give each number its own amount, from <strong>{fmtPoints(c.minBet)}</strong> to <strong>{fmtPoints(c.maxBet)}</strong> points.</li>
            <li>Your total bet is the sum of the amounts on every number you picked.</li>
            <li>You can only bet the points you have.</li>
          </ul>
        </section>

        <section className="card rule">
          <Clock className="rule-icon" />
          <h2>Round timing</h2>
          <ul>
            <li>Each round lasts exactly <strong>{s(c.roundDurationMs)}</strong>.</li>
            <li>Betting is open while more than <strong>{s(c.lockWindowMs)}</strong> remain.</li>
            <li>When {s(c.lockWindowMs)} remain, betting closes automatically.</li>
            <li>When the timer reaches zero the wheel spins (about {s(c.spinDurationMs)}), the winning number is declared, bets are settled and the next round opens.</li>
          </ul>
        </section>

        <section className="card rule rule-strong">
          <Lock className="rule-icon" />
          <h2>The {Math.round(c.lockWindowMs / 1000)}-second lock</h2>
          <ul>
            <li>No new bets during the final {s(c.lockWindowMs)}.</li>
            <li>No changes to an existing bet during the final {s(c.lockWindowMs)} – or at any time once submitted.</li>
            <li>Submitted bets <strong>can never be cancelled or withdrawn</strong>.</li>
            <li>Each number can be bet once per round. You may add bets on other numbers while betting is open.</li>
            <li>The lock is enforced by the server using its own clock – not by your browser.</li>
          </ul>
        </section>

        <section className="card rule">
          <Trophy className="rule-icon" />
          <h2>Winning</h2>
          <ul>
            <li>If the wheel lands on one of your numbers, you receive <strong>{c.payoutMultiplier}×</strong> the points you placed on that number.</li>
            <li>Example: 100 on 2, 200 on 5, 500 on 7 = 800 points. If 7 wins you receive {fmtPoints(500 * c.payoutMultiplier)} points.</li>
            <li>Points on the other numbers are lost.</li>
          </ul>
        </section>

        <section className="card rule">
          <ShieldCheck className="rule-icon" />
          <h2>Fairness &amp; records</h2>
          <ul>
            <li>The winning number is drawn on the server with a cryptographically secure random generator. Your browser only animates it.</li>
            <li>Every round has exactly one result, recorded once and never changed.</li>
            <li>Bets and point transactions are stored in an append-only ledger with transaction IDs.</li>
          </ul>
        </section>

        <section className="card rule">
          <Sparkles className="rule-icon" />
          <h2>Points only</h2>
          <ul>
            <li>Points are simulated and have <strong>no monetary value</strong>.</li>
            <li>There are no deposits, withdrawals, cash prizes or redeemable rewards.</li>
            <li>Ran out? A free practice refill is available when your balance drops below the minimum bet.</li>
            <li>Some players at the table are simulated participants.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}
