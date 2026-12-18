import { ICON_PATHS, type IconName } from './iconPaths';

export type { IconName };

/** Icono de trazo (Lucide). Hereda el color del texto y escala con el tamaño de letra salvo que se pase `size`. */
export function Icon({ name, size, className, strokeWidth = 1.8 }: { name: IconName; size?: number; className?: string; strokeWidth?: number }) {
  return (
    <svg
      className={className ? `ico ${className}` : 'ico'}
      width={size ?? '1.25em'} height={size ?? '1.25em'} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
      // Contenido estático de iconPaths.ts (nuestro), nunca datos del usuario.
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] }}
    />
  );
}

/** Emoji que guardan los datos (iconos de áreas, de la agenda…) → su icono de trazo. */
const EMOJI: Record<string, IconName> = {
  '🌙': 'moon', '🏋': 'dumbbell', '📏': 'ruler', '🥗': 'salad', '🍽': 'utensils', '🗓': 'calendar-days', '📅': 'calendar-days', '🚀': 'rocket',
  '💶': 'piggy-bank', '💵': 'piggy-bank', '💰': 'piggy-bank', '💈': 'scissors', '⏰': 'alarm-clock', '🛏': 'bed', '🛒': 'shopping-cart', '✈': 'plane',
  '🚴': 'bike', '🏃': 'footprints', '🚶': 'footprints', '⏱': 'timer', '👕': 'shirt', '💡': 'lightbulb', '⚙': 'settings', '🧩': 'puzzle', '🎯': 'target',
  '🔗': 'link', '⚖': 'scale', '🙂': 'smile', '📦': 'package', '🧺': 'washing-machine', '❤': 'heart-pulse', '💓': 'heart-pulse', '🧠': 'brain', '💊': 'pill',
  '💼': 'briefcase', '📚': 'book-open', '☕': 'coffee', '🏠': 'house', '✨': 'sparkles', '⌚': 'watch', '🔔': 'bell', '🧴': 'droplets', '🍎': 'apple',
  '🌾': 'wheat', '🔥': 'flame', '☀': 'sun', '❄': 'snowflake', '🚚': 'truck', '🧊': 'refrigerator', '🏪': 'store', '🧳': 'luggage', '🗺': 'map',
  '📝': 'file-text', '🧪': 'flask-conical', '🍃': 'leaf', '⚡': 'zap',
};

/** Áreas de serie: se identifican por su slug aunque el usuario cambie el emoji. */
const AREA: Record<string, IconName> = {
  sueno: 'moon', entrenamiento: 'dumbbell', cuerpo: 'ruler', nutricion: 'salad', planificacion: 'calendar-days', proyectos: 'rocket',
  finanzas: 'piggy-bank', pelo: 'scissors', piel: 'droplets', trabajo: 'briefcase', salud: 'heart-pulse',
};

export function iconFor(value: string | null | undefined, slug?: string): IconName | null {
  if (slug && AREA[slug]) return AREA[slug];
  const v = (value ?? '').replace(/\uFE0F/g, '').trim();
  return EMOJI[v] ?? (v in ICON_PATHS ? (v as IconName) : null);
}

/** Dibuja el icono de un emoji conocido; si es uno que el usuario eligió y no tenemos, deja el emoji tal cual. */
export function Glyph({ value, slug, size, className }: { value: string | null | undefined; slug?: string; size?: number; className?: string }) {
  const name = iconFor(value, slug);
  if (name) return <Icon name={name} size={size} className={className} />;
  return value ? <span className="glyph-emoji" aria-hidden="true">{value}</span> : null;
}

/** Icono de un bloque de la agenda: el emoji del plan si lo trae; si no, se deduce de su contenido o de su título. */
export function slotIconName(it: { icon?: string; title: string; training?: unknown; meal?: unknown; cook?: unknown; delivery?: unknown; link?: { kind: string } | null }): IconName {
  const own = iconFor(it.icon);
  if (own) return own;
  if (it.training) return 'dumbbell';
  if (it.meal) return 'utensils';
  if (it.cook) return 'chef-hat';
  if (it.delivery) return 'package';
  if (it.link?.kind === 'shopping') return 'shopping-cart';
  const t = it.title.toLowerCase();
  if (/autob|bus\b|tren|camino/.test(t)) return 'bus';
  if (/trabajo|oficina|teletrabajo|reuni/.test(t)) return 'briefcase';
  if (/paseo|caminar|llamada/.test(t)) return 'footprints';
  if (/cama|dormir|sueño/.test(t)) return 'bed';
  if (/despert|alarma/.test(t)) return 'alarm-clock';
  if (/colada|lavad|ropa/.test(t)) return 'washing-machine';
  if (/franc|idioma|estudi|leer/.test(t)) return 'languages';
  if (/cocin|lote|cena|comida|desayun|merienda/.test(t)) return 'utensils';
  if (/gimnas|entren|pesas|movilidad|stretch/.test(t)) return 'dumbbell';
  if (/compra|pedido|super|tienda/.test(t)) return 'shopping-cart';
  if (/revis|administr|plan/.test(t)) return 'clipboard-check';
  if (/pelo|piel|ducha|skin/.test(t)) return 'droplets';
  return 'clock';
}
