export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function api(path, { method = 'GET', body, signal, redirectOn401 = true } = {}) {
  const isWrite = method !== 'GET' && method !== 'HEAD';
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: isWrite ? { 'Content-Type': 'application/json' } : undefined,
      body: isWrite ? JSON.stringify(body ?? {}) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK', 'Network error – check your connection and try again.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    if (res.status === 401 && redirectOn401 && typeof window !== 'undefined') {
      const loginPath = window.location.pathname.startsWith('/admin') ? '/admin/login' : '/login';
      window.location.assign(`${loginPath}?next=${encodeURIComponent(window.location.pathname)}`);
    }
    throw new ApiError(res.status, data?.error?.code ?? `HTTP_${res.status}`, data?.error?.message ?? 'Request failed.', data?.error?.details);
  }
  return data;
}
