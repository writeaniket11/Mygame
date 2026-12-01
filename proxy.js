// Page guard (Next.js 16 "proxy", formerly middleware). Redirects visitors
// without a session cookie away from game pages. It only checks that the
// cookie exists – every API call still validates the session on the server.
import { NextResponse } from 'next/server';

const SESSION_COOKIE = 'ls_sid';

export function proxy(request) {
  const { pathname, search } = request.nextUrl;
  const hasSession = request.cookies.has(SESSION_COOKIE);
  if (pathname === '/') {
    return NextResponse.redirect(new URL(hasSession ? '/play' : '/login', request.url));
  }
  if (pathname === '/admin/login') return NextResponse.next();
  if (!hasSession) {
    const url = new URL(pathname.startsWith('/admin') ? '/admin/login' : '/login', request.url);
    url.searchParams.set('next', pathname + search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/admin', '/admin/:path*', '/play/:path*', '/bets/:path*', '/history/:path*', '/points/:path*', '/rules/:path*', '/profile/:path*'],
};
