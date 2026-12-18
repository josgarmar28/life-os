// Se ejecuta antes de pintar (CSP: solo scripts propios) para que no haya parpadeo de tema.
// La misma lógica vive en src/theme.ts; si cambias una, cambia la otra.
(function () {
  try {
    var pref = localStorage.getItem('lifeos.theme') || 'auto';
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = pref === 'auto' ? (dark ? 'glass' : 'calm') : pref;
    var root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.scheme = theme === 'calm' ? 'light' : 'dark';
  } catch (e) {
    document.documentElement.dataset.scheme = 'light';
    document.documentElement.dataset.theme = 'calm';
  }
})();
