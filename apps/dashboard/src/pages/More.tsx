import { useStructure } from '../data';
import { Link } from '../router';

const GROUPS: { title: string; items: { to: string; icon: string; label: string; hint: string }[] }[] = [
  {
    title: 'Mis cosas',
    items: [
      { to: '/armario', icon: '👕', label: 'Armario', hint: 'Prendas con foto, dos armarios, lavado y búsqueda' },
    ],
  },
  {
    title: 'Con Claude',
    items: [
      { to: '/propuestas', icon: '💡', label: 'Propuestas de Claude', hint: 'Cambios que esperan tu aprobación' },
    ],
  },
  {
    title: 'La app',
    items: [
      { to: '/ajustes', icon: '⚙️', label: 'Ajustes', hint: 'Apariencia, planes, avisos, conector y datos' },
      { to: '/gestion', icon: '🧩', label: 'Áreas y cuestionarios', hint: 'Crear, modificar o archivar áreas' },
    ],
  },
];

export function More() {
  const s = useStructure();
  return (
    <main>
      <header className="page-head"><h1>Más</h1><p className="muted">Lo que no es de cada día.</p></header>
      {GROUPS.map((g) => (
        <section key={g.title} aria-label={g.title}>
          <span className="eyebrow group-title">{g.title}</span>
          <ul className="area-list">
            {g.items.map((i) => (
              <li key={i.to}>
                <Link to={i.to} className="area-tile">
                  <span className="icon" aria-hidden="true">{i.icon}</span>
                  <span className="grow">{i.label}<span className="muted small block">{i.hint}</span></span>
                  {i.to === '/propuestas' && s.pendingProposals ? <span className="badge">{s.pendingProposals}</span> : null}
                  <span className="chev" aria-hidden="true">›</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
