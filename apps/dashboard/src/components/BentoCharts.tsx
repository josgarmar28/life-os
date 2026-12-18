import { useId } from 'react';
import type { Point } from '@shared/stats.ts';

const DOW = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];
const dow = (d: string) => DOW[new Date(`${d}T12:00:00Z`).getUTCDay()];

/** Línea con relleno degradado (la tendencia de un indicador en el periodo). Sin ejes: el valor va en la ficha. */
export function AreaChart({ series, from, to, height = 64, label }: { series: Point[]; from: string; to: string; height?: number; label: string }) {
  const W = 240;
  const H = height;
  const id = `ac${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  if (series.length < 2) return <svg className="area-chart empty" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: aún sin tendencia`}><line x1="4" x2={W - 4} y1={H - 6} y2={H - 6} /></svg>;
  const span = Math.max(1, (Date.parse(to) - Date.parse(from)) / 86400000);
  const vals = series.map((p) => p.value);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (hi === lo) { hi += 1; lo -= 1; }
  const m = (hi - lo) * 0.18;
  lo -= m; hi += m;
  const x = (d: string) => 4 + ((Date.parse(d) - Date.parse(from)) / 86400000 / span) * (W - 8);
  const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (H - 10);
  const pts = series.map((p) => [x(p.date), y(p.value)] as const);
  const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
  const area = `${line} L${pts[pts.length - 1][0].toFixed(1)},${H} L${pts[0][0].toFixed(1)},${H} Z`;
  const last = pts[pts.length - 1];
  return (
    <svg className="area-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
      aria-label={`${label}: ${series.length} días con dato, de ${Math.min(...vals)} a ${Math.max(...vals)}`}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.42" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path d={line} className="line" vectorEffect="non-scaling-stroke" />
      <circle cx={last[0]} cy={last[1]} r="3.4" className="dot" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Barras de las últimas noches/días con dato (hasta 7), con la inicial del día. */
export function MiniBars({ series, label, format }: { series: Point[]; label: string; format: (v: number) => string }) {
  const pts = series.slice(-7);
  if (!pts.length) return null;
  const max = Math.max(...pts.map((p) => p.value), 1e-9);
  return (
    <div className="bars" role="img" aria-label={`${label}: ${pts.map((p) => `${dow(p.date)} ${format(p.value)}`).join(', ')}`}>
      {pts.map((p, i) => (
        <div key={p.date} className="bar-col">
          <span className={i === pts.length - 1 ? 'bar last' : 'bar'} style={{ height: `${Math.max(10, (p.value / max) * 100)}%` }} />
          <span className="bar-l" aria-hidden="true">{dow(p.date)}</span>
        </div>
      ))}
    </div>
  );
}
