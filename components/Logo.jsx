export default function Logo({ size = 34, withText = true }) {
  return (
    <span className="logo">
      <svg width={size} height={size} viewBox="-20 -20 40 40" aria-hidden>
        <defs>
          <linearGradient id="logo-gold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fff1b8" />
            <stop offset="0.5" stopColor="#f5c542" />
            <stop offset="1" stopColor="#a8761a" />
          </linearGradient>
        </defs>
        <circle r="18" fill="#0b0f1f" stroke="url(#logo-gold)" strokeWidth="3" />
        {Array.from({ length: 10 }, (_, i) => (
          <line key={i} x1="0" y1="-6" x2="0" y2="-15" stroke="url(#logo-gold)" strokeWidth="1.6"
            strokeLinecap="round" transform={`rotate(${i * 36})`} opacity={i % 2 ? 0.55 : 1} />
        ))}
        <circle r="5" fill="url(#logo-gold)" />
        <path d="M0 -21 L-4 -13 L4 -13 Z" fill="#fff1b8" />
      </svg>
      {withText && (
        <span className="logo-text">
          Lucky<span>Spin</span>
        </span>
      )}
    </span>
  );
}
