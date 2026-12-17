// Gráfica del pulso de una sesión: línea del pulso sobre bandas de color por fase (rojo esfuerzo, verde suave o andar,
// azul calentar o enfriar). SVG sin dependencias; la tabla de debajo da las mismas cifras para quien no vea la gráfica.
export interface HrChartProps {
  /** Segundo dentro de la sesión y lpm. */
  points: { t: number; bpm: number }[];
  bands: { start: number; seconds: number; tone: 'hard' | 'easy' | 'calm' }[];
  durationSec: number;
  label: string;
}

const W = 360;
const H = 170;
const M = { l: 34, r: 8, t: 8, b: 20 };
const TONE: Record<string, string> = { hard: '#ef4444', easy: '#22c55e', calm: '#3b82f6' };

export function HrChart({ points, bands, durationSec, label }: HrChartProps) {
  if (!points.length || durationSec <= 0) return null;
  const lo = Math.floor((Math.min(...points.map((p) => p.bpm)) - 5) / 10) * 10;
  const hi = Math.ceil((Math.max(...points.map((p) => p.bpm)) + 5) / 10) * 10;
  const x = (t: number) => M.l + (Math.min(Math.max(t, 0), durationSec) / durationSec) * (W - M.l - M.r);
  const y = (b: number) => M.t + (1 - (b - lo) / (hi - lo || 1)) * (H - M.t - M.b);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.bpm).toFixed(1)}`).join(' ');
  const ticks = [0, 0.5, 1].map((f) => Math.round((durationSec * f) / 60));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="hr-chart" style={{ width: '100%', height: 'auto' }}>
      {bands.map((b, i) => (
        <rect key={i} x={x(b.start)} y={M.t} width={Math.max(0.5, x(b.start + b.seconds) - x(b.start))} height={H - M.t - M.b} fill={TONE[b.tone]} opacity={0.2} />
      ))}
      {[lo, (lo + hi) / 2, hi].map((v) => (
        <g key={v}>
          <line x1={M.l} x2={W - M.r} y1={y(v)} y2={y(v)} stroke="currentColor" opacity={0.15} />
          <text x={M.l - 4} y={y(v) + 3} textAnchor="end" fontSize="10" fill="currentColor" opacity={0.75}>{Math.round(v)}</text>
        </g>
      ))}
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      {ticks.map((m, i) => (
        <text key={i} x={i === 0 ? M.l : i === 2 ? W - M.r : (M.l + W - M.r) / 2} y={H - 5} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'} fontSize="10" fill="currentColor" opacity={0.75}>{m} min</text>
      ))}
    </svg>
  );
}
