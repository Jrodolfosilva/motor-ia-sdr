// Endereços do painel. Cada tela tem a sua URL (/agentes/<agente>/configuracao/faq), então dá para
// favoritar, mandar o link, abrir em outra aba e usar o voltar do navegador.
import { forwardRef, useMemo, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { confirmLeave, unsaved } from './ui';

export type AgentTab = 'sim' | 'agent' | 'integrations' | 'report' | 'costs';
export type Tab = 'agents' | 'users' | AgentTab;
export interface Route { tab: Tab; /** Agente aberto ('' na lista e em Usuários). */ key: string; /** Parte da tela: seção, aba. */ sub: string }

const SLUG: Record<AgentTab, string> = { sim: 'simulador', agent: 'configuracao', integrations: 'integracoes', report: 'relatorio', costs: 'custos' };
const tabOf = (slug: string | undefined) => (Object.keys(SLUG) as AgentTab[]).find((t) => SLUG[t] === slug);
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

export function parsePath(pathname: string): Route {
  const [root, key, slug, sub] = pathname.split('/').filter(Boolean).map(decode);
  if (root === 'usuarios') return { tab: 'users', key: '', sub: '' };
  if (root === 'agentes' && key) return { tab: tabOf(slug) ?? 'agent', key, sub: tabOf(slug) ? sub ?? '' : '' };
  return { tab: 'agents', key: '', sub: '' };
}

export function pathTo(tab: Tab, key = '', sub = ''): string {
  if (tab === 'users') return '/usuarios';
  if (tab === 'agents' || !key) return '/agentes';
  return `/agentes/${encodeURIComponent(key)}/${SLUG[tab]}${sub ? `/${encodeURIComponent(sub)}` : ''}`;
}

/** Disparado a cada troca de endereço (clique ou voltar/avançar). */
export const ROUTE_EVENT = 'hub-route';
let shown = '';
const announce = () => { shown = location.pathname; window.dispatchEvent(new Event(ROUTE_EVENT)); };

export function navigate(to: string, replace = false) {
  if (to !== location.pathname) history[replace ? 'replaceState' : 'pushState'](null, '', to);
  announce();
}

/** Trocar de seção mantém o que está sendo editado; trocar de tela ou de agente, não. */
const leaves = (from: string, to: string) => {
  const a = parsePath(from);
  const b = parsePath(to);
  return a.tab !== b.tab || a.key !== b.key;
};

/** Vai para o endereço; se houver alteração não salva na tela, pergunta antes. */
export async function goTo(to: string) {
  if (leaves(location.pathname, to) && !(await confirmLeave())) return;
  navigate(to);
}

/** Endereços antigos (#agente, #relatorio/gastos) usavam o último agente aberto. */
const LAST = 'hub-ia:agent';
export const rememberAgent = (key: string) => { try { localStorage.setItem(LAST, key); } catch { /* sem storage */ } };
const lastAgent = () => { try { return localStorage.getItem(LAST) ?? ''; } catch { return ''; } };
export function fromOldHash(hash: string, key: string): string {
  const [slug, sub] = hash.replace(/^#/, '').split('/');
  if (slug === 'usuarios') return pathTo('users');
  const tab = slug === 'agente' ? 'agent' : tabOf(slug);
  return tab ? pathTo(tab, key, sub) : pathTo('agents');
}

/** Chamar antes de montar o app. */
export function setupRoutes() {
  if (location.pathname === '/') history.replaceState(null, '', fromOldHash(location.hash, lastAgent()));
  shown = location.pathname;
  window.addEventListener('popstate', () => {
    const to = location.pathname;
    if (!unsaved.current || !leaves(shown, to)) return announce();
    // voltar do navegador com alteração não salva: fica na tela até a pessoa decidir
    history.pushState(null, '', shown);
    void goTo(to);
  });
}

const subscribe = (cb: () => void) => {
  window.addEventListener(ROUTE_EVENT, cb);
  return () => window.removeEventListener(ROUTE_EVENT, cb);
};
export function useRoute(): Route {
  const path = useSyncExternalStore(subscribe, () => location.pathname);
  return useMemo(() => parsePath(path), [path]);
}

/** Link interno: clique normal troca a tela sem recarregar; Ctrl/⌘ + clique abre em outra aba. */
export const Link = forwardRef<HTMLAnchorElement, { to: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>>(function Link({ to, onClick, ...rest }, ref) {
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void goTo(to);
  };
  return <a {...rest} ref={ref} href={to} onClick={click} />;
});
