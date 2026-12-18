import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/** Estado vacío: icono, qué falta y qué hacer. Mejor que una línea suelta de texto gris. */
export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-ico"><Icon name={icon} size={28} strokeWidth={1.6} /></span>
      <h2>{title}</h2>
      {children}
    </div>
  );
}
