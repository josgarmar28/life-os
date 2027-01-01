// Rutina de piel de Hoy: qué toca por la mañana y por la noche (con el activo de esta noche según la pauta),
// un toque para marcarlas, la reacción de la piel con el criterio de parada, y la pauta editable.
// Cada toque es un registro del cuestionario piel/rutina; sin cobertura se guarda en el móvil y se envía solo.
import { useEffect, useState } from 'react';
import { addDays, localDate } from '@shared/stats.ts';
import { explainError, rpc } from '../supabase';
import { loadEntries, useAsync, useStructure } from '../data';
import { readOutbox, sendFull } from '../outbox';
import { showToast } from '../toast';
import { shortDate } from '../plans';
import { Icon } from './Icon';
import {
  ACTIVE_LABEL, DAY_LETTER, dayList, MORNING_STEPS, nightSteps, overlappingNights, reactionAlert, REACTIONS, SKIN_AREA, SKIN_FORM, skinDay, todayState,
  type Active, type PhaseDays, type SkinRoutine,
} from '../skin';

/** El cuestionario activo de la rutina de piel, o null si no existe (o está archivado). */
export function useSkinForm() {
  const s = useStructure();
  const area = s.areas.find((a) => a.slug === SKIN_AREA && a.status === 'active');
  const form = s.forms.find((f) => f.area_id === area?.id && f.slug === SKIN_FORM && f.status === 'active') ?? null;
  return { s, form };
}

type Mark = 'manana' | 'noche' | 'reaccion';

export function SkinCard() {
  const { s, form } = useSkinForm();
  const today = localDate(new Date(), s.timezone);
  const entries = useAsync(
    () => (form ? loadEntries({ formIds: [form.id], from: addDays(today, -6), to: today }) : Promise.resolve([])),
    [form?.id, today],
    form ? `piel:${form.id}:${today}` : undefined,
  );
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Toques guardados en el móvil que aún no han llegado: cuentan como hechos hasta que se envían.
  const [waiting, setWaiting] = useState<Mark[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [draft, setDraft] = useState<SkinRoutine | null>(null);

  useEffect(() => {
    const on = () => {
      if (form && !readOutbox().some((p) => p.fn === 'add_entry' && p.args.p_form_id === form.id)) {
        setWaiting([]);
        void entries.reload();
      }
    };
    window.addEventListener('lifeos-outbox', on);
    return () => window.removeEventListener('lifeos-outbox', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form?.id]);

  if (!form) return null;
  const routine = draft ?? s.skinRoutine;
  const day = skinDay(s.skinRoutine, today);
  const state = todayState(entries.data ?? [], today);
  const morningDone = state.morningDone || waiting.includes('manana');
  const nightDone = state.nightDone || waiting.includes('noche');
  const alert = reactionAlert(entries.data ?? [], today);
  const started = day.phase === 'phase1' || day.phase === 'phase2';
  // Lo que se hizo de verdad esta noche manda sobre la pauta (p. ej. si cambió de activo).
  const tonight: Active = state.nightActive ?? day.tonight;

  async function save(mark: Mark, values: Record<string, unknown>, label: string) {
    if (!form || busy) return;
    setMsg(null);
    setBusy(true);
    try {
      const result = await sendFull<string>('add_entry', {
        p_form_id: form.id,
        p_values: values,
        p_request_id: crypto.randomUUID(),
        p_occurred_at: new Date().toISOString(),
        p_local_date: today,
        p_note: '',
        p_quality: 'manual',
        p_supersedes_id: null,
      }, label);
      if (result.status === 'queued') {
        setWaiting((w) => [...w, mark]);
        showToast({ text: `${label}: guardado en el móvil; se enviará solo al volver la cobertura.`, ms: 8000 });
      } else {
        await entries.reload();
        const id = result.data;
        showToast({
          text: `${label} ✓`,
          action: typeof id === 'string' ? {
            label: 'Deshacer',
            run: async () => {
              try {
                await rpc('void_entry', { p_entry_id: id, p_request_id: crypto.randomUUID(), p_note: 'Deshecho al guardar' });
                showToast({ text: `${label}: deshecho.` });
                window.dispatchEvent(new Event('lifeos-entries'));
              } catch (e) { showToast({ text: explainError(e) }); }
            },
          } : undefined,
        });
      }
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveRoutine(next: SkinRoutine) {
    setMsg(null);
    for (const [name, p] of [['arranque gradual', next.phase1], ['pauta completa', next.phase2]] as const) {
      const both = overlappingNights(p);
      if (both.length) { setMsg(`Retinol y salicílico no van la misma noche (${name}: ${dayList(both)}).`); return; }
    }
    if (!Number.isInteger(next.phase1_days) || next.phase1_days < 0 || next.phase1_days > 90) { setMsg('El arranque gradual va de 0 a 90 días (0 = sin arranque).'); return; }
    setBusy(true);
    try {
      await rpc('save_skin_routine', { p_routine: next });
      await s.reload();
      setDraft(null);
      setMsg('Pauta guardada.');
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  const toggleDay = (phase: 'phase1' | 'phase2', key: keyof PhaseDays, d: number) => {
    const cur = routine[phase][key];
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort((a, b) => a - b);
    setDraft({ ...routine, [phase]: { ...routine[phase], [key]: next } });
  };
  const dayChips = (phase: 'phase1' | 'phase2', key: keyof PhaseDays) => (
    <div className="chips tight" role="group" aria-label={`${key === 'retinol' ? 'Retinol' : 'Salicílico'}, ${phase === 'phase1' ? 'arranque gradual' : 'pauta completa'}`}>
      {[1, 2, 3, 4, 5, 6, 7].map((d) => (
        <button key={d} type="button" className={routine[phase][key].includes(d) ? 'chip on' : 'chip'} aria-pressed={routine[phase][key].includes(d)}
          aria-label={dayList([d])} onClick={() => toggleDay(phase, key, d)}>{DAY_LETTER[d]}</button>
      ))}
    </div>
  );

  const phaseLabel = day.phase === 'phase1' ? `Día ${day.dayNumber} · arranque gradual` : day.phase === 'phase2' ? `Día ${day.dayNumber}` : '';
  const steps = (items: string[]) => <ol className="skin-steps">{items.map((t) => <li key={t}>{t}</li>)}</ol>;

  return (
    <section className="card skin" aria-labelledby="skin-h">
      <div className="hydro-top">
        <h2 id="skin-h" className="h-icon"><Icon name="droplets" />Piel</h2>
        {phaseLabel ? <span className="muted small">{phaseLabel}</span> : null}
      </div>

      {day.phase === 'unset' ? (
        <>
          <p className="small">Aún no has empezado. Antes, las fotos de base (cara de frente y de ambos lados, misma luz, sin flash ni filtros): mándamelas por el chat y las guardo en tu carpeta privada. Cuando las tengas, empieza.</p>
          <div className="hydro-btns">
            <button type="button" className="btn primary small" disabled={busy} onClick={() => void saveRoutine({ ...s.skinRoutine, start: today })}>Empiezo hoy</button>
          </div>
        </>
      ) : day.phase === 'before' ? (
        <p className="small">La rutina empieza el {shortDate(s.skinRoutine.start!, { weekday: 'long', day: 'numeric', month: 'long' })} (en {day.daysToStart} {day.daysToStart === 1 ? 'día' : 'días'}).</p>
      ) : (
        <>
          <div className="skin-part">
            <div className="skin-head"><strong>Mañana</strong>{morningDone ? <span className="ok-line skin-ok">Hecha ✓</span> : null}</div>
            {morningDone ? null : steps(MORNING_STEPS)}
            {morningDone ? null : <button type="button" className="btn primary small" disabled={busy} onClick={() => void save('manana', { manana: true }, 'Piel de mañana')}>Mañana hecha</button>}
          </div>
          <div className="skin-part">
            <div className="skin-head"><strong>Noche</strong>{nightDone ? <span className="ok-line skin-ok">Hecha ✓</span> : <span className="muted small">{ACTIVE_LABEL[tonight]}</span>}</div>
            {nightDone ? null : steps(nightSteps(tonight))}
            {nightDone ? null : <button type="button" className="btn primary small" disabled={busy} onClick={() => void save('noche', { noche: true, activo: tonight }, 'Piel de noche')}>Noche hecha</button>}
          </div>
        </>
      )}

      {alert ? (
        <p className="skin-alert small" role="alert">
          Llevas {alert.days} días seguidos con reacción. Si el escozor, la rojez o la descamación duran más de 1-2 días, pausa el último activo
          {alert.lastActive ? ` (el último que usaste: ${ACTIVE_LABEL[alert.lastActive].toLowerCase()})` : ''} y cuéntamelo en el chat; con el dermatólogo, igual.
        </p>
      ) : null}

      {started ? (
        <details className="later skin-react">
          <summary className="muted small">¿Alguna reacción hoy?{state.reactions.length ? ` Anotado: ${state.reactions.map((r) => REACTIONS.find((x) => x.value === r)?.label ?? r).join(', ').toLowerCase()}` : ''}</summary>
          <div className="chips" role="group" aria-label="Reacción de la piel">
            {REACTIONS.map((r) => (
              <button key={r.value} type="button" className={picked.includes(r.value) ? 'chip on' : 'chip'} aria-pressed={picked.includes(r.value)}
                onClick={() => setPicked(picked.includes(r.value) ? picked.filter((x) => x !== r.value) : [...picked, r.value])}>{r.label}</button>
            ))}
          </div>
          <div className="hydro-btns skin-save">
            <button type="button" className="btn small" disabled={busy || !picked.length}
              onClick={() => void save('reaccion', { reaccion: picked }, 'Reacción de la piel').then(() => setPicked([]))}>Anotar reacción</button>
          </div>
        </details>
      ) : null}

      {msg ? <p className="small" role="status">{msg}</p> : null}
      {entries.error ? <p className="error small">No se pudo cargar la rutina de piel: {entries.error}</p> : null}

      <details className="later skin-plan">
        <summary className="muted small">Pauta de activos y ajustes</summary>
        <p className="muted small">Es una propuesta, no una prescripción: la receta y cualquier cambio de fondo los decide el dermatólogo. Retinol y ácido salicílico nunca la misma noche. Si el escozor, la rojez o la descamación duran más de 1-2 días, pausa el último activo que añadiste. El protector va cada mañana, también en invierno.</p>
        <p className="muted small">Pauta completa: retinol {dayList(routine.phase2.retinol)} y ácido salicílico {dayList(routine.phase2.salicilico)}.
          {routine.phase1_days > 0 ? ` Los primeros ${routine.phase1_days} días, arranque gradual: retinol ${dayList(routine.phase1.retinol)} y salicílico ${dayList(routine.phase1.salicilico)}.` : ''}</p>
        <div className="row gap wrap skin-fields">
          <label className="grow small">Primer día de la rutina<input type="date" value={routine.start ?? ''} onChange={(e) => setDraft({ ...routine, start: e.target.value || null })} /></label>
        </div>
        <h3 className="hydro-h3">Pauta completa</h3>
        <p className="muted small">Retinol</p>{dayChips('phase2', 'retinol')}
        <p className="muted small">Ácido salicílico</p>{dayChips('phase2', 'salicilico')}
        <details className="later skin-gradual">
          <summary className="muted small">Arranque gradual (opcional, apagado)</summary>
          <p className="muted small">Si la piel protesta, sube los días para empezar con menos noches de activo y luego pasar a la pauta completa.</p>
          <label className="small">Días de arranque gradual (0 = sin arranque)<input inputMode="numeric" value={String(routine.phase1_days)}
            onChange={(e) => setDraft({ ...routine, phase1_days: Number(e.target.value.replace(/\D/g, '') || 0) })} /></label>
          <p className="muted small">Retinol</p>{dayChips('phase1', 'retinol')}
          <p className="muted small">Ácido salicílico</p>{dayChips('phase1', 'salicilico')}
        </details>
        <div className="hydro-btns skin-save">
          <button type="button" className="btn small" disabled={busy || !draft} onClick={() => void saveRoutine(routine)}>Guardar pauta</button>
          {draft ? <button type="button" className="btn small ghost" disabled={busy} onClick={() => setDraft(null)}>Descartar cambios</button> : null}
        </div>
      </details>
    </section>
  );
}
