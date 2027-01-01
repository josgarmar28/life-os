import { Link, useLocation } from '../router';

/** Secciones con varias pantallas: cada una vive bajo una pestaña de la barra inferior y se recorre con este selector. */
export const SECTIONS = {
  plan: { label: 'Plan', items: [['/horario', 'Agenda', ['/horario']], ['/calendario', 'Calendario', ['/calendario']], ['/compra', 'Compra', ['/compra']], ['/viaje', 'Viaje', ['/viaje']]] },
  entreno: { label: 'Entreno', items: [['/entreno', 'Sesión', ['/entreno', '/cardio']], ['/entreno/progreso', 'Progreso', ['/entreno/progreso']]] },
  cuerpo: { label: 'Cuerpo', items: [['/cuerpo', 'Resumen', ['/cuerpo']], ['/semana', 'Semana', ['/semana']], ['/revision', 'Revisión', ['/revision']], ['/a', 'Áreas', ['/a']]] },
} as const satisfies Record<string, { label: string; items: readonly (readonly [string, string, readonly string[]])[] }>;

const under = (path: string, to: string) => path === to || path.startsWith(`${to}/`);

/** Pestaña de la barra inferior a la que pertenece una ruta. */
export function tabOf(path: string): '/' | '/horario' | '/entreno' | '/cuerpo' | '/mas' {
  if (path === '/' || path === '') return '/';
  if (['/horario', '/calendario', '/compra', '/viaje'].some((t) => under(path, t))) return '/horario';
  if (['/entreno', '/cardio'].some((t) => under(path, t))) return '/entreno';
  if (['/cuerpo', '/semana', '/revision', '/a'].some((t) => under(path, t))) return '/cuerpo';
  return '/mas';
}

export function SectionNav({ section }: { section: keyof typeof SECTIONS }) {
  const { path } = useLocation();
  const sec = SECTIONS[section];
  // Gana el prefijo más largo: /entreno/progreso es «Progreso» y no «Sesión».
  const depth = (prefixes: readonly string[]) => Math.max(-1, ...prefixes.filter((p) => under(path, p)).map((p) => p.length));
  const best = Math.max(...sec.items.map(([, , prefixes]) => depth(prefixes)));
  return (
    <nav className="section-nav" aria-label={sec.label}>
      {sec.items.map(([to, label, prefixes]) => {
        const on = depth(prefixes) >= 0 && depth(prefixes) === best;
        return <Link key={to} to={to} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>{label}</Link>;
      })}
    </nav>
  );
}
