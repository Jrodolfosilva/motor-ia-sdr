import { useEffect, useState } from 'react';
import { BarChart3, Bot, Calculator, ChevronDown, LogOut, Menu, Plug, Settings, Users as UsersIcon, type LucideIcon } from 'lucide-react';
import Simulator from './Simulator';
import Login from './Login';
import { api, setKitKey, type AgentSummary, type AuthUser } from './api';
import AgentEditor from './AgentEditor';
import Agents from './Agents';
import CostEstimator from './CostEstimator';
import Reports from './Reports';
import Users from './Users';
import { UserContext } from './user';
import { PageHead, confirmLeave } from './ui';
import { AgentAvatar } from './agentLook';
import { Logo } from './Logo';
import { InstallButton, OfflineNote } from './install';
import { WaLogo } from './waIcons';

type Tab = 'agents' | 'sim' | 'agent' | 'integrations' | 'costs' | 'report' | 'users';

const HASH: Record<Tab, string> = { agents: 'agentes', sim: 'simulador', agent: 'agente', integrations: 'integracoes', costs: 'custos', report: 'relatorio', users: 'usuarios' };
/** "#relatorio/custos" → aba relatorio (o resto é da própria tela). */
const fromHash = (): Tab => {
  const h = location.hash.slice(1).split('/')[0];
  return (Object.entries(HASH).find(([, v]) => v === h)?.[0] as Tab | undefined) ?? 'agents';
};

/** Telas do agente aberto (mudam conforme o agente escolhido no menu). */
type NavIcon = LucideIcon | typeof WaLogo;
const AGENT_NAV: { id: Tab; label: string; icon: NavIcon }[] = [
  { id: 'sim', label: 'Simulador', icon: WaLogo },
  { id: 'agent', label: 'Configuração', icon: Settings },
  { id: 'integrations', label: 'Integrações', icon: Plug },
  { id: 'report', label: 'Relatório', icon: BarChart3 },
  { id: 'costs', label: 'Estimativa de custo', icon: Calculator },
];
/** Abas só do admin: custos/relatório de gastos e usuários. */
const ADMIN_TABS: Tab[] = ['costs', 'report', 'users'];

// agente aberto no painel: lembrado por navegador (conveniência; sem ele cai no primeiro da lista)
const STORE = 'hub-ia:agent';
const readStored = () => { try { return localStorage.getItem(STORE) ?? ''; } catch { return ''; } };
const writeStored = (k: string) => { try { localStorage.setItem(STORE, k); } catch { /* sem storage */ } };

export default function App() {
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined); // undefined = verificando
  useEffect(() => {
    api.me().then(setUser).catch(() => setUser(null));
    const onExpired = () => setUser(null);
    window.addEventListener('hub-auth-required', onExpired);
    return () => window.removeEventListener('hub-auth-required', onExpired);
  }, []);

  if (user === undefined) return <div className="login-page" />;
  if (!user) return <Login onLogin={(u) => { location.hash = HASH.agents; setUser(u); }} />;
  return (
    <UserContext.Provider value={user}>
      <Panel user={user} onLogout={() => { api.logout().finally(() => setUser(null)); }} />
    </UserContext.Provider>
  );
}

function Panel({ user, onLogout }: { user: AuthUser; onLogout: () => void }) {
  const admin = user.role === 'admin';
  const allowed = (t: Tab) => admin || !ADMIN_TABS.includes(t);
  const [tabRaw, setTab] = useState<Tab>(fromHash);
  const tab: Tab = allowed(tabRaw) ? tabRaw : 'agents';
  const [menuOpen, setMenuOpen] = useState(false);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentKey, setAgentKeyState] = useState('');

  const selectAgent = (key: string) => {
    setKitKey(key);
    writeStored(key);
    setAgentKeyState(key);
  };

  const refreshAgents = () =>
    api.listAgents().then(({ agents: list }) => {
      setAgents(list);
      const keep = [agentKey, readStored()].find((k) => k && list.some((a) => a.key === k));
      selectAgent(keep ?? list[0]?.key ?? '');
    }).catch(() => {});

  useEffect(() => {
    const onHash = () => { setTab(fromHash()); setMenuOpen(false); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', onKey);
    document.documentElement.style.overflow = 'hidden'; // a página de trás não rola com o menu aberto
    return () => { window.removeEventListener('keydown', onKey); document.documentElement.style.overflow = ''; };
  }, [menuOpen]);

  // o simulador só é criado (conversa + conexão ao vivo) quando alguém abre a tela dele
  const [simAgent, setSimAgent] = useState('');
  useEffect(() => { if (tab === 'sim') setSimAgent(agentKey); }, [tab, agentKey]);

  // tela nova começa do topo, como num aplicativo
  useEffect(() => { window.scrollTo(0, 0); }, [tab]);

  // lista de agentes (nomes, link) muda quando se cria/exclui/salva: recarrega ao trocar de aba
  useEffect(() => { refreshAgents(); }, [tab]);

  const current = agents.find((a) => a.key === agentKey);
  const onAgent = current && tab !== 'agents' && tab !== 'users';

  const open = (key: string, t: Tab) => {
    selectAgent(key);
    location.hash = HASH[t];
  };

  const go = async (e: React.MouseEvent, t: Tab) => {
    setMenuOpen(false);
    if (t === tab || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (await confirmLeave()) location.hash = HASH[t];
  };
  const link = (id: Tab, label: string, Icon: NavIcon) => (
    <a key={id} href={`#${HASH[id]}`} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} title={label} onClick={(e) => go(e, id)}><Icon size={18} strokeWidth={1.8} /><span>{label}</span></a>
  );
  // barra de baixo no celular: as 4 telas mais usadas; o resto fica em "Mais"
  const bottom: [Tab, string, NavIcon][] = [
    ['agents', 'Agentes', Bot],
    ...(current ? [['sim', 'Simulador', WaLogo], ['agent', 'Configurar', Settings], admin ? ['report', 'Relatório', BarChart3] : ['integrations', 'Integrações', Plug]] as [Tab, string, NavIcon][] : []),
  ];
  const switchAgent = async (key: string) => {
    if (await confirmLeave()) { selectAgent(key); setMenuOpen(false); }
  };

  return (
    <div className={`shell${menuOpen ? ' menu-open' : ''}`}>
      <aside className="sidebar">
        <a className="logo" href={`#${HASH.agents}`} onClick={(e) => go(e, 'agents')}><Logo /></a>
        <nav className="sidenav" aria-label="Menu principal">
          {current && (
            <div className="sidenav-group">
              <label className="agent-switch">
                <span className="sidenav-title">Agente aberto</span>
                <select value={agentKey} onChange={(e) => switchAgent(e.target.value)}>
                  {agents.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
                </select>
              </label>
            </div>
          )}
          <div className="sidenav-group">
            <span className="sidenav-title">Geral</span>
            {link('agents', 'Agentes', Bot)}
            {current && AGENT_NAV.filter(({ id }) => allowed(id)).map(({ id, label, icon }) => link(id, label, icon))}
            {admin && link('users', 'Usuários', UsersIcon)}
          </div>
        </nav>
        <InstallButton />
        <div className="sidebar-user">
          <AgentAvatar name={user.name} size={36} />
          <span>
            <strong>{user.name}</strong>
            <small title={user.email}>{user.email}</small>
          </span>
          <button className="icon-btn" onClick={onLogout} aria-label="Sair" title="Sair"><LogOut size={16} /></button>
        </div>
      </aside>
      {menuOpen && <button type="button" className="backdrop" aria-label="Fechar menu" onClick={() => setMenuOpen(false)} />}

      <div className="content">
        <header className={`topbar${onAgent ? '' : ' bare'}`}>
          {!onAgent && <span className="logo"><Logo /></span>}
          {onAgent && (
            <div className="topbar-agent">
              <AgentAvatar name={current.name} size={36} />
              <strong>{current.name}</strong>
              {agents.length > 1 && (
                <>
                  <ChevronDown size={16} />
                  {/* seletor nativo por cima do nome: abre a lista do próprio aparelho */}
                  <select aria-label="Trocar de agente" value={agentKey} onChange={(e) => switchAgent(e.target.value)}>
                    {agents.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
                  </select>
                </>
              )}
              <span className={`state ${current.live ? 'on' : 'off'}`}>{current.live ? 'Atendendo' : 'Desligado'}</span>
            </div>
          )}
        </header>
        <OfflineNote />
        <main className="main">
          {tab === 'agents' && <Agents onOpen={open} onChanged={refreshAgents} />}
          {tab === 'users' && admin && <Users />}
          {agentKey && (
            <>
              {/* simulador fica montado para não perder a conversa ao trocar de aba (key: um por agente) */}
              {(tab === 'sim' || simAgent === agentKey) && <div className="sim-page" hidden={tab !== 'sim'}><PageHead title="Simulador" sub="Converse com o agente como se fosse o cliente. Nada é enviado ao WhatsApp." /><Simulator key={agentKey} agentKey={agentKey} /></div>}
              {tab === 'agent' && <><PageHead title="Configuração" sub="O que o agente fala, pergunta e faz em cada etapa do atendimento." /><AgentEditor key={agentKey} agentKey={agentKey} onSaved={refreshAgents} /></>}
              {tab === 'integrations' && <><PageHead title="Integrações" sub="WhatsApp, CRM e provedores de IA que este agente usa." /><AgentEditor key={`${agentKey}:int`} agentKey={agentKey} view="integrations" onSaved={refreshAgents} /></>}
              {tab === 'costs' && admin && <><PageHead title="Estimativa de custo" sub="Quanto a IA deve custar conforme o volume de conversas." /><CostEstimator key={agentKey} agentKey={agentKey} /></>}
              {tab === 'report' && admin && <Reports key={agentKey} agentKey={agentKey} />}
            </>
          )}
        </main>
      </div>

      <nav className="tabbar" aria-label="Navegação rápida">
        {bottom.map(([id, label, Icon]) => (
          <a key={id} href={`#${HASH[id]}`} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={(e) => go(e, id)}><Icon size={22} strokeWidth={1.8} /><span>{label}</span></a>
        ))}
        <button type="button" className={bottom.some(([id]) => id === tab) ? '' : 'active'} aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}><Menu size={22} strokeWidth={1.8} /><span>Mais</span></button>
      </nav>
    </div>
  );
}
