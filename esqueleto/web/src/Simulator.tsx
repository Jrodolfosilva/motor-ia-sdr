import { ROUTE_EVENT, parsePath } from './route';
import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle, CheckCircle2, Circle, FileCheck2, FileClock, FileText, Plus, RotateCcw, Users, Zap,
} from 'lucide-react';
import CostPanel, { brl, usd } from './CostPanel';
import { api, type PendingStatus, type RequiredDocument, type CrmConfig, type RequiredField, type Session, } from './api';
import Phone, { COLD_LEAD_DRAFT } from './Phone';
import type { TestLead } from './api';
import { useIsAdmin } from './user';
import { agentLogoUrl, humanKey } from './agentLook';

const STATUS_LABEL: Record<string, { text: string; tone: string }> = {
  active: { text: 'Em atendimento', tone: 'success' },
  handing_off: { text: 'Passando p/ humano', tone: 'warning' },
  handed_off: { text: 'Com humano', tone: 'warning' },
};

type LeadKind = 'frio' | 'formulario';
type QState = 'missing' | 'to_confirm' | 'confirmed' | 'collected';

const filled = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';

const PENDING_BADGE: Record<PendingStatus, { text: string; tone: string }> = {
  depois: { text: 'vai mandar depois', tone: 'warning' },
  nao_sabe: { text: 'não sabe', tone: 'warning' },
  vaga: { text: 'resposta vaga', tone: 'warning' },
  nao_tem: { text: 'não tem', tone: 'danger' },
  recusou: { text: 'recusou', tone: 'danger' },
};
/** Igual ao motor (rules/requiredFields.ts): a IA reforça `insist` vezes, depois libera para a equipe. */
const DEFAULT_INSIST: Record<PendingStatus, number> = { depois: 1, nao_sabe: 2, vaga: 2, nao_tem: 1, recusou: 1 };
const insistFor = (item: { insist?: number | null } | undefined, st: PendingStatus) =>
  st === 'depois' || item?.insist == null ? DEFAULT_INSIST[st] : Math.max(0, Math.floor(item.insist));
type PendItem = { insist?: number | null; essential?: boolean | null };
/** Documento essencial: "não tem" conta como "depois"; errado/vago/recusa nunca libera. */
const isReleased = (item: PendItem | undefined, p: { status: PendingStatus; count: number }) => {
  const st = item?.essential && p.status === 'nao_tem' ? 'depois' : p.status;
  if (item?.essential && st !== 'depois') return false;
  return p.count > insistFor(item, st);
};

const Q_LABEL: Record<QState, { text: string; tone: string }> = {
  missing: { text: 'falta', tone: 'neutral' },
  to_confirm: { text: 'a confirmar', tone: 'warning' },
  confirmed: { text: 'confirmado', tone: 'success' },
  collected: { text: 'coletado', tone: 'success' },
};

const STEP_LABEL: Record<string, string> = {
  responder: 'Resposta', extractor: 'Extração de dados', qualifier: 'Classificação', vision: 'Leitura de arquivo',
};

/** Lê "chave: valor" por linha. */
function parseExtras(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) {
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim();
      if (k && v) out[k] = v;
    }
  }
  return out;
}

export default function Simulator({ agentKey }: { agentKey: string }) {
  const admin = useIsAdmin();
  const [session, setSession] = useState<Session | null>(null);
  const [agentName, setAgentName] = useState('Atendimento');
  const [logo, setLogo] = useState<string | null>(null);
  const [fields, setFields] = useState<RequiredField[]>([]);
  const [docs, setDocs] = useState<RequiredDocument[]>([]);
  const [crmCfg, setCrmCfg] = useState<CrmConfig | null>(null);
  const [testLead, setTestLead] = useState<TestLead | null>(null);
  const [phone, setPhone] = useState('5511999999999');
  const [leadKind, setLeadKind] = useState<LeadKind>('formulario');
  const [nome, setNome] = useState('Maria');
  const [form, setForm] = useState<Record<string, string>>({});
  const [extras, setExtras] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Só no celular: a conversa ocupa a tela e os dados ficam na outra aba. */
  const [view, setView] = useState<'chat' | 'data'>('chat');
  const started = useRef(false);
  const [kicking, setKicking] = useState(false);
  useEffect(() => setKicking(false), [session?.id]);

  const customFields = (): Record<string, unknown> => {
    if (leadKind === 'frio') return {};
    const out: Record<string, unknown> = {};
    if (nome.trim()) out.nome = nome.trim();
    for (const [k, v] of Object.entries(form)) if (v.trim()) out[k] = v.trim();
    return { ...out, ...parseExtras(extras) };
  };

  const run = async (fn: () => Promise<Session>) => {
    setBusy(true);
    setError(null);
    try {
      setSession(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadAgent = () =>
    api.getAgent(agentKey).then((a) => {
      setAgentName(a.kit.agent.name ?? a.kit.kit.name);
      setLogo(agentLogoUrl(a.key, a.kit.kit.logo));
      setTestLead(a.kit.agent.test_lead ?? null);
      if (a.kit.agent.test_lead?.name) setNome(a.kit.agent.test_lead.name);
      if (a.kit.agent.test_lead?.phone) setPhone(a.kit.agent.test_lead.phone);
      // respostas do lead de teste já aparecem preenchidas (chave = pergunta do roteiro)
      const answers = a.kit.agent.test_lead?.form_answers ?? {};
      const keys = new Set(a.kit.agent.required_fields.map((f) => f.key));
      setForm((prev) => Object.keys(prev).length ? prev
        : Object.fromEntries(Object.entries(answers).filter(([k]) => keys.has(k))));
      setExtras((prev) => prev || Object.entries(answers).filter(([k]) => !keys.has(k)).map(([k, v]) => `${k}: ${v}`).join('\n'));
      setFields(a.kit.agent.required_fields);
      setDocs(a.kit.agent.required_documents ?? []);
      setCrmCfg(a.kit.agent.crm ?? null);
    }).catch(() => {});

  // atualizações ao vivo: balões chegam um a um, com "digitando…" entre eles
  useEffect(() => {
    if (!session?.id) return;
    return api.stream(session.id, setSession);
  }, [session?.id]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    run(() => api.create({ agent: agentKey }, phone, {}));
    loadAgent();
    // recarrega nome/roteiro quando o agente for salvo na outra aba
    const onRoute = () => { if (parsePath(location.pathname).tab === 'sim') loadAgent(); };
    // (o simulador é recriado quando o agente aberto muda: key={agentKey} no App)
    window.addEventListener(ROUTE_EVENT, onRoute);
    return () => window.removeEventListener(ROUTE_EVENT, onRoute);
  }, []);

  const optimistic = (m: Session['messages'][number]) =>
    session && setSession({ ...session, messages: [...session.messages, m] });

  // envio não bloqueia: o lead pode escrever no meio da resposta (a resposta chega pelo stream)
  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    // sessões ficam em memória: se o backend reiniciou, a conversa aberta deixou de existir
    setError(msg.startsWith('404') ? 'Esta conversa não existe mais (o servidor reiniciou). Clique em "Nova conversa".' : msg);
  };

  const send = (body: string) => {
    if (!session) return;
    setError(null);
    optimistic({ id: `tmp-${Date.now()}`, role: 'user', type: 'text', body, createdAt: new Date().toISOString() });
    api.send(session.id, body).catch(fail);
  };

  const sendAudio = (audio: Blob) => {
    if (!session) return;
    setError(null);
    optimistic({ id: `tmp-${Date.now()}`, role: 'user', type: 'audio', body: '', createdAt: new Date().toISOString(), mediaPath: null, transcribing: true });
    api.sendAudio(session.id, audio).catch(fail);
  };

  const sendFile = (file: File, caption: string) => {
    if (!session) return;
    setError(null);
    optimistic({
      id: `tmp-${Date.now()}`, role: 'user', type: file.type === 'application/pdf' ? 'document' : file.type.startsWith('video/') ? 'video' : 'image',
      body: caption, createdAt: new Date().toISOString(), fileName: file.name,
    });
    api.sendFile(session.id, file, caption).catch(fail);
  };

  const cf = session?.customFields ?? {};
  const st = session?.state;
  // antes do 1º turno o motor ainda não fixou formKeys: prevê pelo que veio preenchido
  const formKeys = new Set(st?.formKeys ?? fields.filter((f) => filled(cf[f.key])).map((f) => f.key));
  const confirmed = new Set(st?.confirmedKeys ?? []);
  const validatedBy = (key: string) => docs.filter((d) => d.validates?.includes(key) && filled(cf[d.key]));
  const qState = (f: RequiredField): QState => {
    if (!filled(cf[f.key])) return 'missing';
    if (!formKeys.has(f.key)) return 'collected';
    if (confirmed.has(f.key) || validatedBy(f.key).length) return 'confirmed';
    return 'to_confirm';
  };

  const qDone = fields.filter((f) => ['confirmed', 'collected'].includes(qState(f))).length;
  const dDone = docs.filter((d) => filled(cf[d.key])).length;
  const total = fields.length + docs.length;
  const done = qDone + dDone;
  const known = new Set([...fields.map((f) => f.key), ...docs.map((d) => d.key)]);
  const extra = Object.keys(cf).filter((k) => !known.has(k));
  const status = STATUS_LABEL[st?.status ?? ''] ?? { text: st?.status ?? '…', tone: 'neutral' };
  const isFormLead = formKeys.size > 0 || extra.length > 0;
  // conversa ainda vazia: lead frio já vem com a 1ª mensagem escrita; lead de formulário tem "Iniciar"
  const hasForm = Object.keys(cf).length > 0;
  const untouched = !!session && (session.messages?.length ?? 0) === 0 && (st?.turnsCount ?? 0) === 0;
  const kick = () => {
    if (!session) return;
    setKicking(true);
    api.start(session.id).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  const pendingOf = (key: string) => (filled(cf[key]) ? null : st?.pending?.[key] ?? null);

  return (
    <div className="sim" data-view={view}>
      <div className="sim-views seg">
        <button type="button" className={view === 'chat' ? 'on' : ''} aria-pressed={view === 'chat'} onClick={() => setView('chat')}>Conversa</button>
        <button type="button" className={view === 'data' ? 'on' : ''} aria-pressed={view === 'data'} onClick={() => setView('data')}>Lead e roteiro ({done}/{total})</button>
      </div>
      <div className="sim-stage">
        <Phone
          key={session?.id}
          draft={untouched && !hasForm ? testLead?.cold_message || COLD_LEAD_DRAFT : ''}
          startButton={untouched && hasForm ? { label: kicking ? 'Iniciando…' : 'Iniciar', disabled: kicking, onClick: kick } : null}
          contactName={agentName}
          contactLogo={logo}
          messages={session?.messages ?? []}
          typing={session?.typing || false}
          closed={!!session && st?.status !== 'active'}
          documents={docs}
          onSend={send}
          onSendFile={sendFile}
          onSendAudio={sendAudio}
        />
        {error && <div className="alert danger">Erro: {error}</div>}
      </div>

      <div className="sim-side">
        <dl className="readout">
          <div>
            <dt>Situação</dt>
            <dd><span className={`badge ${status.tone}`}>{status.text}</span></dd>
            <dd className="sub">{st?.classification ? humanKey(st.classification) : isFormLead ? 'Lead de formulário' : 'Lead frio'}</dd>
          </div>
          <div>
            <dt>Roteiro</dt>
            <dd>{done} de {total}</dd>
            <dd className="sub">{qDone} perguntas{docs.length ? `, ${dDone} documentos` : ''}</dd>
          </div>
          <div>
            <dt>Turnos</dt>
            <dd>{st?.turnsCount ?? 0}</dd>
          </div>
          {admin && <div className="mint">
            <dt>Custo</dt>
            <dd title={usd(session?.cost?.totals.usd ?? 0)}>{brl(session?.cost?.totals.brl ?? 0)}</dd>
            <dd className="sub">{session?.cost?.items.length ?? 0} chamadas de IA</dd>
          </div>}
        </dl>

        {crmCfg && <KanbanCard cfg={crmCfg} crm={session?.crm} />}

        {session && <FollowupCard session={session} onError={setError} />}

        <section className="card">
          <div className="card-head">
            <div>
              <h2>Novo lead</h2>
              <p>Escolha como o lead chega. Vale a partir de "Nova conversa".</p>
            </div>
          </div>
          <div className="seg">
            <button className={leadKind === 'formulario' ? 'on' : ''} onClick={() => setLeadKind('formulario')}>
              <Zap size={16} /> Veio do formulário
            </button>
            <button className={leadKind === 'frio' ? 'on' : ''} onClick={() => setLeadKind('frio')}>
              <Users size={16} /> Chegou sem dados
            </button>
          </div>
          <p className="seg-hint">
            {leadKind === 'formulario'
              ? 'Mais comum. Já chega com dados principais: a IA confirma e pede os documentos que comprovam.'
              : 'Menos comum. Chega sem nada: a IA faz a pré-qualificação completa.'}
          </p>

          <div className="form-grid">
            <label className="f">
              <span>Telefone (DDD)</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            {leadKind === 'formulario' && (
              <label className="f">
                <span>Nome</span>
                <input value={nome} onChange={(e) => setNome(e.target.value)} />
              </label>
            )}
          </div>

          {leadKind === 'formulario' && (
            <>
              <div className="form-sub">Respostas do formulário (deixe vazio o que o form não pergunta)</div>
              <div className="form-grid">
                {fields.map((f) => (
                  <label key={f.key} className="f">
                    <span title={f.key}>{humanKey(f.key)}</span>
                    <input
                      value={form[f.key] ?? ''}
                      placeholder={f.label.length > 60 ? f.label.slice(0, 57) + '…' : f.label}
                      onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
              <label className="f">
                <span>Outros campos do form (chave: valor, um por linha)</span>
                <textarea rows={2} value={extras} onChange={(e) => setExtras(e.target.value)} placeholder={Object.entries(testLead?.form_answers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n') || 'Pergunta do formulário: resposta'} />
              </label>
            </>
          )}

          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => { setView('chat'); run(() => api.create({ agent: agentKey }, phone, customFields())); }}><Plus size={16} /> Nova conversa</button>
            <button className="btn" disabled={busy || !session} onClick={() => { if (session) { setView('chat'); run(() => api.reset(session.id, customFields())); } }}><RotateCcw size={16} /> Reiniciar</button>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>Roteiro</h2>
            </div>
          </div>
          <div className="progress"><span style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>

          <div className="roteiro-title">Perguntas</div>
          <ul className="checklist">
            {fields.map((f) => {
              const s = qState(f);
              const by = validatedBy(f.key);
              const pend = pendingOf(f.key);
              return (
                <li key={f.key} className={`q-${s}${pend ? ' pend' : ''}`}>
                  {s === 'missing' ? <Circle size={17} /> : s === 'to_confirm' ? <AlertCircle size={17} /> : <CheckCircle2 size={17} />}
                  <div>
                    <span className="li-head">
                      <strong title={f.key}>{humanKey(f.key)}</strong>
                      {pend ? <PendBadge p={pend} item={f} /> : <span className={`badge ${Q_LABEL[s].tone}`}>{Q_LABEL[s].text}</span>}
                    </span>
                    {pend?.detail && <span className="via">"{pend.detail}"</span>}
                    {filled(cf[f.key]) && <span className="value">{String(cf[f.key])}</span>}
                    {by.length > 0 && <span className="via">comprovado por {by.map((d) => d.label).join(', ')}</span>}
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="roteiro-title">Documentos</div>
          <ul className="checklist">
            {docs.map((d) => {
              const ok = filled(cf[d.key]);
              const pend = pendingOf(d.key);
              return (
                <li key={d.key} className={ok ? 'q-collected' : pend ? 'pend' : ''}>
                  {ok ? <FileCheck2 size={17} /> : <FileClock size={17} />}
                  <div>
                    <span className="li-head">
                      <strong title={d.key}>{humanKey(d.key)}</strong>
                      {pend ? <PendBadge p={pend} item={d} /> : <span className={`badge ${ok ? 'success' : 'neutral'}`}>{ok ? 'recebido' : 'falta'}</span>}
                    </span>
                    {pend?.detail && <span className="via">"{pend.detail}"</span>}
                    <span className="value">{ok ? String(cf[d.key]) : d.label}</span>
                    {!ok && d.validates?.length ? <span className="via">comprova: {d.validates.map(humanKey).join(', ')}</span> : null}
                  </div>
                </li>
              );
            })}
            {docs.length === 0 && <li className="empty-li"><FileText size={17} /> Nenhum documento no roteiro.</li>}
          </ul>

          {extra.length > 0 && (
            <>
              <div className="roteiro-title">Outros dados do formulário</div>
              <ul className="checklist">
                {extra.map((k) => (
                  <li key={k} className="q-collected extra">
                    <CheckCircle2 size={17} />
                    <div><strong title={k}>{humanKey(k)}</strong><span className="value">{String(cf[k])}</span></div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        {admin && session?.cost && <CostPanel cost={session.cost} />}

        <section className="card">
          <div className="card-head">
            <div>
              <h2>O que a IA recebeu</h2>
              <p>Instruções enviadas em cada passo da última resposta.</p>
            </div>
          </div>
          {session?.logs.length ? (
            <div className="logs">
              {session.logs.map((l, i) => (
                <details key={i}>
                  <summary>
                    <span className="log-step">{STEP_LABEL[l.step] ?? l.step}</span>
                    {l.model && <span className="log-model">{l.model}</span>}
                  </summary>
                  <pre>{l.systemPrompt}</pre>
                </details>
              ))}
            </div>
          ) : <p className="empty">Nenhuma chamada ainda. Mande uma mensagem.</p>}
        </section>

        <details className="card raw">
          <summary>Dados técnicos da conversa</summary>
          <pre>{JSON.stringify({ state: session?.state, customFields: session?.customFields }, null, 2)}</pre>
        </details>
      </div>
    </div>
  );
}

function PendBadge({ p, item }: { p: { status: PendingStatus; count: number }; item?: PendItem }) {
  const b = PENDING_BADGE[p.status];
  const released = isReleased(item, p);
  return (
    <span className={`badge ${b.tone}`} title={released ? 'Não trava mais o roteiro: vai como pendência para a equipe' : `${p.count}x`}>
      {b.text}{p.count > 1 ? ` (${p.count}x)` : ''}{released ? ', liberado' : ''}
    </span>
  );
}

/** Próximo follow-up por inatividade + "pular espera" para testar sem aguardar os minutos. */
function FollowupCard({ session, onError }: { session: Session; onError: (msg: string) => void }) {
  const next = session.followupNext;
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!next) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [next?.at]);
  if (!next && !session.state.followupDone) return null;
  const left = next ? Math.max(0, next.at - Date.now()) : 0;
  const fmt = (ms: number) => {
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${Math.floor(s / 3600)}h${String(Math.round((s % 3600) / 60)).padStart(2, '0')}`;
    return `${Math.round(s / 86400)} dia(s)`;
  };
  const skip = async () => {
    setBusy(true);
    try { await api.followupNow(session.id); } catch (e) { onError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Follow-up</h2>
          <p>Se o lead não responder, a IA chama de novo.</p>
        </div>
      </div>
      {next ? (
        <div className="fu-next">
          <span className="badge neutral">{next.label}</span>
          <span>{next.step ? `${next.step}ª de ${next.total} mensagens` : 'espera final (marca "parou de responder")'} em <strong>{fmt(left)}</strong></span>
          <button className="btn small" onClick={skip} disabled={busy}>{busy ? 'Enviando…' : 'Pular espera'}</button>
        </div>
      ) : (
        <p className="muted">Sequência esgotada sem resposta{session.state.followupStage ? ` (parou em ${session.state.followupStage})` : ''}.</p>
      )}
    </section>
  );
}

/** Onde o card da lead estaria no kanban do CRM (simulado). */
function KanbanCard({ cfg, crm }: { cfg: CrmConfig; crm?: Session['crm'] }) {
  const stage = cfg.stages.find((x) => x.id === crm?.stageId);
  const label = (id: string) => cfg.labels.find((l) => l.id === id);
  const time = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return (
    <section className="card kanban-card">
      <div className="card-head" style={{ marginBottom: 0 }}>
        <div>
          <h2>Etapa no CRM</h2>
          <p>Onde o card deste lead estaria no funil.</p>
        </div>
      </div>
      <span className={`kanban-stage${stage ? '' : ' none'}`}>{stage ? stage.name : 'Ainda não movido'}</span>
      <div className="kanban-labels">
        {(crm?.labels ?? []).map((id) => {
          const l = label(id);
          return (
            <span key={id} className="crm-tag add" style={{ textDecoration: 'none' }}>
              <span className="crm-dot" style={{ background: l?.color ?? '#9ca3af' }} />{l?.name ?? id}
            </span>
          );
        })}
        {!crm?.labels.length && <small className="muted" style={{ margin: 0 }}>Sem etiquetas.</small>}
      </div>
      {!!crm?.history.length && (
        <details>
          <summary className="muted" style={{ margin: 0, cursor: 'pointer' }}>Histórico ({crm.history.length})</summary>
          <ul className="kanban-history">
            {crm.history.map((h, i) => (
              <li key={i}>
                {time(h.at)}{' '}
                {h.stageId && <>foi para <b>{cfg.stages.find((x) => x.id === h.stageId)?.name ?? h.stageId}</b></>}
                {h.add?.map((id) => <span key={id}> +{label(id)?.name ?? id}</span>)}
                {h.remove?.map((id) => <span key={id}> −{label(id)?.name ?? id}</span>)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
