import { randomBytes } from 'node:crypto';

// Crockford base32 (no I, L, O, U) – unambiguous when read aloud or copied.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function randomCode(length = 12) {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] & 31];
  return out;
}

// e.g. TXN-20261201-7K3QZ9M2HD4P
export function transactionId(prefix = 'TXN') {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `${prefix}-${ymd}-${randomCode(12)}`;
}
