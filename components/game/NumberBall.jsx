import { numberVars } from '@/lib/numbers';

export default function NumberBall({ n, size = 'md', className = '', title }) {
  if (n === null || n === undefined) return <span className={`ball ball-${size} ball-empty ${className}`}>–</span>;
  return (
    <span className={`ball ball-${size} ${className}`} style={numberVars(n)} title={title ?? `Number ${n}`}>
      {n}
    </span>
  );
}
