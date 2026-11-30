// Tema claro/escuro do painel, com a paleta do Sendgreen (styles.css: :root e .dark). Lembrado por navegador.
import { useState } from 'react';

export type Theme = 'light' | 'dark';
const KEY = 'hub-ia:theme';

const read = (): Theme => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(read);
  const toggle = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', next === 'dark');
    try { localStorage.setItem(KEY, next); } catch { /* sem storage: vale só nesta aba */ }
    setTheme(next);
  };
  return [theme, toggle];
}
