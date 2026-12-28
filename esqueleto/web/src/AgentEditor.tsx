import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import ReceptionEditor, { emptyReception, Slot } from './ReceptionEditor';
import ExplanationEditor, { emptyExplanation } from './ExplanationEditor';
import GuardrailsEditor, { emptyGuardrails } from './GuardrailsEditor';
import CrmEditor, { emptyCrm } from './CrmEditor';
import LogoField from './LogoField';
import PublicLinkCard from './PublicLinkCard';
import IntegrationEditor from './IntegrationEditor';
import type { AiUse, IntegrationPart } from './IntegrationCard';
import { AiHealthCard } from './LiveReport';
import { useIsAdmin } from './user';
import { unsaved } from './ui';
import { Link, goTo, pathTo } from './route';
import {
  api, type AgentConfig, type PublicLink, type Reception, type ReceptionMessage, type ClassificationLabel, type DocumentFileType, type FollowUpStep, type KitFile, type Product, type ProductCatalog, type TestLeadKind, type RequiredDocument, type Rule, type RuleOperator, type WhatsAppTemplate,
} from './api';

type Section = 'geral' | 'conduta' | 'crm' | 'integracao' | 'recepcao' | 'explicacao' | 'prompt' | 'mensagens' | 'perguntas' | 'documentos' | 'classificacao' | 'faq' | 'produtos' | 'followup' | 'publico' | 'json';

/** Seções na ordem das etapas da conversa; `group` vira um subtítulo no menu. */
const SECTIONS: { id: Section; label: string; group?: string }[] = [
  { id: 'geral', label: 'Geral', group: 'Agente' },
  { id: 'prompt', label: 'Instruções da IA' },
  { id: 'conduta', label: 'Conduta e limites' },
  { id: 'faq', label: 'FAQ' },
  { id: 'produtos', label: 'Produtos' },
  { id: 'recepcao', label: '1. Recepção', group: 'Etapas da conversa' },
  { id: 'perguntas', label: '2. Perguntas' },
  { id: 'explicacao', label: '3. Explicação' },
  { id: 'documentos', label: '4. Documentos' },
  { id: 'classificacao', label: '5. Classificação' },
  { id: 'mensagens', label: '6. Encerramento' },
  { id: 'followup', label: 'Follow-up (inatividade)' },
  { id: 'crm', label: 'Etapas do CRM', group: 'CRM' },
  { id: 'publico', label: 'Link público e teste', group: 'Teste' },
  { id: 'json', label: 'Arquivo completo (JSON)', group: 'Avançado' },
];

/** As mesmas seções por grupo, para o seletor do celular. */
const SECTION_GROUPS = SECTIONS.reduce<{ name: string; items: typeof SECTIONS }[]>((out, s) => {
  if (s.group) out.push({ name: s.group, items: [] });
  out[out.length - 1].items.push(s);
  return out;
}, []);

const OPERATORS: { op: RuleOperator; label: string; value: 'none' | 'number' | 'list' | 'between' }[] = [
  { op: 'present', label: 'está preenchido', value: 'none' },
  { op: 'contains_any', label: 'contém algum de', value: 'list' },
  { op: 'not_contains_any', label: 'não contém nenhum de', value: 'list' },
  { op: 'gte_months', label: '≥ N meses (duração)', value: 'number' },
  { op: 'lt_months', label: '< N meses (duração)', value: 'number' },
  { op: 'months_since_gte', label: 'há ≥ N meses (data)', value: 'number' },
  { op: 'months_since_lt', label: 'há < N meses (data)', value: 'number' },
  { op: 'months_to_field_gte', label: '≥ N meses até a data de…', value: 'between' },
  { op: 'months_to_field_lt', label: '< N meses até a data de…', value: 'between' },
];

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** Kit no formato antigo → recepção equivalente (para abrir no editor). */
function legacyReception(a: KitFile['agent']): Reception {
  const r = emptyReception();
  const greet: ReceptionMessage[] = a.greeting_example ? [{ kind: 'text', text: a.greeting_example }] : [];
  r.volume.messages = [...greet, ...(a.consent_message ? [{ kind: 'text' as const, text: a.consent_message }] : [])];
  r.form.messages = greet;
  return r;
}

// ---------- campos genéricos ----------

function Text({ label, value, onChange, placeholder, hint }: {
  label: string; value: string | null | undefined; onChange: (v: string) => void; placeholder?: string; hint?: string;
}) {
  return (
    <label className="f">
      <span>{label}</span>
      <input value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hint && <small>{hint}</small>}
    </label>
  );
}

// ---------- Modelos de IA (provedor sai do nome do modelo; ver providers/endpoints.ts no backend) ----------

type AiProvider = 'together' | 'google';
const providerOf = (model: string): AiProvider => (/^(models\/)?gemini-/i.test(model.trim()) ? 'google' : 'together');
const AI_KEY_ENV: Record<AiProvider, string> = { together: 'TOGETHER_API_KEY', google: 'GEMINI_API_KEY' };
/** Sugestões do mais barato ao mais caro (US$ por 1M tokens, entrada / saída; conferido em 23/12/2026). */
const GEMINI_MODELS: [id: string, note: string][] = [
  ['gemini-3.5-flash-lite', 'US$ 0,30 / 2,50 · recomendado, mais barato para áudio'],
  ['gemini-3.1-flash-lite', 'US$ 0,25 / 1,50 · o Google desliga em 07/05/2027'],
  ['gemini-3.8-flash', 'US$ 0,75 / 3,75 · dobra em 01/01/2027'],
  ['gemini-helium', 'US$ 1,50 / 7,50'],
  ['gemini-4-hydrogen', 'US$ 1,50 / 7,50'],
  ['gemini-4-neon', 'US$ 3,00 / 15,00'],
];
/** Mais barato sem data para sair do ar; lê imagem, PDF e áudio. */
const GEMINI_CHEAP = 'gemini-3.5-flash-lite';
const GOOGLE_DEFAULT = {
  responder: GEMINI_CHEAP, extractor: GEMINI_CHEAP, qualifier: GEMINI_CHEAP, vision: GEMINI_CHEAP, transcription: GEMINI_CHEAP,
};
const MODEL_ROLES = [
  ['responder', 'Resposta', 'Escreve as mensagens para o lead.'],
  ['extractor', 'Extração de dados', 'Anota o que o lead respondeu.'],
  ['qualifier', 'Classificação', 'Decide se o lead se qualifica.'],
  ['vision', 'Leitura de foto e PDF', 'Precisa ser um modelo que lê imagem.'],
  ['transcription', 'Transcrição de áudio', 'Vazio = Whisper no Together.'],
] as const;

function missingAiKeys(a: { model?: string; models?: Partial<Record<string, string>> }, keys: Record<AiProvider, boolean>): string[] {
  const used = MODEL_ROLES.map(([r]) => a.models?.[r] || (r === 'transcription' ? '' : a.model ?? ''));
  return (['together', 'google'] as const).filter((p) => !keys[p] && used.some((m) => providerOf(m) === p)).map((p) => AI_KEY_ENV[p]);
}

const TOGETHER_FLASH = 'deepseek-ai/DeepSeek-V4.1-Flash';
const TOGETHER_VISION = 'nvidia/NVIDIA-Nemotron-3.5-Super-VL';
type AiModels = { provider: string; model?: string; models?: Partial<Record<(typeof MODEL_ROLES)[number][0], string>> };
const ALL_MODELS: Record<AiProvider, AiModels> = {
  google: { provider: 'google', model: GOOGLE_DEFAULT.responder, models: GOOGLE_DEFAULT },
  together: {
    provider: 'together', model: TOGETHER_FLASH,
    models: { responder: TOGETHER_FLASH, extractor: TOGETHER_FLASH, qualifier: TOGETHER_FLASH, vision: TOGETHER_VISION, transcription: '' },
  },
};

/** Troca o provedor de todas as funções de uma vez (resposta, extração, classificação, imagem e áudio). */
function ProviderForAll({ provider, model, models, keys, onChange }: AiModels & { keys: Record<AiProvider, boolean>; onChange: (v: AiModels) => void }) {
  const used = new Set(MODEL_ROLES.map(([r]) => providerOf(models?.[r] || (r === 'transcription' ? '' : model ?? ''))));
  const current = used.size > 1 ? 'mixed' : [...used][0];
  const last = useRef<Partial<Record<string, AiModels>>>({}); // volta aos modelos de antes ao desfazer a troca
  return (
    <label className="f">
      <span>Provedor da IA</span>
      <select value={current} onChange={(e) => {
        const next = e.target.value as AiProvider;
        last.current[current] = { provider, model, models };
        onChange(last.current[next] ?? ALL_MODELS[next]);
      }}>
        <option value="together">Together em tudo</option>
        <option value="google">Google AI Studio em tudo (responder, ler imagem e transcrever áudio)</option>
        {(current === 'mixed' || last.current.mixed) && <option value="mixed">Misturado (por função)</option>}
      </select>
      {current !== 'together' && !keys.google && <small>⚠️ GEMINI_API_KEY não definida no servidor: defina antes de salvar, senão a IA não responde.</small>}
    </label>
  );
}

function ModelPicker({ label, hint, value, inherited, suggest, togetherModel = TOGETHER_FLASH, keys, onChange }: {
  label: string; hint: string; value: string | undefined; inherited?: string; suggest: string; togetherModel?: string;
  keys: Record<AiProvider, boolean>; onChange: (v: string) => void;
}) {
  const provider = providerOf(value || inherited || '');
  const last = useRef<Partial<Record<AiProvider, string>>>({}); // volta ao modelo anterior ao trocar de provedor e desistir
  const list = useId();
  return (
    <div className="f">
      <span>{label}</span>
      <div className="model-pick">
        <select aria-label={`${label}: provedor`} value={provider} onChange={(e) => {
          const next = e.target.value as AiProvider;
          last.current[provider] = value ?? '';
          const inherits = !!inherited && providerOf(inherited) === next; // vazio já cai no provedor escolhido
          onChange(last.current[next] || (next === 'google' ? suggest : inherits || !inherited ? '' : togetherModel));
        }}>
          <option value="together">Together</option>
          <option value="google">Google AI Studio</option>
        </select>
        <input aria-label={`${label}: modelo`} value={value ?? ''} placeholder={inherited || 'padrão'} list={provider === 'google' ? list : undefined} onChange={(e) => onChange(e.target.value)} />
        <datalist id={list}>{GEMINI_MODELS.map(([m, note]) => <option key={m} value={m}>{note}</option>)}</datalist>
      </div>
      <small>{hint}{!keys[provider] && ` ⚠️ ${AI_KEY_ENV[provider]} não definida no servidor.`}</small>
    </div>
  );
}

function Area({ label, value, onChange, rows = 3, hint, mono }: {
  label: string; value: string | null | undefined; onChange: (v: string) => void; rows?: number; hint?: string; mono?: boolean;
}) {
  return (
    <label className="f">
      <span>{label}</span>
      <textarea className={mono ? 'mono' : ''} rows={rows} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** "Pergunta: resposta" por linha. Rascunho local; só converte ao sair do campo (não come linha incompleta). */
function FormAnswers({ value, onChange }: { value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const toText = (v: Record<string, string>) => Object.entries(v).map(([q, r]) => `${q}: ${r}`).join('\n');
  const [draft, setDraft] = useState(() => toText(value));
  const commit = () => {
    const out: Record<string, string> = {};
    for (const line of draft.split('\n')) {
      const i = line.indexOf(':');
      if (i > 0 && line.slice(0, i).trim()) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    onChange(out);
    setDraft(toText(out));
  };
  return (
    <label className="f">
      <span>Respostas do formulário de exemplo (pergunta: resposta, uma por linha)</span>
      <textarea rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} placeholder="Qual o seu interesse?: Quero um orçamento" />
      <small>No link público, o lead "Veio do formulário" chega com estas respostas (mais o nome digitado).</small>
    </label>
  );
}

function Num({ label, value, onChange, hint }: {
  label: string; value: number | null | undefined; onChange: (v: number | null) => void; hint?: string;
}) {
  return (
    <label className="f f-num">
      <span>{label}</span>
      <input type="number" value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** Templates da Meta do agente (para o seletor "fora da janela de 24h" de cada passo de follow-up). */
const TemplatesCtx = createContext<WhatsAppTemplate[]>([]);

/** Sequência de follow-up (até 3 mensagens com intervalo). Vazia = usa a padrão do agente. */
function FollowupSteps({ steps, onChange, emptyHint }: {
  steps: FollowUpStep[] | null | undefined; onChange: (v: FollowUpStep[] | null) => void; emptyHint?: string;
}) {
  const list = steps ?? [];
  const templates = useContext(TemplatesCtx).filter((t) => t.name);
  const set = (next: FollowUpStep[]) => onChange(next.length ? next.map((x, j) => ({ ...x, step: j + 1 })) : null);
  return (
    <div className="fu-steps">
      {!list.length && emptyHint && <small className="muted">{emptyHint}</small>}
      {list.map((s, i) => {
        const upd = (patch: Partial<FollowUpStep>) => set(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <div key={i} className="fu-step">
            <div className="fu-step-head">
              <strong>{i + 1}ª mensagem</strong>
              <label className="f f-num fu-delay">
                <span>{i === 0 ? 'depois de (min) sem resposta' : 'depois da anterior (min)'}</span>
                <input type="number" min={0} value={s.delay_minutes} onChange={(e) => upd({ delay_minutes: Math.max(0, Number(e.target.value) || 0) })} />
              </label>
              <label className="f f-check">
                <input type="checkbox" checked={s.is_active} onChange={(e) => upd({ is_active: e.target.checked })} /> ativa
              </label>
              <button className="icon-btn" aria-label="Remover mensagem" onClick={() => set(list.filter((_, j) => j !== i))}>×</button>
            </div>
            <textarea rows={2} value={s.message} placeholder="Ex: Oi, {nome}! Conseguiu ver a data de saída? 😊" onChange={(e) => upd({ message: e.target.value })} />
            {templates.length > 0 && (
              <label className="f fu-tpl">
                <span>Fora da janela de 24h do WhatsApp, enviar o template</span>
                <select value={s.template_id ?? ''} onChange={(e) => upd({ template_id: e.target.value || null })}>
                  <option value="">— nenhum (o passo é pulado) —</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            )}
          </div>
        );
      })}
      {list.length < 3 && (
        <button className="btn small add" onClick={() => set([...list, { step: list.length + 1, delay_minutes: [15, 180, 1440][list.length] ?? 60, message: '', is_active: true }])}>
          + Mensagem de follow-up
        </button>
      )}
    </div>
  );
}

function Card({ title, onRemove, onUp, onDown, children }: {
  title: ReactNode; onRemove: () => void; onUp?: () => void; onDown?: () => void; children: ReactNode;
}) {
  return (
    <div className="item">
      <div className="item-head">
        <strong>{title}</strong>
        <div className="item-tools">
          {onUp && <button type="button" title="Subir" onClick={onUp}>↑</button>}
          {onDown && <button type="button" title="Descer" onClick={onDown}>↓</button>}
          <button type="button" className="danger" title="Remover" onClick={onRemove}>✕</button>
        </div>
      </div>
      {children}
    </div>
  );
}

function move<T>(arr: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (j < 0 || j >= arr.length) return arr;
  const out = [...arr];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// ---------- editor de regra ----------

function RuleRow({ rule, fields, onChange, onRemove }: {
  rule: Rule; fields: string[]; onChange: (r: Rule) => void; onRemove: () => void;
}) {
  const meta = OPERATORS.find((o) => o.op === rule.operator) ?? OPERATORS[0];
  const listValue = Array.isArray(rule.value) ? (rule.value as string[]).join(', ') : '';
  return (
    <div className="rule">
      <select value={rule.field} onChange={(e) => onChange({ ...rule, field: e.target.value })}>
        {!fields.includes(rule.field) && <option value={rule.field}>{rule.field || '(campo)'}</option>}
        {fields.map((f) => <option key={f} value={f}>{f}</option>)}
      </select>
      <select
        value={rule.operator}
        onChange={(e) => {
          const op = e.target.value as RuleOperator;
          const kind = OPERATORS.find((o) => o.op === op)!.value;
          const value = kind === 'none' ? undefined : kind === 'number' || kind === 'between' ? (typeof rule.value === 'number' ? rule.value : 0) : (Array.isArray(rule.value) ? rule.value : []);
          onChange({ field: rule.field, operator: op, ...(value === undefined ? {} : { value }), ...(kind === 'between' ? { to_field: rule.to_field ?? '' } : {}) });
        }}
      >
        {OPERATORS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
      </select>
      {(meta.value === 'number' || meta.value === 'between') && (
        <input type="number" value={typeof rule.value === 'number' ? rule.value : ''} onChange={(e) => onChange({ ...rule, value: Number(e.target.value) })} />
      )}
      {meta.value === 'between' && (
        <select value={rule.to_field ?? ''} onChange={(e) => onChange({ ...rule, to_field: e.target.value })} title="Até a data deste campo">
          <option value="">(até o campo)</option>
          {fields.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
      )}
      {meta.value === 'list' && (
        <input
          placeholder="termo1, termo2"
          defaultValue={listValue}
          onBlur={(e) => onChange({ ...rule, value: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
        />
      )}
      <button type="button" className="danger" onClick={onRemove}>✕</button>
    </div>
  );
}

// ---------- tela ----------

/** Abas da tela Integrações; a aberta fica no endereço (…/integracoes/bitrix). */
const PARTS: { id: IntegrationPart; label: string }[] = [
  { id: 'geral', label: 'Visão geral' },
  { id: 'falefacil', label: 'Fale Fácil' },
  { id: 'bitrix', label: 'Bitrix' },
  { id: 'sendgreen', label: 'Sendgreen' },
  { id: 'ia', label: 'Provedores de IA' },
  { id: 'conversas', label: 'Conversas do dia' },
];

/** Edita o agente. `view`: a tela Configuração ou a tela Integrações (mesmo salvar, partes diferentes do agente). `sub`: seção ou aba que está no endereço. */
export default function AgentEditor({ agentKey, sub, onSaved, view = 'config' }: { agentKey: string; sub: string; onSaved?: () => void; view?: 'config' | 'integrations' }) {
  const integrations = view === 'integrations';
  const admin = useIsAdmin();
  const [loaded, setLoaded] = useState<AgentConfig | null>(null);
  const [link, setLink] = useState<PublicLink>({ enabled: false, token: null });
  const [kit, setKit] = useState<KitFile | null>(null);
  const [prompt, setPrompt] = useState('');
  const section: Section = integrations ? 'integracao' : SECTIONS.find((s) => s.id === sub)?.id ?? 'geral';
  const part: IntegrationPart = PARTS.find((p) => p.id === sub && (p.id !== 'ia' || admin))?.id ?? 'geral';
  const sectionPath = (id: Section) => pathTo('agent', agentKey, id === 'geral' ? '' : id);
  const partPath = (id: IntegrationPart) => pathTo('integrations', agentKey, id === 'geral' ? '' : id);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  const load = (cfg: AgentConfig) => {
    setLoaded(cfg);
    setLink(cfg.publicLink);
    setKit(clone(cfg.kit));
    setPrompt(cfg.system_prompt);
  };

  useEffect(() => {
    api.getAgent(agentKey).then(load).catch((e) => setMsg({ ok: false, text: String(e.message ?? e) }));
  }, [agentKey]);

  useEffect(() => {
    if (section === 'json' && kit) {
      setJsonDraft(JSON.stringify(kit, null, 2));
      setJsonError(null);
    }
  }, [section, !!kit]);

  const dirty = useMemo(
    () => !!loaded && !!kit && (JSON.stringify(loaded.kit) !== JSON.stringify(kit) || loaded.system_prompt !== prompt),
    [loaded, kit, prompt],
  );

  useEffect(() => {
    unsaved.current = dirty;
    return () => { unsaved.current = false; };
  }, [dirty]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!kit || !loaded) {
    return <div className="editor-loading">{msg ? `Erro: ${msg.text}` : 'Carregando agente…'}</div>;
  }

  const a = kit.agent;
  const k = kit.kit;
  const setAgent = (patch: Partial<KitFile['agent']>) => setKit({ ...kit, agent: { ...a, ...patch } });
  const setKitInfo = (patch: Partial<KitFile['kit']>) => setKit({ ...kit, kit: { ...k, ...patch } });
  const fieldKeys = a.required_fields.map((f) => f.key).filter(Boolean);
  const docs = a.required_documents ?? [];
  const roleModels = MODEL_ROLES.map(([role, label]) => ({ label, model: a.models?.[role] || (role === 'transcription' ? '' : a.model ?? '') }));
  const ai: AiUse[] = !admin ? [] : ([['together', 'Together'], ['google', 'Google AI Studio']] as const).map(([id, name]) => {
    const mine = roleModels.filter((r) => providerOf(r.model) === id);
    return { id, name, hasKey: loaded.aiKeys[id], roles: mine.map((r) => r.label), models: mine.map((r) => r.model) };
  });

  const save = async () => {
    let toSave = kit;
    if (section === 'json') {
      try {
        toSave = JSON.parse(jsonDraft);
      } catch (e) {
        setJsonError((e as Error).message);
        return;
      }
    }
    setSaving(true);
    setMsg(null);
    try {
      const cfg = await api.saveAgent(agentKey, toSave, prompt);
      load(cfg);
      onSaved?.();
      if (section === 'json') setJsonDraft(JSON.stringify(cfg.kit, null, 2));
      setMsg({ ok: true, text: 'Salvo. Vale para as próximas mensagens do simulador e do link público.' });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    load(loaded);
    if (section === 'json') setJsonDraft(JSON.stringify(loaded.kit, null, 2));
    setMsg(null);
  };

  const setLabel = (i: number, patch: Partial<ClassificationLabel>) => {
    const labels = [...a.classification_labels];
    labels[i] = { ...labels[i], ...patch };
    setAgent({ classification_labels: labels });
  };

  return (
    <div className={`editor${integrations ? ' solo' : ''}`}>
      {integrations && (
        <nav className="tabs" aria-label="Integrações">
          {PARTS.filter((p) => p.id !== 'ia' || admin).map((p) => (
            <Link key={p.id} to={partPath(p.id)} className={part === p.id ? 'on' : ''} aria-current={part === p.id ? 'page' : undefined}
              ref={part === p.id ? (el) => el?.scrollIntoView({ inline: 'nearest', block: 'nearest' }) : undefined}>{p.label}</Link>
          ))}
        </nav>
      )}
      {!integrations && <aside className="editor-nav">
        <select className="section-pick" aria-label="Seção da configuração" value={section} onChange={(e) => { void goTo(sectionPath(e.target.value as Section)); window.scrollTo(0, 0); }}>
          {SECTION_GROUPS.map((g) => <optgroup key={g.name} label={g.name}>{g.items.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</optgroup>)}
        </select>
        {SECTIONS.map((s) => (
          <div key={s.id} className="nav-entry">
            {s.group && <div className="nav-group">{s.group}</div>}
            <Link to={sectionPath(s.id)} className={section === s.id ? 'on' : ''} aria-current={section === s.id ? 'page' : undefined}>{s.label}</Link>
          </div>
        ))}
        {admin && missingAiKeys(a, loaded.aiKeys).map((k) => <div key={k} className="warn">{k} não definida no servidor. As funções da IA que usam esse provedor não vão responder.</div>)}
      </aside>}

      <TemplatesCtx.Provider value={a.templates ?? []}>
      <section className="editor-main">
        <div className="editor-bar">
          <span>{dirty ? 'Alterações não salvas' : 'Tudo salvo'}</span>
          {msg && <span className={msg.ok ? 'ok' : 'err'}>{msg.text}</span>}
          <div className="spacer" />
          <button className="btn" disabled={!dirty || saving} onClick={discard}>Descartar</button>
          <button className="btn primary" disabled={(!dirty && section !== 'json') || saving} onClick={save}>{saving ? 'Salvando…' : 'Salvar'}</button>
        </div>

        <div className="editor-body">
          {section === 'geral' && (
            <>
              <h2>Geral</h2>
              <LogoField agentKey={agentKey} name={a.name} logo={k.logo} onChange={(logo) => setKit((cur) => cur && { ...cur, kit: { ...cur.kit, logo } })} />
              <div className="grid2">
                <Text label="Nome do agente" value={a.name} onChange={(v) => setAgent({ name: v })} />
                <Text label="Empresa ou projeto" value={k.name} onChange={(v) => setKitInfo({ name: v })} />
                <Text label="Segmento" value={k.category} placeholder="Ex: previdenciário, odontologia, imobiliária" onChange={(v) => setKitInfo({ category: v || undefined })} />
              </div>
              <label className="f-check">
                <input type="checkbox" checked={!!kit.template} onChange={(e) => setKit({ ...kit, template: e.target.checked })} />
                Usar como modelo para criar outros agentes
              </label>
              <Area label="Informações da empresa" rows={10} value={k.company_info} onChange={(v) => setKitInfo({ company_info: v })} hint="A IA consulta isto para responder. Honorários, prazos, prova social etc." />
              <h2>Limites</h2>
              <div className="grid3">
                <Num label="Máximo de turnos" value={a.max_turns} onChange={(v) => setAgent({ max_turns: v ?? 20 })} hint="Passou disso, vai para a equipe" />
                <Num label="Espera antes de responder (s)" value={a.debounce_seconds} onChange={(v) => setAgent({ debounce_seconds: v ?? 8 })} hint="Junta mensagens seguidas do lead. No simulador é sempre 1,5s" />
              </div>
              <h2>Ritmo das mensagens</h2>
              <p className="muted">A IA quebra a resposta em até 3 balões. Antes de cada um aparece "digitando…" por um tempo proporcional ao texto. Se o lead escrever no meio, os balões restantes são descartados e a IA responde de novo.</p>
              {(() => {
                const bd = a.bubble_delay ?? { min_seconds: 2, max_seconds: 6, chars_per_second: 20 };
                const set = (patch: Partial<typeof bd>) => setAgent({ bubble_delay: { ...bd, ...patch } });
                return (
                  <div className="grid3">
                    <Num label="Pausa mínima (s)" value={bd.min_seconds} onChange={(v) => set({ min_seconds: v ?? 0 })} />
                    <Num label="Pausa máxima (s)" value={bd.max_seconds} onChange={(v) => set({ max_seconds: v ?? 0 })} />
                    <Num label="Velocidade (caracteres/s)" value={bd.chars_per_second} onChange={(v) => set({ chars_per_second: v ?? 20 })} hint="Maior = digita mais rápido" />
                  </div>
                );
              })()}
              <label className="f-check">
                <input type="checkbox" checked={!!a.no_emojis} onChange={(e) => setAgent({ no_emojis: e.target.checked })} />
                Não usar emojis (vale para a IA e para os textos prontos, inclusive follow-up)
              </label>
              <Area
                label="Palavras que chamam a equipe (uma por linha)"
                rows={6}
                value={a.handoff_keywords.join('\n')}
                onChange={(v) => setAgent({ handoff_keywords: v.split('\n').map((s) => s.trim()).filter(Boolean) })}
                hint="Se o lead escrever qualquer uma, passa direto para humano."
              />
            </>
          )}

          {section === 'publico' && (
            <>
              <h2>Link público</h2>
              <PublicLinkCard agentKey={agentKey} link={link} onChange={setLink} />
              <h2>Lead de teste</h2>
              <p className="muted">O que o simulador e a página do link público usam para começar uma conversa de teste.</p>
              <div className="f">
                <span>Tipos de lead no link público</span>
                <div className="chips">
                  {([['form', 'Veio do formulário'], ['frio', 'Chegou sem dados']] as const).map(([k, label]) => {
                    const cur: TestLeadKind[] = a.test_lead?.lead_kinds?.length ? a.test_lead.lead_kinds : ['form', 'frio'];
                    const on = cur.includes(k);
                    const toggle = () => {
                      const next = on ? cur.filter((x) => x !== k) : [...cur, k];
                      if (!next.length) return; // pelo menos um
                      setAgent({ test_lead: { ...a.test_lead, lead_kinds: next.length === 2 ? null : next } });
                    };
                    return (
                      <label key={k} className={`chip${on ? ' on' : ''}`}><input type="checkbox" checked={on} onChange={toggle} /> {label}</label>
                    );
                  })}
                </div>
                <small>Só um marcado: a página não mostra a escolha e já abre nesse tipo.</small>
              </div>
              <Text
                label="Primeira mensagem do lead frio"
                value={a.test_lead?.cold_message}
                placeholder="Olá, gostaria de mais informações"
                onChange={(v) => setAgent({ test_lead: { ...a.test_lead, cold_message: v } })}
                hint="Já vem escrita no celular quando o lead chega sem dados."
              />
              <FormAnswers
                value={a.test_lead?.form_answers ?? {}}
                onChange={(form_answers) => setAgent({ test_lead: { ...a.test_lead, form_answers } })}
              />
            </>
          )}

          {section === 'prompt' && (
            <>
              <h2>Instruções da IA</h2>
              <p className="muted">Quem a IA é, como fala e o que pode ou não dizer.</p>
              <textarea className="mono prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} spellCheck={false} />
            </>
          )}

          {section === 'recepcao' && (
            <>
              <ReceptionEditor
                value={a.reception ?? legacyReception(a)}
                onChange={(reception) => {
                  // ao editar, migra do formato antigo (greeting_example/consent_message) para reception
                  const { greeting_example: _g, consent_message: _c, ...rest } = a;
                  setKit({ ...kit, agent: { ...rest, reception } });
                }}
              />
              <h2>Confirmação dos dados do formulário</h2>
              <p className="muted">
                Lead de formulário: logo depois da recepção sai uma mensagem pronta com os dados que ela preencheu, um por linha
                (pergunta em negrito, resposta normal), e a IA espera ela confirmar ou corrigir. Desligado: a IA escreve a confirmação.
              </p>
              <label className="f f-check">
                <input
                  type="checkbox"
                  checked={!!a.form_confirmation?.enabled}
                  onChange={(e) => setAgent({ form_confirmation: { ...a.form_confirmation, enabled: e.target.checked } })}
                /> Enviar a confirmação em lista (mensagem pronta)
              </label>
              {a.form_confirmation?.enabled && (
                <>
                  <Text
                    label="Texto antes da lista"
                    value={a.form_confirmation?.intro}
                    placeholder="{nome}, pode confirmar se os dados estão corretos?"
                    onChange={(v) => setAgent({ form_confirmation: { ...a.form_confirmation!, intro: v || null } })}
                    hint="{nome} = primeiro nome. Os rótulos das perguntas do roteiro se ajustam em Perguntas (Rótulo na confirmação)."
                  />
                  <Text
                    label="Texto depois da lista (opcional)"
                    value={a.form_confirmation?.outro}
                    placeholder="Ex: Se algo estiver errado, é só me falar 😊"
                    onChange={(v) => setAgent({ form_confirmation: { ...a.form_confirmation!, outro: v || null } })}
                  />
                </>
              )}
            </>
          )}

          {section === 'integracao' && part === 'ia' && (
            <>
              <h2>Situação dos provedores</h2>
              {ai.filter((p) => !p.hasKey).map((p) => <p key={p.id} className="muted">{p.name}: chave {AI_KEY_ENV[p.id]} não definida no servidor.</p>)}
              <AiHealthCard agentKey={agentKey} />
              <h2>Modelos de IA</h2>
              <ProviderForAll provider={a.provider} model={a.model} models={a.models} keys={loaded.aiKeys} onChange={setAgent} />
              <p className="muted">Se quiser misturar, troque só a função desejada. Depois de salvar, teste aqui em cima se todos respondem.</p>
              <div className="grid2">
                <ModelPicker label="Modelo padrão" hint="Usado na função que estiver vazia." value={a.model} suggest={GOOGLE_DEFAULT.responder} keys={loaded.aiKeys} onChange={(v) => setAgent({ model: v || undefined })} />
                {MODEL_ROLES.map(([role, label, hint]) => (
                  <ModelPicker key={role} label={label} hint={hint} value={a.models?.[role]} suggest={GOOGLE_DEFAULT[role]} keys={loaded.aiKeys}
                    inherited={role === 'transcription' ? undefined : a.model}
                    togetherModel={role === 'vision' ? TOGETHER_VISION : undefined} onChange={(v) => setAgent({ models: { ...a.models, [role]: v } })} />
                ))}
              </div>
            </>
          )}
          {section === 'integracao' && part !== 'ia' && (
            <IntegrationEditor
              part={part}
              onPart={(p) => void goTo(partPath(p))}
              dirty={dirty}
              ai={ai}
              agentKey={agentKey}
              value={a.integration}
              templates={a.templates ?? []}
              openingId={a.opening_template_id}
              stages={a.crm?.stages ?? []}
              labels={a.crm?.labels ?? []}
              fields={a.required_fields}
              onChange={(patch) => setAgent(patch)}
              onImportStages={(stages, integration) => setAgent({ crm: { ...(a.crm ?? emptyCrm()), stages }, integration })}
            />
          )}

          {section === 'crm' && (
            <CrmEditor
              value={a.crm ?? emptyCrm()}
              events={loaded.crmEvents ?? []}
              classifications={a.classification_labels}
              onChange={(crm) => setAgent({ crm })}
            />
          )}

          {section === 'conduta' && (
            <GuardrailsEditor value={a.guardrails ?? emptyGuardrails()} onChange={(guardrails) => setAgent({ guardrails })} />
          )}

          {section === 'explicacao' && (
            <ExplanationEditor
              value={a.explanation ?? emptyExplanation()}
              fields={a.required_fields}
              onChange={(explanation) => setAgent({ explanation })}
            />
          )}

          {section === 'mensagens' && (
            <>
              <h2>Encerramento</h2>
              <p className="muted">Mensagens fixas de saída. A saudação e o "vou te fazer perguntas" agora ficam em <strong>1. Recepção</strong>.</p>
              <Area label="Mensagem ao passar para a equipe" value={a.handoff_message} onChange={(v) => setAgent({ handoff_message: v })} hint="Roteiro concluído. Use {atendente} para o nome do humano." />
              <Area label="Mensagem ao passar para a equipe sem concluir o roteiro" value={a.handoff_message_early} onChange={(v) => setAgent({ handoff_message_early: v || null })} hint="Pediu atendente, reclamação, currículo etc. Vazio = a mensagem de cima." />
              <Area label="Mensagem de desqualificação (padrão)" value={a.disqualify_message} onChange={(v) => setAgent({ disqualify_message: v || null })} hint="Cada rótulo de classificação pode sobrescrever." />
              <label className="f">
                <span>Quando a IA der erro (API fora, resposta vazia)</span>
                <select value={a.fallback_action ?? 'message'} onChange={(e) => setAgent({ fallback_action: e.target.value as 'message' | 'handoff' })}>
                  <option value="message">Mandar a mensagem de fallback abaixo</option>
                  <option value="handoff">Passar para a equipe sem avisar a lead</option>
                </select>
                <small>Passar para a equipe dispara o marco "Falha da IA" em CRM / Kanban (ex.: mover para Em atendimento). A IA sai da conversa.</small>
              </label>
              {(a.fallback_action ?? 'message') === 'message' && <Area label="Mensagem de fallback (erro)" value={a.fallback_message} onChange={(v) => setAgent({ fallback_message: v })} />}
            </>
          )}

          {section === 'perguntas' && (
            <>
              <h2>Roteiro: perguntas</h2>
              <p className="muted">
                Dados que o lead informa por texto. Lead frio: a IA pergunta um por vez. Lead de formulário: o que já veio do form a IA só confirma.
                Classificação só roda com todas respondidas/confirmadas e todos os documentos recebidos. A ordem é a ordem das perguntas.
              </p>
              {a.required_fields.map((f, i) => (
                <Card
                  key={i}
                  title={<>{i + 1}. <code>{f.key || 'novo_campo'}</code></>}
                  onRemove={() => setAgent({ required_fields: a.required_fields.filter((_, j) => j !== i) })}
                  onUp={i > 0 ? () => setAgent({ required_fields: move(a.required_fields, i, -1) }) : undefined}
                  onDown={i < a.required_fields.length - 1 ? () => setAgent({ required_fields: move(a.required_fields, i, 1) }) : undefined}
                >
                  {(() => {
                    const upd = (patch: Partial<typeof f>) => {
                      const list = [...a.required_fields];
                      list[i] = { ...f, ...patch };
                      setAgent({ required_fields: list });
                    };
                    return (
                      <>
                        <Text label="Chave" value={f.key} onChange={(v) => upd({ key: v.replace(/\s+/g, '_') })} hint="Nome interno, usado nas regras." />
                        <Area label="O que a IA deve anotar aqui" rows={2} value={f.label} onChange={(v) => upd({ label: v })} />
                        <Area label="Pergunta (lead frio)" rows={2} value={f.question} onChange={(v) => upd({ question: v })} />
                        <Text
                          label="Pergunta como pedaço de frase"
                          value={f.short_question}
                          placeholder="em qual cidade vai ser"
                          onChange={(v) => upd({ short_question: v || null })}
                          hint="Para o {perguntas} da Explicação sair como frase corrida (precisa estar em todas as perguntas). Vazio = lista numerada."
                        />
                        <Area
                          label="Confirmação (lead de formulário)"
                          rows={2}
                          value={f.confirm_question}
                          onChange={(v) => upd({ confirm_question: v || null })}
                          hint="Opcional. Use {valor} para o que veio do form. Ex: A previsão do parto é pra {valor}, confere?"
                        />
                        <Text
                          label="Rótulo na confirmação em lista"
                          value={f.confirm_label}
                          placeholder={f.question?.replace(/\?$/, '')}
                          onChange={(v) => upd({ confirm_label: v || null })}
                          hint="Aparece em negrito na mensagem pronta de confirmação (Recepção). Vazio = a pergunta."
                        />
                        <div className="f">
                          <span>Se a resposta não vier certa</span>
                          <small className="muted">Não sabe, não lembra, resposta vaga ou estranha, recusa: a IA explica por que precisa, orienta como descobrir e pergunta de novo.</small>
                        </div>
                        <Area
                          label="Por que precisamos"
                          rows={2}
                          value={f.why}
                          onChange={(v) => upd({ why: v || null })}
                          hint="Ex: o direito tem prazo contado da saída do último emprego, então essa data decide se ainda dá tempo."
                        />
                        <Area
                          label="Como ela consegue responder"
                          rows={3}
                          value={f.help}
                          onChange={(v) => upd({ help: v || null })}
                          hint="Onde olhar e o que serve como aproximação. Ex: mês e ano já servem; está no app Carteira de Trabalho Digital, em Contratos."
                        />
                        <Num
                          label="Quantas vezes insistir"
                          value={f.insist}
                          onChange={(v) => upd({ insist: v })}
                          hint="Depois disso a IA segue e o item vai como pendência para a equipe. Vazio = 2."
                        />
                        <details className="fu-box" open={!!f.followup?.length}>
                          <summary>Follow-up se ela parar nesta pergunta {f.followup?.length ? `(${f.followup.length})` : '(usa a padrão)'}</summary>
                          <FollowupSteps
                            steps={f.followup}
                            onChange={(v) => upd({ followup: v })}
                            emptyHint="Sem mensagens aqui: vale a sequência padrão da aba Follow-up. Use {nome} para o primeiro nome."
                          />
                        </details>
                      </>
                    );
                  })()}
                </Card>
              ))}
              <button className="btn add" onClick={() => setAgent({ required_fields: [...a.required_fields, { key: '', label: '', question: '' }] })}>+ Adicionar pergunta</button>
            </>
          )}

          {section === 'documentos' && (
            <>
              <h2>Roteiro: documentos</h2>
              <p className="muted">
                Arquivos que o lead envia para comprovar os dados. Cada documento diz o tipo aceito, o que serve, onde conseguir e quais perguntas ele comprova
                (documento recebido dispensa confirmar a pergunta por texto).
              </p>
              <label className="f f-check">
                <input
                  type="checkbox"
                  checked={a.documents_enabled !== false}
                  onChange={(e) => setAgent({ documents_enabled: e.target.checked })}
                /> Pedir documentos
              </label>
              {a.documents_enabled === false && (
                <p className="muted">
                  Etapa desligada: a IA não pede documentos e passa para a equipe assim que as perguntas fecham.
                  A lista abaixo fica guardada para quando religar.
                </p>
              )}
              {docs.map((d, i) => {
                const upd = (patch: Partial<RequiredDocument>) => {
                  const list = [...docs];
                  list[i] = { ...d, ...patch };
                  setAgent({ required_documents: list });
                };
                const toggleType = (t: DocumentFileType) =>
                  upd({ file_types: d.file_types.includes(t) ? d.file_types.filter((x) => x !== t) : [...d.file_types, t] });
                const toggleValidates = (key: string) => {
                  const cur = d.validates ?? [];
                  upd({ validates: cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key] });
                };
                return (
                  <Card
                    key={i}
                    title={<>{i + 1}. {d.label || 'Novo documento'} <code>{d.key || 'chave'}</code></>}
                    onRemove={() => setAgent({ required_documents: docs.filter((_, j) => j !== i) })}
                    onUp={i > 0 ? () => setAgent({ required_documents: move(docs, i, -1) }) : undefined}
                    onDown={i < docs.length - 1 ? () => setAgent({ required_documents: move(docs, i, 1) }) : undefined}
                  >
                    <div className="grid2">
                      <Text label="Chave" value={d.key} onChange={(v) => upd({ key: v.replace(/\s+/g, '_') })} />
                      <Text label="Nome do documento" value={d.label} onChange={(v) => upd({ label: v })} />
                    </div>
                    <div className="f">
                      <span>Tipo de arquivo aceito</span>
                      <div className="chips">
                        <label className={`chip${d.file_types.includes('image') ? ' on' : ''}`}><input type="checkbox" checked={d.file_types.includes('image')} onChange={() => toggleType('image')} /> Foto / print</label>
                        <label className={`chip${d.file_types.includes('pdf') ? ' on' : ''}`}><input type="checkbox" checked={d.file_types.includes('pdf')} onChange={() => toggleType('pdf')} /> PDF</label>
                      </div>
                    </div>
                    <Area
                      label="O que serve (um por linha)"
                      rows={3}
                      value={d.accepted.join('\n')}
                      onChange={(v) => upd({ accepted: v.split('\n').map((s) => s.trim()).filter(Boolean) })}
                      hint="Variações aceitas. Ex: ultrassom / cartão da gestante / teste de farmácia"
                    />
                    <Area label="Como pedir" rows={2} value={d.request_message} onChange={(v) => upd({ request_message: v })} />
                    <div className="f">
                      <span>Essencial</span>
                      <div className="chips">
                        <label className={`chip${d.essential ? ' on' : ''}`}>
                          <input type="checkbox" checked={!!d.essential} onChange={(e) => upd({ essential: e.target.checked || null })} /> Sem ele não dá pra seguir
                        </label>
                      </div>
                      <small>Arquivo errado, resposta vaga ou recusa: a IA pede de novo sempre, sem pular para o próximo documento. Só segue se ela disser que manda depois ou que não tem no momento (fica pendente). Ignora "Quantas vezes insistir".</small>
                    </div>
                    <Area
                      label="Onde / como conseguir"
                      rows={3}
                      value={d.how_to_get}
                      onChange={(v) => upd({ how_to_get: v || null })}
                      hint="A IA usa quando o lead não sabe onde achar ou não tem em mãos."
                    />
                    <div className="grid2">
                      <Area
                        label="Por que precisamos"
                        rows={2}
                        value={d.why}
                        onChange={(v) => upd({ why: v || null })}
                        hint="A IA usa para reforçar quando ela não tem, recusa ou manda outro arquivo."
                      />
                      <Num
                        label="Quantas vezes insistir"
                        value={d.insist}
                        onChange={(v) => upd({ insist: v })}
                        hint="Depois disso vai como pendência para a equipe. Vazio = padrão."
                      />
                    </div>
                    <details className="fu-box" open={!!d.followup?.length}>
                      <summary>Follow-up se ela parar neste documento {d.followup?.length ? `(${d.followup.length})` : '(usa a padrão)'}</summary>
                      <FollowupSteps
                        steps={d.followup}
                        onChange={(v) => upd({ followup: v })}
                        emptyHint="Sem mensagens aqui: vale a sequência padrão da aba Follow-up."
                      />
                    </details>
                    <div className="f">
                      <span>Comprova quais perguntas</span>
                      <div className="chips">
                        {fieldKeys.map((key) => (
                          <label key={key} className={`chip${d.validates?.includes(key) ? ' on' : ''}`}>
                            <input type="checkbox" checked={!!d.validates?.includes(key)} onChange={() => toggleValidates(key)} /> {key}
                          </label>
                        ))}
                      </div>
                    </div>
                    <Text
                      label="Pedir só quando (opcional)"
                      value={d.condition}
                      onChange={(v) => upd({ condition: v || null })}
                      placeholder="Ex: já trabalhou com carteira assinada"
                      hint="Vazio = sempre. Se não se aplicar, a IA registra &quot;não se aplica&quot;."
                    />
                  </Card>
                );
              })}
              <button
                className="btn add"
                onClick={() => setAgent({ required_documents: [...docs, { key: '', label: '', file_types: ['image', 'pdf'], accepted: [], how_to_get: null, request_message: '', validates: [] }] })}
              >+ Adicionar documento</button>
            </>
          )}

          {section === 'classificacao' && (
            <>
              <h2>Rótulos de classificação</h2>
              <p className="muted">Avaliados em ordem. Se um rótulo tem regras e todas batem, o lead é classificado direto pela regra. Senão a IA decide pela descrição.</p>
              {a.classification_labels.map((l, i) => (
                <Card
                  key={i}
                  title={<>{l.label || 'Novo rótulo'} <span className={`pill ${l.outcome}`}>{l.outcome === 'qualify' ? 'qualifica' : 'desqualifica'}</span></>}
                  onRemove={() => setAgent({ classification_labels: a.classification_labels.filter((_, j) => j !== i) })}
                  onUp={i > 0 ? () => setAgent({ classification_labels: move(a.classification_labels, i, -1) }) : undefined}
                  onDown={i < a.classification_labels.length - 1 ? () => setAgent({ classification_labels: move(a.classification_labels, i, 1) }) : undefined}
                >
                  <div className="grid3">
                    <Text label="Chave" value={l.key} onChange={(v) => setLabel(i, { key: v.replace(/\s+/g, '_') })} />
                    <Text label="Nome" value={l.label} onChange={(v) => setLabel(i, { label: v })} />
                    <label className="f">
                      <span>Resultado</span>
                      <select value={l.outcome} onChange={(e) => setLabel(i, { outcome: e.target.value as ClassificationLabel['outcome'] })}>
                        <option value="qualify">Qualifica e passa para a equipe</option>
                        <option value="disqualify">Desqualifica (perdido)</option>
                      </select>
                    </label>
                  </div>
                  <Area label="Descrição (a IA usa para classificar)" rows={2} value={l.description} onChange={(v) => setLabel(i, { description: v })} />
                  {l.outcome === 'disqualify' && (
                    <Area label="Mensagem de desqualificação" rows={3} value={l.disqualify_message} onChange={(v) => setLabel(i, { disqualify_message: v || null })} />
                  )}
                  <div className="rules">
                    <span className="rules-title">Regras (todas precisam bater)</span>
                    {(l.rules ?? []).map((r, ri) => (
                      <RuleRow
                        key={`${i}-${ri}-${r.operator}`}
                        rule={r}
                        fields={fieldKeys}
                        onChange={(nr) => {
                          const rules = [...(l.rules ?? [])];
                          rules[ri] = nr;
                          setLabel(i, { rules });
                        }}
                        onRemove={() => setLabel(i, { rules: (l.rules ?? []).filter((_, j) => j !== ri) })}
                      />
                    ))}
                    <button
                      type="button"
                      className="btn add small"
                      onClick={() => setLabel(i, { rules: [...(l.rules ?? []), { field: fieldKeys[0] ?? '', operator: 'present' }] })}
                    >+ regra</button>
                  </div>
                </Card>
              ))}
              <button
                className="btn add"
                onClick={() => setAgent({ classification_labels: [...a.classification_labels, { key: '', label: '', description: '', outcome: 'qualify', rules: [] }] })}
              >+ Adicionar rótulo</button>
            </>
          )}

          {section === 'faq' && (
            <>
              <h2>FAQ</h2>
              <p className="muted">
                Dúvidas comuns. Sem resposta pronta, a IA responde com as palavras dela usando a Resposta.
                Com respostas prontas (texto, áudio ou vídeo da equipe), a IA só decide a hora e o motor envia uma delas,
                variando o formato ao longo da conversa (ex: áudio na primeira dúvida, vídeo na seguinte, texto depois) e sem repetir o mesmo arquivo.
              </p>
              {k.faq.map((q, i) => {
                const updFaq = (patch: Partial<typeof q>) => { const faq = [...k.faq]; faq[i] = { ...q, ...patch }; setKitInfo({ faq }); };
                const replies = q.replies ?? [];
                const ready = replies.filter((r) => r.enabled !== false).map((r) => (r.kind === 'text' ? 'texto' : r.kind === 'audio' ? 'áudio' : 'vídeo'));
                return (
                  <Card
                    key={i}
                    title={<>{q.question || 'Nova pergunta'}{ready.length ? <small className="muted"> · pronta: {ready.join(', ')}</small> : null}</>}
                    onRemove={() => setKitInfo({ faq: k.faq.filter((_, j) => j !== i) })}
                    onUp={i > 0 ? () => setKitInfo({ faq: move(k.faq, i, -1) }) : undefined}
                    onDown={i < k.faq.length - 1 ? () => setKitInfo({ faq: move(k.faq, i, 1) }) : undefined}
                  >
                    <Text label="Pergunta" value={q.question} onChange={(v) => updFaq({ question: v })} />
                    <Area label="Resposta (o que a IA sabe)" rows={2} value={q.answer} onChange={(v) => updFaq({ answer: v })} />
                    <details className="fu-box" open={replies.length > 0}>
                      <summary>Respostas prontas {replies.length ? `(${replies.length})` : '(nenhuma: a IA responde)'}</summary>
                      {replies.map((r, j) => (
                        <div key={j} className="faq-reply">
                          <Slot
                            title={`Formato ${j + 1}`}
                            msg={r}
                            onChange={(m) => updFaq({ replies: replies.map((x, n) => (n === j ? m : x)) })}
                          />
                          <button className="btn small danger" onClick={() => updFaq({ replies: replies.filter((_, n) => n !== j) })}>Remover formato</button>
                        </div>
                      ))}
                      <div className="faq-add">
                        <button className="btn small add" onClick={() => updFaq({ replies: [...replies, { kind: 'audio', enabled: true, media: null, transcript: q.answer || null }] })}>+ Áudio</button>
                        <button className="btn small add" onClick={() => updFaq({ replies: [...replies, { kind: 'video', enabled: true, media: null, transcript: q.answer || null }] })}>+ Vídeo</button>
                        <button className="btn small add" onClick={() => updFaq({ replies: [...replies, { kind: 'text', enabled: true, text: q.answer }] })}>+ Texto</button>
                      </div>
                    </details>
                  </Card>
                );
              })}
              <button className="btn add" onClick={() => setKitInfo({ faq: [...k.faq, { question: '', answer: '' }] })}>+ Adicionar pergunta</button>
            </>
          )}

          {section === 'produtos' && (() => {
            const cat: ProductCatalog = k.products ?? { enabled: false, items: [] };
            const setCat = (patch: Partial<ProductCatalog>) => setKitInfo({ products: { ...cat, ...patch } });
            const setItem = (i: number, patch: Partial<Product>) => setCat({ items: cat.items.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
            const newId = () => { let n = cat.items.length + 1; while (cat.items.some((p) => p.id === `produto_${n}`)) n++; return `produto_${n}`; };
            return (
              <>
                <h2>Produtos</h2>
                <p className="muted">
                  Catálogo para agentes de venda. A IA vê todos os produtos ligados (nome, resumo, preço e link) e a descrição
                  completa só dos que estão em pauta na conversa. Para comprar, ela manda o link do produto.
                  A duração alimenta o aviso de recompra (quando o produto estiver acabando).
                </p>
                <label className="f f-check">
                  <input type="checkbox" checked={cat.enabled} onChange={(e) => setCat({ enabled: e.target.checked })} />
                  Usar catálogo de produtos neste agente
                </label>
                <Area label="Orientações de venda" rows={4} value={cat.sales_notes} onChange={(v) => setCat({ sales_notes: v || null })}
                  hint="Frete, formas de pagamento, combos, quando sugerir outro produto, o que não falar. A IA segue isso ao vender." />
                <Area label="Aviso obrigatório sobre os produtos" rows={2} value={cat.disclaimer} onChange={(v) => setCat({ disclaimer: v ?? '' })}
                  hint="Nunca preenchido = aviso padrão de suplemento alimentar (não é remédio). Apague o texto para não usar aviso." />
                <Num label="Recompra: avisar quantos dias antes de acabar (padrão)" value={cat.remind_days_before} onChange={(v) => setCat({ remind_days_before: v })}
                  hint="Vale para produto sem prazo próprio. Vazio = 5 dias." />
                {cat.items.map((p, i) => (
                  <Card
                    key={i}
                    title={<>{p.name || 'Novo produto'}<small className="muted">{p.price != null ? ` · R$ ${p.price}` : ''}{p.active === false ? ' · desligado' : ''}{p.duration_days ? ` · dura ${p.duration_days} dias` : ''}</small></>}
                    onRemove={() => setCat({ items: cat.items.filter((_, j) => j !== i) })}
                    onUp={i > 0 ? () => setCat({ items: move(cat.items, i, -1) }) : undefined}
                    onDown={i < cat.items.length - 1 ? () => setCat({ items: move(cat.items, i, 1) }) : undefined}
                  >
                    <details className="fu-box">
                      <summary>Editar</summary>
                      <label className="f f-check">
                        <input type="checkbox" checked={p.active !== false} onChange={(e) => setItem(i, { active: e.target.checked })} />
                        Ligado (a IA oferta e cita)
                      </label>
                      <div className="grid2">
                        <Text label="Nome" value={p.name} onChange={(v) => setItem(i, { name: v })} />
                        <Text label="Id" value={p.id} onChange={(v) => setItem(i, { id: v.trim() })} hint="Interno, sem espaço. Não mude depois de usar." />
                      </div>
                      <Text label="Link de compra" value={p.url} onChange={(v) => setItem(i, { url: v || null })} placeholder="https://loja.com/produto" />
                      <div className="grid2">
                        <Num label="Preço (R$)" value={p.price} onChange={(v) => setItem(i, { price: v })} />
                        <Text label="Observação de preço" value={p.price_note} onChange={(v) => setItem(i, { price_note: v || null })} placeholder="ex: 3 por R$ 250" />
                      </div>
                      <div className="grid2">
                        <Text label="Embalagem" value={p.package} onChange={(v) => setItem(i, { package: v || null })} placeholder="60 cápsulas" />
                        <Text label="Modo de uso" value={p.dose} onChange={(v) => setItem(i, { dose: v || null })} placeholder="2 cápsulas ao dia" />
                      </div>
                      <div className="grid2">
                        <Num label="Duração de 1 unidade (dias)" value={p.duration_days} onChange={(v) => setItem(i, { duration_days: v })}
                          hint="Ex: 60 cápsulas, 2 ao dia = 30. Vazio = sem aviso de recompra." />
                        <Num label="Avisar quantos dias antes" value={p.remind_days_before} onChange={(v) => setItem(i, { remind_days_before: v })} hint="Vazio = padrão do catálogo." />
                      </div>
                      <Text label="Resumo (sempre no prompt)" value={p.summary} onChange={(v) => setItem(i, { summary: v || null })} placeholder="Para que serve e para quem, em uma frase" />
                      <Area label="Descrição completa" rows={6} value={p.details} onChange={(v) => setItem(i, { details: v || null })}
                        hint="Benefícios, composição, diferenciais. Entra no prompt só quando o produto está em pauta." />
                      <Text label="Foto (URL)" value={p.image} onChange={(v) => setItem(i, { image: v || null })} hint="A IA pode enviar a foto quando a pessoa quiser ver o produto." />
                      {p.image && <img src={p.image} alt="" style={{ maxWidth: 120, borderRadius: 8 }} />}
                      <Text label="Palavras-chave" value={(p.keywords ?? []).join(', ')} onChange={(v) => setItem(i, { keywords: v.split(',').map((x) => x.trim()).filter(Boolean) })}
                        hint="Separadas por vírgula. Como a pessoa chama o produto (ex: beta d, betad). O nome curto já conta." />
                    </details>
                  </Card>
                ))}
                <button className="btn add" onClick={() => setCat({ items: [...cat.items, { id: newId(), name: '', active: true }] })}>+ Adicionar produto</button>
              </>
            );
          })()}

          {section === 'followup' && (
            <>
              <h2>Follow-up por inatividade</h2>
              <p className="muted">
                Quando a lead para de responder, a IA manda uma sequência de até 3 mensagens, cada uma depois de um intervalo
                (o 1º conta da última mensagem da IA; os outros, da mensagem anterior). A sequência depende de ONDE ela parou:
                confirmação do formulário, uma pergunta ou um documento do roteiro (configure em cada pergunta/documento).
                Onde não houver sequência própria, vale a padrão abaixo. Se ela responder, a sequência zera.
                Use <code>{'{nome}'}</code> para o primeiro nome.
              </p>
              <h3>Horário comercial</h3>
              <label className="f f-check">
                <input
                  type="checkbox"
                  checked={!!a.followup_hours}
                  onChange={(e) => setAgent({ followup_hours: e.target.checked ? { days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' } : null })}
                />
                Só mandar follow-up em horário comercial (Brasília). O que vencer fora dele sai na próxima abertura. Feriado não é considerado.
              </label>
              {a.followup_hours && (() => {
                const h = a.followup_hours;
                return (
                  <>
                    <div className="int-checks">
                      {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d, i) => (
                        <label key={d} className="f f-check">
                          <input
                            type="checkbox"
                            checked={h.days.includes(i)}
                            onChange={(e) => setAgent({ followup_hours: { ...h, days: e.target.checked ? [...h.days, i].sort() : h.days.filter((x) => x !== i) } })}
                          />
                          {d}
                        </label>
                      ))}
                    </div>
                    <label className="f f-num"><span>Das</span><input type="time" value={h.start} onChange={(e) => setAgent({ followup_hours: { ...h, start: e.target.value } })} /></label>
                    <label className="f f-num"><span>Até</span><input type="time" value={h.end} onChange={(e) => setAgent({ followup_hours: { ...h, end: e.target.value } })} /></label>
                  </>
                );
              })()}
              <h3>Sequência padrão</h3>
              <FollowupSteps steps={a.followup_steps} onChange={(v) => setAgent({ followup_steps: v ?? [] })} />
              <h3>Lead de formulário parado na confirmação dos dados</h3>
              <p className="muted">A IA mandou a recepção e pediu para confirmar os dados do formulário, e ela não respondeu.</p>
              <FollowupSteps
                steps={a.followup_confirmation}
                onChange={(v) => setAgent({ followup_confirmation: v })}
                emptyHint="Sem mensagens aqui: vale a sequência padrão."
              />
              <Num
                label="Espera final depois da última mensagem (min)"
                value={a.followup_final_wait_minutes}
                onChange={(v) => setAgent({ followup_final_wait_minutes: v })}
                hint="Sem resposta depois disso: marco &quot;Lead parou de responder&quot; no CRM (configure a etapa na aba CRM). Vazio = não marca."
              />
            </>
          )}

          {section === 'json' && (
            <>
              <h2>Arquivo completo (JSON)</h2>
              <p className="muted">Para campos sem editor (media_library, vision_context…). Salvar aqui usa o texto abaixo. As instruções da IA continuam na aba própria.</p>
              {jsonError && <div className="err">JSON inválido: {jsonError}</div>}
              <textarea
                className="mono prompt"
                spellCheck={false}
                value={jsonDraft}
                onChange={(e) => {
                  setJsonDraft(e.target.value);
                  try { setKit(JSON.parse(e.target.value)); setJsonError(null); } catch (err) { setJsonError((err as Error).message); }
                }}
              />
            </>
          )}
        </div>
      </section>
      </TemplatesCtx.Provider>
    </div>
  );
}
