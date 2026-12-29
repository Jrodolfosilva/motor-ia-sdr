import { useEffect, useState } from 'react';
import { ArrowLeft, BarChart3, Bot, Calculator, ChevronDown, LogOut, Menu, Plug, Settings, Users as UsersIcon, type LucideIcon } from 'lucide-react';
import Simulator from './Simulator';
import Login from './Login';
import { api, setKitKey, type AgentSummary, type AuthUser } from './api';
import AgentEditor from './AgentEditor';
import Agents from './Agents';
import CostEstimator from './CostEstimator';
import Reports from './Reports';
import Users from './Users';
import { UserContext } from './user';
import { Link, ROUTE_EVENT, goTo, navigate, pathTo, rememberAgent, useRoute, type AgentTab, type Tab } from './route';
import { PageHead } from './ui';
import { NotifyButton, forgetDevice } from './notify';
import { AgentAvatar, agentLogoUrl } from './agentLook';
import { Logo } from './Logo';
import { InstallButton, OfflineNote } from './install';
import { WaLogo } from './waIcons';

/** Telas do agente aberto: só aparecem no menu depois de abrir um agente. */
type NavIcon = LucideIcon | typeof WaLogo;
const AGENT_NAV: { id: AgentTab; label: string; icon: NavIcon }[] = [
  { id: 'agent', label: 'Configuração', icon: Settings },
  { id: 'sim', label: 'Simulador', icon: WaLogo },
  { id: 'integrations', label: 'Integrações', icon: Plug },
  { id: 'report', label: 'Relatório', icon: BarChart3 },
  { id: 'costs', label: 'Estimativa de custo', icon: Calculator },
];
/** Telas só do admin: custos/relatório de gastos e usuários. */
const ADMIN_TABS: Tab[] = ['costs', 'report', 'users'];

export default function App() {
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined); // undefined = verificando
  useEffect(() => {
    api.me().then(setUser).catch(() => setUser(null));
    const onExpired = () => setUser(null);
    window.addEventListener('hub-auth-required', onExpired);
    return () => window.removeEventListener('hub-auth-required', onExpired);
  }, []);

  if (user === undefined) return <div className="login-page" />;
  if (!user) return <Login onLogin={setUser} />;
  return (
    <UserContext.Provider value={user}>
      <Panel user={user} onLogout={() => { forgetDevice().then(() => api.logout()).finally(() => { navigate(pathTo('agents')); setUser(null); }); }} />
    </UserContext.Provider>
  );
}

function Panel({ user, onLogout }: { user: AuthUser; onLogout: () => void }) {
  const admin = user.role === 'admin';
  const allowed = (t: Tab) => admin || !ADMIN_TABS.includes(t);
  const route = useRoute();
  const tab: Tab = allowed(route.tab) ? route.tab : 'agents';
  const agentKey = tab === 'agents' || tab === 'users' ? '' : route.key;
  if (agentKey) setKitKey(agentKey); // mídias "media/..." das telas abaixo são deste agente
  const [menuOpen, setMenuOpen] = useState(false);
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);

  const refreshAgents = () => api.listAgents().then((r) => setAgents(r.agents)).catch(() => {});

  // qualquer navegação fecha a gaveta do celular (também quando o destino é a tela atual)
  useEffect(() => {
    const close = () => setMenuOpen(false);
    window.addEventListener(ROUTE_EVENT, close);
    return () => window.removeEventListener(ROUTE_EVENT, close);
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
  useEffect(() => { window.scrollTo(0, 0); }, [tab, agentKey]);

  // lista de agentes (nomes, link) muda quando se cria/exclui/salva: recarrega ao trocar de tela
  useEffect(() => { refreshAgents(); }, [tab, agentKey]);

  const current = agents?.find((a) => a.key === agentKey);
  const missing = !!agentKey && !!agents && !current;
  useEffect(() => { if (current) rememberAgent(current.key); }, [current?.key]);
  const screen = tab === 'agents' ? 'Agentes' : tab === 'users' ? 'Usuários' : AGENT_NAV.find((n) => n.id === tab)!.label;
  useEffect(() => { document.title = [screen, current?.name, 'Hub IA'].filter(Boolean).join(' · '); }, [screen, current?.name]);

  const link = (id: Tab, label: string, Icon: NavIcon) => (
    <Link key={id} to={pathTo(id, agentKey)} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} title={label}><Icon size={18} strokeWidth={1.8} /><span>{label}</span></Link>
  );
  // barra de baixo no celular: na lista, as telas gerais; dentro do agente, as mais usadas dele (o resto em "Mais")
  const bottom: [Tab, string, NavIcon][] = agentKey
    ? [['agents', 'Agentes', ArrowLeft], ['sim', 'Simulador', WaLogo], ['agent', 'Configurar', Settings], admin ? ['report', 'Relatório', BarChart3] : ['integrations', 'Integrações', Plug]]
    : [['agents', 'Agentes', Bot], ...(admin ? [['users', 'Usuários', UsersIcon] as [Tab, string, NavIcon]] : [])];

  return (
    <div className={`shell${menuOpen ? ' menu-open' : ''}`}>
      <aside className="sidebar">
        <Link className="logo" to={pathTo('agents')} title="Todos os agentes"><Logo /></Link>
        <nav className="sidenav" aria-label="Menu principal">
          {agentKey ? (
            <>
              <div className="sidenav-group">
                <Link to={pathTo('agents')} className="sidenav-back" title="Todos os agentes"><ArrowLeft size={18} strokeWidth={1.8} /><span>Todos os agentes</span></Link>
              </div>
              {!missing && (
                <div className="sidenav-group">
                  <span className="sidenav-agent">{current?.name}</span>
                  {AGENT_NAV.filter(({ id }) => allowed(id)).map(({ id, label, icon }) => link(id, label, icon))}
                </div>
              )}
            </>
          ) : (
            <div className="sidenav-group">
              {link('agents', 'Agentes', Bot)}
              {admin && link('users', 'Usuários', UsersIcon)}
            </div>
          )}
        </nav>
        <div className="side-actions"><NotifyButton /><InstallButton /></div>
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
        <header className={`topbar${current ? '' : ' bare'}`}>
          {!current && <span className="logo"><Logo /></span>}
          {current && (
            <div className="topbar-agent">
              <AgentAvatar name={current.name} logo={agentLogoUrl(current.key, current.logo)} size={36} />
              <strong>{current.name}</strong>
              {agents!.length > 1 && (
                <>
                  <ChevronDown size={16} />
                  {/* seletor nativo por cima do nome: abre a lista do próprio aparelho */}
                  <select aria-label="Trocar de agente" value={agentKey} onChange={(e) => void goTo(pathTo(tab, e.target.value))}>
                    {agents!.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
                  </select>
                </>
              )}
              <span className={`state ${current.live ? 'on' : 'off'}`}>{current.live ? 'Atendendo' : 'Desligado'}</span>
            </div>
          )}
        </header>
        <OfflineNote />
        <main className="main">
          {tab === 'agents' && <Agents onChanged={refreshAgents} />}
          {tab === 'users' && admin && <Users />}
          {missing && <PageHead title="Agente não encontrado" sub="Ele foi excluído ou você não tem acesso."><Link className="btn primary" to={pathTo('agents')}>Ver todos os agentes</Link></PageHead>}
          {/* simulador fica montado para não perder a conversa ao trocar de tela (key: um por agente) */}
          {simAgent && (!agentKey || agentKey === simAgent) && !missing && <div className="sim-page" hidden={tab !== 'sim'}><PageHead title="Simulador" sub="Converse com o agente como se fosse o cliente. Nada é enviado ao WhatsApp." /><Simulator key={simAgent} agentKey={simAgent} /></div>}
          {current && (
            <>
              {tab === 'agent' && <><PageHead title="Configuração" sub="O que o agente fala, pergunta e faz em cada etapa do atendimento." /><AgentEditor key={agentKey} agentKey={agentKey} sub={route.sub} onSaved={refreshAgents} /></>}
              {tab === 'integrations' && <><PageHead title="Integrações" sub="WhatsApp, CRM e provedores de IA que este agente usa." /><AgentEditor key={`${agentKey}:int`} agentKey={agentKey} sub={route.sub} view="integrations" onSaved={refreshAgents} /></>}
              {tab === 'costs' && admin && <><PageHead title="Estimativa de custo" sub="Quanto a IA deve custar conforme o volume de conversas." /><CostEstimator key={agentKey} agentKey={agentKey} /></>}
              {tab === 'report' && admin && <Reports key={agentKey} agentKey={agentKey} sub={route.sub} />}
            </>
          )}
        </main>
      </div>

      <nav className="tabbar" aria-label="Navegação rápida">
        {bottom.map(([id, label, Icon]) => (
          <Link key={id} to={pathTo(id, agentKey)} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined}><Icon size={22} strokeWidth={1.8} /><span>{label}</span></Link>
        ))}
        <button type="button" className={bottom.some(([id]) => id === tab) ? '' : 'active'} aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}><Menu size={22} strokeWidth={1.8} /><span>Mais</span></button>
      </nav>
    </div>
  );
}
