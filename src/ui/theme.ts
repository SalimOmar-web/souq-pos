// Light / dark appearance, chosen per device. 'system' follows the tablet's own dark-mode setting.
export type ThemeChoice = 'system' | 'light' | 'dark';
const KEY = 'souqpos.theme';
const mq = () => window.matchMedia?.('(prefers-color-scheme: dark)');

export const getTheme = (): ThemeChoice => {
  try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; }
};
export const isDark = () => { const t = getTheme(); return t === 'dark' || (t === 'system' && !!mq()?.matches); };

export function applyTheme() {
  const t = getTheme(); const root = document.documentElement;
  if (t === 'system') delete root.dataset.theme; else root.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isDark() ? '#121A28' : '#FFFFFF');
}
export function setTheme(t: ThemeChoice) {
  try { localStorage.setItem(KEY, t); } catch { /* memory only */ }
  applyTheme();
}
export function watchSystemTheme(onChange: () => void) {
  const m = mq(); if (!m) return () => {};
  const f = () => { applyTheme(); onChange(); };
  m.addEventListener('change', f); return () => m.removeEventListener('change', f);
}
