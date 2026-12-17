import { useId } from 'react';

/** Anillo de progreso con degradado (hecho / total). El número va en el centro. */
export function Ring({ done, total, size = 84, label }: { done: number; total: number; size?: number; label: string }) {
  const id = `ring${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const stroke = 9;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = total ? Math.min(1, done / total) : 0;
  return (
    <div className="ring" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff9a76" />
            <stop offset="0.55" stopColor="#a78bfa" />
            <stop offset="1" stopColor="#5eead4" />
          </linearGradient>
        </defs>
        <circle className="track" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} />
        <circle className="arc" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round"
          stroke={`url(#${id})`} strokeDasharray={c} strokeDashoffset={c * (1 - pct)} />
      </svg>
      <span className="ring-text" aria-hidden="true">{done}/{total}</span>
    </div>
  );
}
