// Temas: «Calm» (claro, cálido), «Glass» (oscuro con curvas de nivel) y «Noche» (negro puro, el más sobrio).
// «Automático» sigue el modo del iPhone. La elección se guarda solo en este dispositivo.
import { useEffect, useState } from 'react';

export type ThemePref = 'auto' | 'calm' | 'glass' | 'night';
export type Theme = Exclude<ThemePref, 'auto'>;

export const THEME_OPTIONS: { value: ThemePref; label: string; hint: string }[] = [
  { value: 'auto', label: 'Automático', hint: 'Como el iPhone' },
  { value: 'calm', label: 'Calm', hint: 'Claro y cálido' },
  { value: 'glass', label: 'Glass', hint: 'Oscuro con curvas de nivel' },
  { value: 'night', label: 'Noche', hint: 'Negro puro' },
];

const KEY = 'lifeos.theme';
const META: Record<Theme, string> = { calm: '#f5f4f2', glass: '#17100c', night: '#000000' };

export function readTheme(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'calm' || v === 'glass' || v === 'night' ? v : 'auto';
  } catch { return 'auto'; }
}

export function resolveTheme(pref: ThemePref, prefersDark: boolean): Theme {
  return pref === 'auto' ? (prefersDark ? 'glass' : 'calm') : pref;
}

export function applyTheme(pref: ThemePref) {
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = resolveTheme(pref, dark);
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.scheme = theme === 'calm' ? 'light' : 'dark';
  // Un solo theme-color dinámico (sustituye a las dos metas por modo de index.html).
  document.querySelectorAll('meta[name="theme-color"]').forEach((m, i) => { if (i) m.remove(); });
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) { meta.removeAttribute('media'); meta.setAttribute('content', META[theme]); }
}

export function setTheme(pref: ThemePref) {
  try { if (pref === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, pref); } catch { /* sin almacenamiento */ }
  applyTheme(pref);
  window.dispatchEvent(new Event('lifeos-theme'));
}

/** Aplica el tema al arrancar y sigue el cambio de modo del sistema cuando es «Automático». */
export function initTheme() {
  applyTheme(readTheme());
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (readTheme() === 'auto') applyTheme('auto'); });
}

export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(readTheme);
  useEffect(() => {
    const on = () => setPref(readTheme());
    window.addEventListener('lifeos-theme', on);
    return () => window.removeEventListener('lifeos-theme', on);
  }, []);
  return [pref, setTheme];
}
