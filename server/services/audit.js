// Append-only audit trail. Pass a transaction client to make the audit row
// part of the same atomic unit as the action it describes.
export async function audit(db, { action, userId = null, roundId = null, ip = null, details = {} }) {
  await db.query(
    'INSERT INTO audit_log (action, user_id, round_id, ip, details) VALUES ($1, $2, $3, $4, $5)',
    [action, userId, roundId, ip, JSON.stringify(details)],
  );
}

// Fire-and-forget variant for events outside a transaction (e.g. rejections).
export function auditAsync(pool, entry, log) {
  audit(pool, entry).catch((err) => log?.warn?.(`audit write failed: ${err.message}`));
}
