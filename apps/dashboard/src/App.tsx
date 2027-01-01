import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { configured, rpc, supabase } from './supabase';
import { clearLocalData, StructureProvider, useStructure } from './data';
import { Toaster } from './toast';
import { Link, match, useLocation } from './router';
import { flushOutbox, isNetworkError, readOutbox } from './outbox';
import { Login } from './pages/Login';
import { AreaCards, Overview } from './pages/Overview';
import { AreaPage } from './pages/AreaPage';
import { isNutritionPath, Nutrition } from './pages/Nutrition';
import { EntryForm } from './pages/EntryForm';
import { ManageArea, ManageList } from './pages/Manage';
import { Proposals } from './pages/Proposals';
import { Settings } from './pages/Settings';
import { Consent } from './pages/Consent';
import { Week } from './pages/Week';
import { Review } from './pages/Review';
import { Schedule } from './pages/Schedule';
import { CalendarPage, EventForm } from './pages/Calendar';
import { Training } from './pages/Training';
import { Progress } from './pages/Progress';
import { SessionHr } from './pages/SessionHr';
import { Cardio } from './pages/Cardio';
import { Shopping } from './pages/Shopping';
import { More } from './pages/More';
import { TripDetail, TripForm, TripList } from './pages/Trip';
import { ClosetPage } from './wardrobe/ClosetPage';
import { GarmentPage } from './wardrobe/GarmentPage';
import { LaundryPage } from './wardrobe/LaundryPage';
import { ClosetsManage } from './wardrobe/ClosetsManage';
import { PlansProvider, usePlans } from './plans';
import { PageSkeleton } from './components/Skeleton';
import { SectionNav, tabOf } from './components/SectionNav';
import { Body } from './pages/Body';

const OWNER_KEY = 'lifeos.owner';
const readKey = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [owner, setOwner] = useState<boolean | null>(null);
  const loc = useLocation();

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((e, s) => {
      if (e === 'SIGNED_OUT') clearLocalData();
      setSession(s);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) return setOwner(null);
    // Sin red (gimnasio sin cobertura) se usa la última comprobación de este dispositivo para poder registrar.
    const uid = session.user.id;
    // Si este teléfono ya comprobó que es la cuenta dueña, abre sin esperar; la comprobación sigue detrás
    // (los datos los protege la base de datos igualmente).
    if (readKey(OWNER_KEY) === uid) setOwner(true);
    void rpc<{ is_owner: boolean }>('whoami', {})
      .then((w) => {
        setOwner(w.is_owner);
        try { if (w.is_owner) localStorage.setItem(OWNER_KEY, uid); else localStorage.removeItem(OWNER_KEY); } catch { /* sin almacenamiento */ }
      })
      .catch((e) => setOwner(isNetworkError(e) && readKey(OWNER_KEY) === uid));
    void flushOutbox();
    const on = () => void flushOutbox();
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [session]);

  if (!configured) {
    return <main className="login"><h1>LIFE OS</h1><p>Falta la configuración de Supabase (VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY). La pone el workflow de despliegue.</p></main>;
  }
  if (session === undefined) return <main className="login"><p className="muted">Cargando…</p></main>;
  if (!session) return <Login />;
  if (match('/oauth/consent', loc.path)) return <Consent search={loc.search} />;
  if (owner === null) return <main className="login"><p className="muted">Comprobando acceso…</p></main>;
  if (!owner) {
    return (
      <main className="login">
        <h1>Sin acceso</h1>
        <p>Esta cuenta no es la dueña de este LIFE OS.</p>
        <button className="btn" onClick={() => void supabase.auth.signOut()}>Cerrar sesión</button>
      </main>
    );
  }
  return (
    <StructureProvider>
      <PlansProvider>
        <Shell path={loc.path} loc={loc} />
      </PlansProvider>
    </StructureProvider>
  );
}

function Shell({ path, loc }: { path: string; loc: { search: string } }) {
  const s = useStructure();
  const plans = usePlans();
  // Al volver a la app tras un rato (el iPhone la deja en segundo plano toda la noche), se recalcula
  // el día y se recargan los datos: nunca enseña el "hoy" de ayer.
  const [, setResumed] = useState(0);
  const { reload: reloadStructure } = s;
  const { reload: reloadPlans } = plans;
  useEffect(() => {
    let hiddenAt = 0;
    const on = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt > 60_000) {
        setResumed((n) => n + 1);
        void reloadStructure();
        void reloadPlans();
        window.dispatchEvent(new Event('lifeos-entries'));
      }
    };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [reloadStructure, reloadPlans]);
  const [queued, setQueued] = useState(readOutbox().length);
  useEffect(() => {
    const on = () => setQueued(readOutbox().length);
    window.addEventListener('lifeos-outbox', on);
    return () => window.removeEventListener('lifeos-outbox', on);
  }, []);

  let page;
  let m: Record<string, string> | null;
  if (path === '/' || path === '') page = <Overview />;
  else if ((m = match('/a/:area/:form/nuevo', path))) page = <EntryForm key={path} areaSlug={m.area} formSlug={m.form} />;
  else if ((m = match('/a/:area/:form/editar/:id', path))) page = <EntryForm key={path} areaSlug={m.area} formSlug={m.form} entryId={m.id} />;
  else if (isNutritionPath(path)) page = <Nutrition path={path} />;
  else if (path === '/cuerpo') page = <Body />;
  else if (path === '/a') page = <AreasIndex />;
  else if ((m = match('/a/:area', path))) page = <AreaPage key={path} slug={m.area} />;
  else if (path === '/gestion') page = <ManageList />;
  else if ((m = match('/gestion/:area', path))) page = <ManageArea key={path} slug={m.area} />;
  else if (path === '/semana') page = <Week />;
  else if ((m = match('/semana/:date', path)) && /^\d{4}-\d{2}-\d{2}$/.test(m.date)) page = <Week key={path} date={m.date} />;
  else if (path === '/revision') page = <Review />;
  else if ((m = match('/revision/:date', path)) && /^\d{4}-\d{2}-\d{2}$/.test(m.date)) page = <Review key={path} date={m.date} />;
  else if (path === '/horario') page = <Schedule />;
  else if ((m = match('/horario/:date', path)) && /^\d{4}-\d{2}-\d{2}$/.test(m.date)) page = <Schedule key={path} date={m.date} />;
  else if (path === '/calendario') page = <CalendarPage key={`cal${loc.search}`} selected={new URLSearchParams(loc.search).get('d') ?? undefined} />;
  else if (path === '/calendario/nuevo') page = <EventForm key={`nuevo${loc.search}`} search={loc.search} />;
  else if ((m = match('/calendario/plan/:id/editar', path))) page = <EventForm key={path} id={m.id} />;
  else if ((m = match('/calendario/:month', path)) && /^\d{4}-(0[1-9]|1[0-2])$/.test(m.month)) page = <CalendarPage key={`${path}${loc.search}`} month={m.month} selected={new URLSearchParams(loc.search).get('d') ?? undefined} />;
  else if (path === '/entreno') page = <Training />;
  else if (path === '/entreno/progreso') page = <Progress />;
  else if ((m = match('/entreno/:date', path)) && /^\d{4}-\d{2}-\d{2}$/.test(m.date)) page = <Training key={path} date={m.date} />;
  else if ((m = match('/cardio/sesion/:id', path)) && /^[0-9a-f-]{36}$/i.test(m.id)) page = <SessionHr key={path} id={m.id} />;
  else if ((m = match('/cardio/:date/airbike', path)) && /^\d{4}-\d{2}-\d{2}$/.test(m.date)) page = <Cardio key={path} date={m.date} mode="airbike" />;
  else if ((m = match('/cardio/:date/carrera', path)) && /^\d{4}-\d{2}-\d{2}$/.test(m.date)) page = <Cardio key={path} date={m.date} mode="carrera" />;
  else if (path === '/compra') page = <Shopping tab="lista" />;
  else if (path === '/compra/despensa') page = <Shopping tab="despensa" />;
  else if (path === '/compra/pedidos') page = <Shopping tab="pedidos" />;
  else if (path === '/armario') page = <ClosetPage />;
  else if (path === '/armario/nueva') page = <GarmentPage key={path} />;
  else if (path === '/armario/lavado') page = <LaundryPage />;
  else if (path === '/armario/armarios') page = <ClosetsManage />;
  else if ((m = match('/armario/p/:id', path))) page = <GarmentPage key={path} id={m.id} />;
  else if (path === '/viaje') page = <TripList />;
  else if (path === '/viaje/nuevo') page = <TripForm key={`nuevo${loc.search}`} search={loc.search} />;
  else if ((m = match('/viaje/:id/editar', path))) page = <TripForm key={path} id={m.id} />;
  else if ((m = match('/viaje/:id', path))) page = <TripDetail key={path} id={m.id} />;
  else if (path === '/mas') page = <More />;
  else if (path === '/propuestas') page = <Proposals />;
  else if (path === '/ajustes') page = <Settings />;
  else page = <main><p>Página no encontrada.</p><Link to="/">Ir al inicio</Link></main>;

  const current = tabOf(path);
  const tab = (to: string, label: string, badge?: number) => (
    <Link to={to} className={current === to ? 'tab on' : 'tab'} aria-current={current === to ? 'page' : undefined}>
      <TabIcon name={to} />
      <span>{label}{badge ? <span className="badge">{badge}</span> : null}</span>
    </Link>
  );

  return (
    <>
      {queued ? <Link to="/ajustes" className="banner top">{queued} {queued === 1 ? 'registro pendiente' : 'registros pendientes'} de enviar</Link> : null}
      {s.error === 'offline' ? <p className="banner top">Sin conexión: puedes registrar; se enviará al volver la red.</p>
        : s.error ? <p className="error pad">No se pudo cargar la estructura: {s.error}</p> : null}
      {s.loading ? <PageSkeleton /> : page}
      <Toaster />
      <nav className="tabs">
        {tab('/', 'Hoy')}
        {tab('/horario', 'Plan')}
        {tab('/entreno', 'Entreno')}
        {tab('/cuerpo', 'Cuerpo')}
        {tab('/mas', 'Más', s.pendingProposals)}
      </nav>
    </>
  );
}

function AreasIndex() {
  return (
    <main>
      <SectionNav section="cuerpo" />
      <header className="page-head"><h1>Áreas</h1><p className="muted">Cada área con sus registros y tendencias.</p></header>
      <AreaCards />
      <Link to="/gestion" className="btn wide">Crear, modificar o archivar áreas</Link>
    </main>
  );
}

/** Iconos de la barra inferior (trazo, heredan el color de la pestaña). */
function TabIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    '/': 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
    '/horario': 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 13h3M8 16.5h6',
    '/entreno': 'M6.5 6.5v11M17.5 6.5v11M3 9v6M21 9v6M6.5 12h11',
    '/cuerpo': 'M3 12h4l2.5-6.5 4 13 2.5-6.5H21',
    '/mas': 'M5 12h.01M12 12h.01M19 12h.01',
  };
  return (
    <svg className="tab-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === '/mas' ? 3.2 : 1.9}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
