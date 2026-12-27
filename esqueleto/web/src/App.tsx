import { useEffect, useState } from 'react';
import { BarChart3, Bot, Calculator, ChevronsUpDown, Layers, LogOut, MessageCircle, Menu, Users as UsersIcon, X } from 'lucide-react';
import Simulator from './Simulator';
import Login from './Login';
import { api, setKitKey, type AgentSummary, type AuthUser } from './api';
import AgentEditor from './AgentEditor';
import Agents from './Agents';
import CostEstimator from './CostEstimator';
import Reports from './Reports';
import Users from './Users';
import { UserContext } from './user';
import { AgentAvatar } from './agentLook';

type Tab = 'agents' | 'sim' | 'agent' | 'costs' | 'report' | 'users';

const HASH: Record<Tab, string> = { agents: 'agentes', sim: 'simulador', agent: 'agente', costs: 'custos', report: 'relatorio', users: 'usuarios' };
const fromHash = (): Tab => (Object.entries(HASH).find(([, h]) => `#${h}` === location.hash)?.[0] as Tab | undefined) ?? 'agents';

const NAV: { group: string; items: { id: Tab; label: string; icon: typeof Bot }[] }[] = [
  { group: 'Atendimento', items: [
    { id: 'agents', label: 'Agentes', icon: Layers },
    { id: 'sim', label: 'Simulador', icon: MessageCircle },
    { id: 'agent', label: 'Configuração', icon: Bot },
  ] },
  { group: 'Gestão', items: [
    { id: 'costs', label: 'Custos', icon: Calculator },
    { id: 'report', label: 'Relatório', icon: BarChart3 },
    { id: 'users', label: 'Usuários', icon: UsersIcon },
  ] },
];
/** Abas só do admin: custos/relatório de gastos e usuários. */
const ADMIN_TABS: Tab[] = ['costs', 'report', 'users'];

const TITLES: Record<Tab, { title: string; sub: string }> = {
  agents: { title: 'Agentes', sub: 'Um motor, vários agentes: cada segmento ou cliente tem a própria configuração e o próprio link de teste.' },
  sim: { title: 'Simulador', sub: 'Converse como se fosse o lead e acompanhe o que o motor faz a cada turno.' },
  agent: { title: 'Configuração do agente', sub: 'Prompt, roteiro, regras de classificação, mensagens e link público. Salvar aplica na hora.' },
  costs: { title: 'Custos', sub: 'Quanto custa atender N conversas com o agente atual, em reais.' },
  report: { title: 'Relatório', sub: 'Conversas reais por período: desempenho da IA, situação dos leads no CRM e custos.' },
  users: { title: 'Usuários', sub: 'Quem entra no painel. Editores configuram só os agentes marcados, sem ver custos nem quais IAs são usadas.' },
};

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

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';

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

  // lista de agentes (nomes, link) muda quando se cria/exclui/salva: recarrega ao trocar de aba
  useEffect(() => { refreshAgents(); }, [tab]);

  const current = agents.find((a) => a.key === agentKey);

  const open = (key: string, t: Tab) => {
    selectAgent(key);
    location.hash = HASH[t];
  };

  return (
    <div className={`shell${menuOpen ? ' menu-open' : ''}`}>
      <aside className="sidebar">
        <a className="logo" href={`#${HASH.agents}`} title="Agentes · v1.01">
          <span className="logo-mark"><Bot size={19} strokeWidth={2} /></span>
          Hub IA
        </a>
        <nav className="sidenav" aria-label="Menu principal">
          {NAV.map(({ group, items }) => ({ group, items: items.filter(({ id }) => allowed(id)) })).filter(({ items }) => items.length > 0).map(({ group, items }) => (
            <div key={group} className="sidenav-group">
              <span className="sidenav-title">{group}</span>
              {items.map(({ id, label, icon: Icon }) => (
                <a key={id} href={`#${HASH[id]}`} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setMenuOpen(false)}>
                  <Icon size={18} strokeWidth={1.8} />
                  {label}
                </a>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      {menuOpen && <div className="backdrop" onClick={() => setMenuOpen(false)} />}

      <div className="content">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="Menu" aria-expanded={menuOpen}>
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          <div className="topbar-right">
            <div className="user-chip">
              <span className="user-avatar">{initials(user.name)}</span>
              <span className="user-meta">
                <strong>{user.name}</strong>
                <small>{user.email}</small>
              </span>
              <button className="icon-btn" onClick={onLogout} aria-label="Sair" title="Sair"><LogOut size={16} /></button>
            </div>
          </div>
        </header>
        <main className="main">
          <div className="page-head">
            <div>
              <h1>{TITLES[tab].title}</h1>
              <p>{TITLES[tab].sub}</p>
            </div>
            {tab !== 'agents' && tab !== 'users' && current && (
              <a className="current-agent" href={`#${HASH.agents}`} title="Trocar de agente">
                <AgentAvatar agentKey={current.key} name={current.name} category={current.category} size={34} />
                <span>
                  <small>Agente aberto{current.template ? ' (template)' : ''}</small>
                  <strong>{current.name}</strong>
                </span>
                <ChevronsUpDown size={16} />
              </a>
            )}
          </div>
          {tab === 'agents' && <Agents current={agentKey} onOpen={open} />}
          {tab === 'users' && admin && <Users />}
          {agentKey && (
            <>
              {/* simulador fica montado para não perder a conversa ao trocar de aba (key: um por agente) */}
              <div hidden={tab !== 'sim'}><Simulator key={agentKey} agentKey={agentKey} /></div>
              {tab === 'agent' && <AgentEditor key={agentKey} agentKey={agentKey} onSaved={refreshAgents} />}
              {tab === 'costs' && admin && <CostEstimator key={agentKey} agentKey={agentKey} />}
              {tab === 'report' && admin && <Reports key={agentKey} agentKey={agentKey} />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
