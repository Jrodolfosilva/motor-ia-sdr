// Lista de agentes: quem está atendendo, quanto e desde quando.
// Criar: em branco ou a partir de outro agente, escolhendo quais partes do fluxo copiar.
import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, MoreHorizontal, Plus, Search } from 'lucide-react';
import { api, publicLinkUrl, type AgentActivity, type AgentSummary, type KitSection, type PublicLink } from './api';
import { useIsAdmin } from './user';
import { AgentAvatar, agentLogoUrl, categoryLabel } from './agentLook';
import { Link, goTo, pathTo } from './route';
import { PageHead, confirmDialog } from './ui';

const CHANNEL = { sendgreen: 'pelo Sendgreen', bitrix: 'pelo Bitrix' } as const;

/** "há 5 min", "há 3 h", "ontem", "12/12". */
export function ago(iso: string, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const day = (t: number) => Math.floor((t - 3 * 3_600_000) / 86_400_000); // dia em Brasília
  const days = day(now) - day(Date.parse(iso));
  if (days === 0) return `há ${Math.round(min / 60)} h`;
  if (days === 1) return 'ontem';
  if (days < 7) return `há ${days} dias`;
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

const dm = (iso: string) => iso.slice(5).split('-').reverse().join('/');

/** Conversas novas nos últimos 7 dias; hoje é a última barra. */
function Week({ days }: { days: AgentActivity['days'] }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const total = days.reduce((n, d) => n + d.count, 0);
  return (
    <span className="week" role="img" aria-label={`${total} conversas novas nos últimos 7 dias`}>
      {days.map((d, i) => (
        <i key={d.date} className={i === days.length - 1 ? 'today' : ''} title={`${dm(d.date)}: ${d.count}`} style={{ height: `${Math.max(6, (d.count / max) * 100)}%` }} />
      ))}
    </span>
  );
}

/** Liga/desliga o atendimento de clientes reais. Sempre confirma: vale na hora, no WhatsApp da empresa. */
function LiveSwitch({ agent, onChange }: { agent: AgentSummary; onChange: (live: AgentSummary['live']) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = !!agent.live;
  const toggle = async () => {
    setError(null);
    const ok = await confirmDialog(on
      ? {
        title: `Desligar ${agent.name}?`,
        body: agent.live === 'bitrix'
          ? 'A IA para de responder agora. Os cards em ATENDIMENTO IA vão para EM ATENDIMENTO, e a equipe assume as conversas.'
          : 'A IA para de responder agora. As conversas em andamento ficam com a equipe.',
        action: 'Desligar atendimento', danger: true,
      }
      : { title: `Ligar ${agent.name}?`, body: 'A IA começa a responder clientes reais no WhatsApp agora.', action: 'Ligar atendimento' });
    if (!ok) return;
    setBusy(true);
    try { onChange((await api.setLive(agent.key, !on)).live); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <label className="switch">
        <input type="checkbox" role="switch" checked={on} disabled={busy} aria-label={`Atendimento de ${agent.name} no WhatsApp`} onChange={toggle} />
        <span className="switch-track"><span /></span>
        <span className={`state ${on ? 'on' : 'off'}`}>{on ? 'Atendendo' : 'Desligado'}</span>
      </label>
      <small>{agent.live ? CHANNEL[agent.live] : 'só teste'}</small>
      {error && <small className="r-fail" role="alert">{error} <Link to={pathTo('integrations', agent.key)}>Abrir Integrações</Link></small>}
    </>
  );
}

function TestLink({ agent, onChange, onError }: { agent: AgentSummary; onChange: (l: PublicLink) => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const { enabled, token } = agent.publicLink;
  const toggle = async (on: boolean) => {
    setBusy(true);
    try { onChange(await api.setPublicLink(agent.key, { enabled: on })); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(publicLinkUrl(token!));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { onError('Não consegui copiar. O link completo está em Configuração, Link público e teste.'); }
  };
  return (
    <span className="test-link">
      <label className="switch" title={enabled ? 'Desligar link de teste' : 'Ligar link de teste'}>
        <input type="checkbox" checked={enabled} disabled={busy} aria-label={`Link de teste de ${agent.name}`} onChange={(e) => toggle(e.target.checked)} />
        <span className="switch-track"><span /></span>
      </label>
      {enabled && token && (
        <button type="button" className="text-btn" onClick={copy}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copiado' : 'Copiar'}</button>
      )}
    </span>
  );
}

export default function Agents({ onChanged }: {
  /** Lista mudou (agente excluído, ligado ou desligado): o menu recarrega. */
  onChanged: () => void;
}) {
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [sections, setSections] = useState<KitSection[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<'' | 'on' | 'off' | 'model'>('');
  const admin = useIsAdmin();

  const load = () =>
    api.listAgents().then((r) => { setAgents(r.agents); setSections(r.sections); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const remove = async (a: AgentSummary) => {
    const ok = await confirmDialog({
      title: `Excluir ${a.name}?`,
      body: 'A configuração e as mídias somem e o link de teste para de funcionar. Não dá para desfazer.',
      action: 'Excluir agente', danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteAgent(a.key);
      load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!agents) return <><PageHead title="Agentes" /><p className="empty">{error ? `Erro: ${error}` : 'Carregando agentes…'}</p></>;

  // com falha hoje, atendendo, desligado, modelo
  const rank = (a: AgentSummary) => (a.activity?.failuresToday ? 0 : a.live ? 1 : a.template ? 3 : 2);
  const plain = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const kind = (a: AgentSummary) => (a.live ? 'on' : a.template ? 'model' : 'off');
  const sorted = agents
    .filter((a) => (!show || kind(a) === show) && plain(`${a.name} ${categoryLabel(a.category) ?? ''}`).includes(plain(query.trim())))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'pt-BR'));
  const live = agents.filter((a) => a.live).length;

  return (
    <>
      <PageHead title="Agentes" sub={live === 0 ? 'Nenhum agente está atendendo clientes agora.' : `${live} de ${agents.length} ${live === 1 ? 'está atendendo' : 'estão atendendo'} clientes no WhatsApp agora.`}>
        {admin && !creating && <button className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> Novo agente</button>}
      </PageHead>
      {error && <div className="alert danger" role="alert">{error}</div>}

      {admin && creating && (
        <NewAgent
          agents={agents}
          sections={sections}
          onCancel={() => setCreating(false)}
          onCreated={(key) => { setCreating(false); onChanged(); void goTo(pathTo('agent', key)); }}
        />
      )}

      {admin && <Overview agents={agents} />}

      <section className="card roster-card">
      <div className="filters">
        <label className="search">
          <Search size={16} />
          <input type="search" aria-label="Buscar agente" placeholder="Buscar por nome ou segmento" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <select aria-label="Situação" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
          <option value="">Todas as situações</option>
          <option value="on">Atendendo</option>
          <option value="off">Desligados</option>
          <option value="model">Modelos</option>
        </select>
      </div>
      {sorted.length === 0 ? <p className="empty">Nenhum agente com esse filtro.</p> : <table className="roster agents">
        <thead>
          <tr>
            <th>Agente</th><th>Atendimento</th>
            {admin && <><th>Conversas novas</th><th>Última mensagem</th></>}
            <th>Link de teste</th><th><span className="sr-only">Ações</span></th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((a) => {
            const act = a.activity;
            const today = act?.days[act.days.length - 1]?.count ?? 0;
            return (
              <tr key={a.key}>
                <td className="r-name">
                  <span className="r-id">
                    <AgentAvatar name={a.name} logo={agentLogoUrl(a.key, a.logo)} />
                    <span>
                      <Link to={pathTo('agent', a.key)} title={a.key}>{a.name}</Link>
                      <small>{[categoryLabel(a.category), a.template && 'modelo'].filter(Boolean).join(', ')}</small>
                    </span>
                  </span>
                </td>
                <td data-label="Atendimento" className="r-live">
                  <LiveSwitch agent={a} onChange={(l) => { setAgents((list) => list && list.map((x) => (x.key === a.key ? { ...x, live: l } : x))); onChanged(); }} />
                  {!!act?.failuresToday && <small className="r-fail">{act.failuresToday} {act.failuresToday === 1 ? 'falha' : 'falhas'} da IA hoje</small>}
                </td>
                {admin && (
                  <>
                    <td data-label="Conversas novas">
                      {act?.lastAt ? <span className="r-volume"><Week days={act.days} /><span><strong>{today}</strong> hoje</span></span> : <span className="r-none">Nenhuma ainda</span>}
                    </td>
                    <td data-label="Última mensagem">{act?.lastAt ? <time dateTime={act.lastAt} title={new Date(act.lastAt).toLocaleString('pt-BR')}>{ago(act.lastAt)}</time> : <span className="r-none">Nunca</span>}</td>
                  </>
                )}
                <td data-label="Link de teste">
                  <TestLink agent={a} onError={setError} onChange={(l) => setAgents((list) => list && list.map((x) => (x.key === a.key ? { ...x, publicLink: l } : x)))} />
                </td>
                <td className="r-actions">
                  <Link className="btn small" to={pathTo('sim', a.key)}>Simular</Link>
                  <Link className="btn small" to={pathTo('agent', a.key)}>Configurar</Link>
                  {admin && (
                    <details className="more" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
                      <summary aria-label={`Mais ações de ${a.name}`}><MoreHorizontal size={16} /></summary>
                      <div tabIndex={-1}>
                        <button type="button" className="danger" disabled={agents.length <= 1} onClick={() => remove(a)}>Excluir agente</button>
                      </div>
                    </details>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>}
      </section>
    </>
  );
}

/** Resumo: situação dos agentes e conversas por dia, somando todos. */
function Overview({ agents }: { agents: AgentSummary[] }) {
  const live = agents.filter((a) => a.live).length;
  const models = agents.filter((a) => !a.live && a.template).length;
  const off = agents.length - live - models;
  const acts = agents.flatMap((a) => (a.activity ? [a.activity] : []));
  const days = (acts[0]?.days ?? []).map((d, i) => ({ date: d.date, count: acts.reduce((n, x) => n + (x.days[i]?.count ?? 0), 0) }));
  const max = Math.max(1, ...days.map((d) => d.count));
  const nf = (n: number) => n.toLocaleString('pt-BR');
  const parts = [
    { cls: 'p-on', label: 'Atendendo', n: live },
    { cls: 'p-off', label: 'Desligados', n: off },
    { cls: 'p-model', label: 'Modelos', n: models },
  ].filter((p) => p.n > 0);
  return (
      <div className="duo">
        <section className="card">
          <div className="card-head"><div><h2>Situação dos agentes</h2><p>Quem está ligado no WhatsApp</p></div></div>
          <ul className="split">
            {parts.map((p) => <li key={p.cls} className={p.cls} style={{ flexGrow: p.n }}><span>{p.n}</span><small>{p.label}</small></li>)}
          </ul>
          <div className="tiles">
            <div><small>Pelo Sendgreen</small><strong>{agents.filter((a) => a.live === 'sendgreen').length}</strong></div>
            <div><small>Pelo Bitrix</small><strong>{agents.filter((a) => a.live === 'bitrix').length}</strong></div>
            <div><small>Links de teste ligados</small><strong>{agents.filter((a) => a.publicLink.enabled).length}</strong></div>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><div><h2>Conversas novas por dia</h2><p>Últimos 7 dias, todos os agentes</p></div></div>
          <ol className="days">
            {days.map((d, i) => (
              <li key={d.date} className={i === days.length - 1 ? 'today' : d.count ? '' : 'zero'}>
                <b>{nf(d.count)}</b>
                <span className="bar"><i style={{ height: Math.round((d.count / max) * 96) }} /></span>
                <small>{i === days.length - 1 ? 'hoje' : dm(d.date)}</small>
              </li>
            ))}
          </ol>
        </section>
      </div>
  );
}

function NewAgent({ agents, sections, onCancel, onCreated }: {
  agents: AgentSummary[];
  sections: KitSection[];
  onCancel: () => void;
  onCreated: (key: string) => void;
}) {
  const firstTemplate = agents.find((a) => a.template)?.key ?? '';
  const [name, setName] = useState('');
  const [from, setFrom] = useState<string>(firstTemplate);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(sections.map((s) => s.id)));
  const [template, setTemplate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const templates = useMemo(() => agents.filter((a) => a.template), [agents]);
  const others = useMemo(() => agents.filter((a) => !a.template), [agents]);

  const toggle = (id: string) => setPicked((p) => {
    const n = new Set(p);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const cfg = await api.createAgent({ name, from: from || null, sections: from ? [...picked] : undefined, template });
      onCreated(cfg.key);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel new-agent">
      <h2>Novo agente</h2>
      <div className="grid2">
        <label className="f">
          <span>Nome</span>
          <input autoFocus value={name} placeholder="Ex: SDR Auxílio-Doença" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="f">
          <span>Base</span>
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Em branco</option>
            {templates.length > 0 && (
              <optgroup label="Modelos">
                {templates.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label="Outros agentes">
                {others.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
              </optgroup>
            )}
          </select>
        </label>
      </div>

      {from && (
        <>
          <div className="form-sub">
            Partes copiadas da base
            <button type="button" className="link-btn" onClick={() => setPicked(new Set(sections.map((s) => s.id)))}>todas</button>
            <button type="button" className="link-btn" onClick={() => setPicked(new Set())}>nenhuma</button>
          </div>
          <div className="section-picks">
            {sections.map((s) => (
              <label key={s.id} className="f-check">
                <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} /> {s.label}
              </label>
            ))}
          </div>
          <p className="muted">Modelos de IA, limites e ritmo das mensagens sempre vêm da base. Mídias da base são copiadas junto.</p>
        </>
      )}

      <label className="f-check">
        <input type="checkbox" checked={template} onChange={(e) => setTemplate(e.target.checked)} /> Usar como modelo para criar outros agentes
      </label>

      {error && <div className="alert danger">{error}</div>}
      <div className="row">
        <button className="btn primary" disabled={busy || !name.trim()} onClick={submit}>{busy ? 'Criando…' : 'Criar agente'}</button>
        <button className="btn" onClick={onCancel} disabled={busy}>Cancelar</button>
      </div>
    </section>
  );
}
