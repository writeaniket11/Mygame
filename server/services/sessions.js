import { createHash, randomBytes } from 'node:crypto';

export const SESSION_COOKIE = 'ls_sid';

const hashToken = (token) => createHash('sha256').update(token).digest();

export async function createSession(pool, userId, { ttlMs, ip, userAgent }) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlMs);
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent) VALUES ($1, $2, $3, $4, $5)`,
    [hashToken(token), userId, expiresAt, ip, String(userAgent || '').slice(0, 300)],
  );
  return { token, expiresAt };
}

// Returns { userId, tokenHash } for a valid, unexpired session, else null.
// Sliding expiry: last_seen_at / expires_at refresh at most once a minute.
export async function resolveSession(pool, token, { ttlMs, adminTtlMs } = {}) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const tokenHash = hashToken(token);
  const { rows } = await pool.query(
    `SELECT s.user_id, s.expires_at, s.last_seen_at, u.is_admin FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > clock_timestamp() AND u.disabled_at IS NULL`,
    [tokenHash],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.is_admin && adminTtlMs) ttlMs = adminTtlMs;
  if (ttlMs && Date.now() - row.last_seen_at.getTime() > 60_000) {
    pool.query(
      `UPDATE sessions SET last_seen_at = clock_timestamp(), expires_at = clock_timestamp() + $2 * interval '1 millisecond'
       WHERE token_hash = $1`,
      [tokenHash, ttlMs],
    ).catch(() => {});
  }
  return { userId: row.user_id, tokenHash };
}

export async function destroySession(pool, token) {
  if (typeof token !== 'string') return;
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

export async function destroyUserSessions(pool, userId) {
  await pool.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

export async function purgeExpiredSessions(pool) {
  await pool.query('DELETE FROM sessions WHERE expires_at < clock_timestamp()');
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key || key in out) continue;
    try { out[key] = decodeURIComponent(part.slice(idx + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}
