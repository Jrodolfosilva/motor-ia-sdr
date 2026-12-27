// Lista de agentes: quem está atendendo, quanto e desde quando.
// Criar: em branco ou a partir de outro agente, escolhendo quais partes do fluxo copiar.
import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, MoreHorizontal, Plus } from 'lucide-react';
import { api, publicLinkUrl, type AgentActivity, type AgentSummary, type KitSection, type PublicLink } from './api';
import { useIsAdmin } from './user';
import { categoryLabel } from './agentLook';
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

export default function Agents({ onOpen, onChanged }: {
  /** Abre o agente na aba indicada (e torna ele o agente atual do painel). */
  onOpen: (key: string, tab: 'agent' | 'sim') => void;
  /** Lista mudou (agente excluído): o menu recarrega. */
  onChanged: () => void;
}) {
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [sections, setSections] = useState<KitSection[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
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
  const sorted = [...agents].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'pt-BR'));
  const live = agents.filter((a) => a.live).length;

  return (
    <>
      <PageHead title={live === 0 ? 'Nenhum agente atendendo' : `${live} de ${agents.length} ${agents.length === 1 ? 'agente' : 'agentes'} atendendo`}>
        {admin && !creating && <button className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> Novo agente</button>}
      </PageHead>
      {error && <div className="alert danger" role="alert">{error}</div>}

      {admin && creating && (
        <NewAgent
          agents={agents}
          sections={sections}
          onCancel={() => setCreating(false)}
          onCreated={(key) => { setCreating(false); load(); onOpen(key, 'agent'); }}
        />
      )}

      <table className={`roster${admin ? '' : ' no-activity'}`}>
        <thead>
          <tr>
            <th>Agente</th><th>WhatsApp</th>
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
                  <button type="button" onClick={() => onOpen(a.key, 'agent')} title={a.key}>{a.name}</button>
                  <small>{[categoryLabel(a.category), a.template && 'modelo'].filter(Boolean).join(', ')}</small>
                </td>
                <td data-label="WhatsApp">
                  <span className={`state ${a.live ? 'on' : 'off'}`}>{a.live ? 'Atendendo' : 'Desligado'}</span>
                  <small>{a.live ? CHANNEL[a.live] : 'só teste'}</small>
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
                  <button className="btn small" onClick={() => onOpen(a.key, 'sim')}>Simular</button>
                  <button className="btn small" onClick={() => onOpen(a.key, 'agent')}>Configurar</button>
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
      </table>
    </>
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
