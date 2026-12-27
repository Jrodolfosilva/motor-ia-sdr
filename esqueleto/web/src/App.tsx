import { useEffect, useState } from 'react';
import { BarChart3, Bot, Calculator, LogOut, Menu, MessageCircle, Settings, Users as UsersIcon, X, type LucideIcon } from 'lucide-react';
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

type Tab = 'agents' | 'sim' | 'agent' | 'costs' | 'report' | 'users';

const HASH: Record<Tab, string> = { agents: 'agentes', sim: 'simulador', agent: 'agente', costs: 'custos', report: 'relatorio', users: 'usuarios' };
/** "#relatorio/custos" → aba relatorio (o resto é da própria tela). */
const fromHash = (): Tab => {
  const h = location.hash.slice(1).split('/')[0];
  return (Object.entries(HASH).find(([, v]) => v === h)?.[0] as Tab | undefined) ?? 'agents';
};

/** Telas do agente aberto (mudam conforme o agente escolhido no menu). */
const AGENT_NAV: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: 'sim', label: 'Simulador', icon: MessageCircle },
  { id: 'agent', label: 'Configuração', icon: Settings },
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

  // lista de agentes (nomes, link) muda quando se cria/exclui/salva: recarrega ao trocar de aba
  useEffect(() => { refreshAgents(); }, [tab]);

  const current = agents.find((a) => a.key === agentKey);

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
  const link = (id: Tab, label: string, Icon: LucideIcon) => (
    <a key={id} href={`#${HASH[id]}`} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={(e) => go(e, id)}><Icon size={18} strokeWidth={1.8} />{label}</a>
  );
  const switchAgent = async (key: string) => {
    if (await confirmLeave()) selectAgent(key);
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
              {AGENT_NAV.filter(({ id }) => allowed(id)).map(({ id, label, icon }) => link(id, label, icon))}
            </div>
          )}
          <div className="sidenav-group">
            <span className="sidenav-title">Geral</span>
            {link('agents', 'Agentes', Bot)}
            {admin && link('users', 'Usuários', UsersIcon)}
          </div>
        </nav>
      </aside>
      {menuOpen && <button type="button" className="backdrop" aria-label="Fechar menu" onClick={() => setMenuOpen(false)} />}

      <div className="content">
        <header className="topbar">
          <button className="icon-btn topbar-menu" onClick={() => setMenuOpen((v) => !v)} aria-label="Menu" aria-expanded={menuOpen}>
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          {current && tab !== 'agents' && tab !== 'users' && (
            <div className="topbar-agent">
              <AgentAvatar name={current.name} size={36} />
              <strong>{current.name}</strong>
              <span className={`state ${current.live ? 'on' : 'off'}`}>{current.live ? 'Atendendo' : 'Desligado'}</span>
            </div>
          )}
          <details className="user-menu" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
            <summary aria-label={`Conta de ${user.name}`}><AgentAvatar name={user.name} size={34} /><span>{user.name}</span></summary>
            <div tabIndex={-1}>
              <small>{user.email}</small>
              <button type="button" onClick={onLogout}><LogOut size={16} /> Sair</button>
            </div>
          </details>
        </header>
        <main className="main">
          {tab === 'agents' && <Agents onOpen={open} onChanged={refreshAgents} />}
          {tab === 'users' && admin && <Users />}
          {agentKey && (
            <>
              {/* simulador fica montado para não perder a conversa ao trocar de aba (key: um por agente) */}
              <div hidden={tab !== 'sim'}><PageHead title="Simulador" sub="Converse com o agente como se fosse o cliente. Nada é enviado ao WhatsApp." /><Simulator key={agentKey} agentKey={agentKey} /></div>
              {tab === 'agent' && <><PageHead title="Configuração" sub="O que o agente fala, pergunta e faz em cada etapa do atendimento." /><AgentEditor key={agentKey} agentKey={agentKey} onSaved={refreshAgents} /></>}
              {tab === 'costs' && admin && <><PageHead title="Estimativa de custo" sub="Quanto a IA deve custar conforme o volume de conversas." /><CostEstimator key={agentKey} agentKey={agentKey} /></>}
              {tab === 'report' && admin && <Reports key={agentKey} agentKey={agentKey} />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
