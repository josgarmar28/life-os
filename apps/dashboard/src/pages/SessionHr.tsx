// Pantalla de una sesión de cardio con su pulso: cifras, gráfica con las fases y tabla por tramo. Todo calculado al leer
// (`@shared/session-hr.ts`); sin zonas de pulso por fórmula: aquí solo se describe lo que hizo el pulso.
import { useMemo } from 'react';
import { PROTOCOLS } from '@shared/cardio.ts';
import { analyzeSession, type Point, type SessionPhase } from '@shared/session-hr.ts';
import { HrChart } from '../components/HrChart';
import { useAsync, useStructure } from '../data';
import { Link } from '../router';
import { rpc } from '../supabase';

export interface SessionHrRow {
  id: string;
  kind: 'airbike' | 'carrera';
  protocol: string;
  started_at: string;
  ended_at: string;
  paused_sec: number;
  phases?: SessionPhase[];
  hr: { avg: number; max: number; min: number; n_raw: number; series?: Point[] } | null;
}

const tone = (kind: string): 'hard' | 'easy' | 'calm' => (kind === 'fuerte' || kind === 'maximo' || kind === 'trotar' ? 'hard' : kind === 'suave' || kind === 'andar' ? 'easy' : 'calm');
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const lpm = (x: number | null) => (x === null ? '—' : `${Math.round(x)}`);
const signed = (x: number) => `${x > 0 ? '+' : ''}${x.toLocaleString('es-ES')}`;

export function SessionHr({ id }: { id: string }) {
  const s = useStructure();
  const q = useAsync(() => rpc<SessionHrRow | null>('session_hr_get', { p_id: id }), [id]);
  const row = q.data;
  const analysis = useMemo(() => {
    if (!row?.hr?.series) return null;
    return analyzeSession({ started_at: row.started_at, ended_at: row.ended_at, paused_sec: row.paused_sec, phases: row.phases ?? [], series: row.hr.series });
  }, [row]);

  const when = row ? new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: s.timezone }).format(new Date(row.started_at)) : '';
  const name = row ? PROTOCOLS[row.protocol]?.name ?? row.protocol : '';

  if (q.loading && !row) return <main><header className="page-head"><h1>Sesión</h1></header><p className="muted">Cargando…</p></main>;
  if (q.error || !row) return <main><header className="page-head"><h1>Sesión</h1></header><p className="error">{q.error ?? 'No se encuentra la sesión.'}</p><Link to="/entreno" className="btn wide">Volver a Entreno</Link></main>;

  const t0 = Date.parse(row.started_at) / 1000;
  const points = (row.hr?.series ?? []).map(([t, bpm]) => ({ t: t - t0, bpm }));
  const keyPhases = analysis?.phases.filter((p) => ['calentar', 'fuerte', 'maximo', 'trotar', 'enfriar', 'pausa'].includes(p.kind) || p.seconds >= 600) ?? [];

  return (
    <main>
      <header className="page-head">
        <h1>{name}</h1>
        <p className="muted cap">{when}</p>
      </header>

      {!row.hr || !analysis ? (
        <section className="card">
          <p>Aún no hay pulso de esta sesión.</p>
          <p className="muted small">Para parar la actividad en Zepp, abre Zepp un momento para que sincronice con Salud y, en Hoy, pulsa «Enviar» en «Pulso de las sesiones».</p>
          <Link to="/" className="btn wide">Ir a Hoy</Link>
        </section>
      ) : (
        <>
          <div className="tiles">
            <div className="tile"><span className="muted small">Duración</span><span className="tile-value">{Math.round(analysis.durationSec / 60)}<small> min</small></span></div>
            <div className="tile"><span className="muted small">FC media</span><span className="tile-value">{lpm(analysis.overall.avg)}<small> lpm</small></span></div>
            <div className="tile"><span className="muted small">FC máxima</span><span className="tile-value">{lpm(analysis.overall.max)}<small> lpm</small></span></div>
            <div className="tile"><span className="muted small">Lecturas</span><span className="tile-value">{row.hr.n_raw}</span></div>
          </div>
          {analysis.note ? <p className="banner small">{analysis.note}</p> : null}

          <section className="card">
            <h2>Pulso durante la sesión</h2>
            <HrChart points={points} durationSec={analysis.durationSec} label={`Pulso de ${lpm(analysis.overall.min)} a ${lpm(analysis.overall.max)} lpm durante ${Math.round(analysis.durationSec / 60)} minutos`}
              bands={analysis.aligned ? analysis.phases.map((p) => ({ start: p.start, seconds: p.seconds, tone: tone(p.kind) })) : []} />
            {analysis.aligned ? <p className="muted small">Fondo: rojo esfuerzo, verde suave o andar, azul calentar o enfriar.</p> : null}
          </section>

          {analysis.aligned ? (
            <>
              <section className="card">
                <h2>Qué hizo el pulso</h2>
                <ul className="list">
                  {analysis.hard.count > 0 && analysis.hard.firstPeak !== null && analysis.hard.lastPeak !== null ? (
                    <li>Pico del primer tramo duro: <strong>{lpm(analysis.hard.firstPeak)} lpm</strong>; del último, <strong>{lpm(analysis.hard.lastPeak)} lpm</strong> ({signed(analysis.hard.lastPeak - analysis.hard.firstPeak)}).</li>
                  ) : null}
                  {analysis.hard.avgRecovery ? (
                    <li>Recuperación media: el pulso baja <strong>{analysis.hard.avgRecovery.drop.toLocaleString('es-ES')} lpm</strong> en unos {analysis.hard.avgRecovery.window} s tras cada tramo duro.</li>
                  ) : null}
                  {analysis.drift ? (
                    <li>En «{analysis.drift.label}», el pulso de la segunda mitad es <strong>{signed(analysis.drift.delta)} lpm</strong> respecto a la primera (sin los 2 primeros minutos).</li>
                  ) : null}
                  {!analysis.hard.count && !analysis.drift ? <li className="muted">Sin tramos duros ni tramo estable largo que comparar.</li> : null}
                </ul>
                <p className="muted small">Orientativo: son medias de 5 s, así que los picos salen algo más suaves. No hay zonas de pulso por fórmula: el criterio sigue siendo el esfuerzo percibido (en carrera, ≤4) y poder hablar.</p>
              </section>

              <section className="card">
                <h2>Por tramo</h2>
                <table className="pack-table">
                  <thead><tr><th scope="col">Tramo</th><th scope="col">Dur.</th><th scope="col">Media</th><th scope="col">Máx.</th><th scope="col">Recup.</th></tr></thead>
                  <tbody>
                    {keyPhases.map((p) => (
                      <tr key={p.index}>
                        <th scope="row">{p.label}{p.bout ? ` ${p.bout.n}/${p.bout.of}` : ''}</th>
                        <td>{mmss(p.seconds)}</td>
                        <td>{lpm(p.avg)}</td>
                        <td>{lpm(p.max)}</td>
                        <td>{p.recovery ? `−${p.recovery.drop.toLocaleString('es-ES')} (${p.recovery.window} s)` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="muted small">Recup. = lpm que baja el pulso respecto al final del tramo duro, en la ventana indicada.</p>
              </section>
            </>
          ) : null}
        </>
      )}
      <Link to="/entreno" className="btn ghost wide">Volver a Entreno</Link>
    </main>
  );
}
