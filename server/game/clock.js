// Tracks the offset between this process and the database clock. The
// database clock is the single time authority: it stamps round schedules and
// decides (inside a trigger) whether a bet arrived before betting closed.
export class DbClock {
  constructor(pool) {
    this.pool = pool;
    this.offset = 0;
    this.bestRtt = Infinity;
    this.samplesAt = 0;
  }

  async sync(samples = 3) {
    let best = null;
    for (let i = 0; i < samples; i++) {
      const t0 = Date.now();
      const { rows } = await this.pool.query(
        `SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now`,
      );
      const t1 = Date.now();
      const rtt = t1 - t0;
      const offset = rows[0].now + rtt / 2 - t1;
      if (!best || rtt < best.rtt) best = { rtt, offset };
    }
    this.offset = best.offset;
    this.bestRtt = best.rtt;
    this.samplesAt = Date.now();
    return best;
  }

  now() {
    return Date.now() + this.offset;
  }
}
