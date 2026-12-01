import { AppError } from '../lib/errors.js';

export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
}

export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin navigations/fetches from older browsers
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// CSRF defence for state-changing API calls: the session cookie is
// SameSite=Lax, requests must be JSON (cross-site forms cannot send it
// without a CORS preflight we never approve) and the Origin must match.
export function csrfGuard(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (!sameOrigin(req)) return next(new AppError('BAD_ORIGIN', 'Cross-origin request rejected.', 403));
  if (!req.is('application/json')) {
    return next(new AppError('UNSUPPORTED_MEDIA_TYPE', 'Requests must be JSON.', 415));
  }
  next();
}
