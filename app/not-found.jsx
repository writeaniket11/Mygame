import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <h1>Page not found</h1>
        <p className="muted">That page does not exist.</p>
        <Link href="/play" className="btn btn-gold">Back to the table</Link>
      </div>
    </div>
  );
}
