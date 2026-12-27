// Canal Sendgreen: o WhatsApp (API oficial ou Evolution), o inbox e o kanban ficam no Sendgreen. Aqui: as chaves
// da tela "Motor IA" do Sendgreen, a URL que vai para lá e os mapas etapa/etiqueta do kit → Sendgreen.
import { useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import {
  api, type CrmLabel, type CrmStage, type FieldMapping, type IntegrationConfig, type IntegrationInfo, type RequiredField,
  type SecretKey, type SecretState, type SendgreenCatalog,
} from './api';

import { importSendgreenStages } from './sendgreenStages';

function copy(text: string) { navigator.clipboard?.writeText(text).catch(() => {}); }

function SecretField({ label, state, placeholder, hint, onSave }: {
  label: string; state?: SecretState; placeholder: string; hint?: string; onSave: (v: string) => Promise<void>;
}) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (value: string) => { setBusy(true); try { await onSave(value); setV(''); } finally { setBusy(false); } };
  return (
    <label className="f">
      <span>{label} {state?.saved ? <small className="ok">· salvo ({state.hint})</small> : <small className="err">· não salvo</small>}</span>
      <div className="int-secret">
        <input type="password" autoComplete="off" value={v} placeholder={state?.saved ? 'Digite para trocar' : placeholder} onChange={(e) => setV(e.target.value)} />
        <button type="button" className="btn small primary" disabled={!v.trim() || busy} onClick={() => save(v.trim())}>Salvar</button>
        {state?.saved && <button type="button" className="btn small danger" disabled={busy} onClick={() => save('')}>Apagar</button>}
      </div>
      {hint && <small>{hint}</small>}
    </label>
  );
}

export default function SendgreenIntegration({ agentKey, cfg, set, info, setInfo, stages, labels, fields, onImportStages }: {
  agentKey: string;
  cfg: IntegrationConfig;
  set: (patch: Partial<IntegrationConfig>) => void;
  info: IntegrationInfo | null;
  setInfo: (i: IntegrationInfo) => void;
  stages: CrmStage[];
  labels: CrmLabel[];
  fields: RequiredField[];
  /** Grava as etapas do agente e o mapa de uma vez (aba CRM + integração). */
  onImportStages?: (r: { stages: CrmStage[]; stage_map: Record<string, string> }) => void;
}) {
  const [catalog, setCatalog] = useState<SendgreenCatalog | null>(null);
  const [test, setTest] = useState<Record<string, { ok: boolean; detail: string }> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState('');

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setErr(null);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const saveSecret = (k: SecretKey) => async (v: string) => run('secret', async () => setInfo(await api.saveSecrets(agentKey, { [k]: v })));
  const loadCatalog = () => run('catalog', async () => setCatalog(await api.sendgreenCatalog(agentKey)));
  const setMap = (i: number, patch: Partial<FieldMapping>) => set({ field_map: cfg.field_map.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const entry = cfg.entry_stages ?? [];
  const stageName = (id: string) => catalog?.stages.find((s) => String(s.id) === id)?.name ?? `#${id}`;

  return (
    <>
      {err && <div className="alert warning">{err}</div>}

      <h2>Conexão com o Sendgreen</h2>
      <p className="muted">
        No Sendgreen: Configurações → <strong>Motor IA</strong> → no número, cole a URL abaixo, ligue o motor e gere a chave.
        Depois copie de lá a URL da API, o ID da conta, o segredo de assinatura e a chave.
      </p>
      {info && (
        <div className="f">
          <span>URL do motor (cole no Sendgreen, campo "URL do motor")</span>
          <div className="int-secret">
            <input readOnly value={info.urls.sendgreen_webhook} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn small" onClick={() => copy(info.urls.sendgreen_webhook)}><Copy size={13} /> Copiar</button>
          </div>
        </div>
      )}
      <SecretField label="URL da API do Sendgreen" state={info?.secrets.sendgreen_api_url} placeholder="https://seu-sendgreen/api/v1" onSave={saveSecret('sendgreen_api_url')} />
      <SecretField label="Chave da API" state={info?.secrets.sendgreen_api_key} placeholder="zm_live_..." onSave={saveSecret('sendgreen_api_key')}
        hint="Gerada na tela Motor IA (escopos de mensagens e contatos). Aparece só uma vez lá." />
      <SecretField label="Segredo de assinatura" state={info?.secrets.sendgreen_signing_secret} placeholder="aieng_..." onSave={saveSecret('sendgreen_signing_secret')}
        hint="Confere que cada evento veio mesmo do Sendgreen (X-Hub-Signature-256). Sem ele, o webhook recusa tudo." />
      <label className="f f-num">
        <span>ID da conta WhatsApp no Sendgreen</span>
        <input type="number" min={1} value={cfg.sendgreen_account_id ?? ''} onChange={(e) => set({ sendgreen_account_id: Number(e.target.value) || null })} />
        <small>Salve o agente para valer.</small>
      </label>
      <div className="int-actions">
        <button type="button" className="btn small" disabled={!!busy} onClick={() => run('test', async () => setTest(await api.testIntegration(agentKey)))}>Testar conexão</button>
        <button type="button" className="btn small primary" disabled={!!busy || !info?.secrets.sendgreen_api_key.saved} onClick={loadCatalog}>
          {busy === 'catalog' ? 'Carregando…' : catalog ? 'Recarregar do Sendgreen' : 'Carregar etapas e etiquetas do Sendgreen'}
        </button>
        {test && Object.entries(test).map(([k, r]) => <span key={k} className={r.ok ? 'ok' : 'err'}>{k}: {r.ok ? '✓' : '✗'} {r.detail}</span>)}
      </div>
      <p className="muted">O teste usa a configuração salva: salve o agente antes de testar se mudou o ID da conta.</p>

      <h2>Kanban do Sendgreen</h2>
      {!catalog && <p className="muted">Sem carregar, os seletores mostram só os ids já salvos.</p>}

      <h4>Etapa do agente → etapa do Sendgreen</h4>
      {catalog && onImportStages && (
        <div className="int-actions">
          <button type="button" className="btn small" onClick={() => onImportStages(importSendgreenStages(stages, cfg.stage_map, catalog.stages))}>
            Importar as {catalog.stages.length} etapas do Sendgreen para o agente
          </button>
          <small className="muted">Cria no agente as etapas que faltam (tela Configuração, em Etapas do CRM) e liga cada uma à do Sendgreen. As que já existem ficam. Depois é só salvar.</small>
        </div>
      )}
      <div className="crm-table">
        {stages.map((st) => (
          <div key={st.id} className="crm-row int-row">
            <span className="crm-event"><strong>{st.name}</strong><small><code>{st.id}</code></small></span>
            <select value={cfg.stage_map[st.id] ?? ''} onChange={(e) => set({ stage_map: { ...cfg.stage_map, [st.id]: e.target.value } })}>
              <option value="">— não mover —</option>
              {(catalog?.stages ?? []).map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
              {!catalog && cfg.stage_map[st.id] && <option value={cfg.stage_map[st.id]}>#{cfg.stage_map[st.id]}</option>}
            </select>
          </div>
        ))}
        {!stages.length && <small className="muted">Cadastre as etapas na tela Configuração, em Etapas do CRM.</small>}
      </div>

      <h4>Etapas em que a IA atende</h4>
      <p className="muted">Card fora delas (ou automação pausada no contato) = a equipe assumiu: a IA não responde nem manda follow-up. Nenhuma marcada = todas.</p>
      <div className="int-checks">
        {(catalog?.stages.map((s) => ({ id: String(s.id), name: s.name })) ?? cfg.active_stages.map((id) => ({ id, name: stageName(id) }))).map((c) => (
          <label key={c.id} className="f f-check">
            <input type="checkbox" checked={cfg.active_stages.includes(c.id)}
              onChange={(e) => set({ active_stages: e.target.checked ? [...cfg.active_stages, c.id] : cfg.active_stages.filter((x) => x !== c.id) })} />
            {c.name}
          </label>
        ))}
      </div>

      <h4>Etapas de entrada (só lead novo)</h4>
      <p className="muted">
        Etapa onde o Sendgreen põe o contato novo. A IA pega daqui só quem entrou depois do contato informado abaixo;
        os cards antigos continuam com a equipe. Para a IA atender um contato antigo, arraste o card para a etapa da IA.
      </p>
      <div className="int-checks">
        {(catalog?.stages.map((s) => ({ id: String(s.id), name: s.name })) ?? entry.map((id) => ({ id, name: stageName(id) }))).filter((c) => !cfg.active_stages.includes(c.id)).map((c) => (
          <label key={c.id} className="f f-check">
            <input type="checkbox" checked={entry.includes(c.id)}
              onChange={(e) => set({ entry_stages: e.target.checked ? [...entry, c.id] : entry.filter((x) => x !== c.id) })} />
            {c.name}
          </label>
        ))}
      </div>
      <label className="f f-num">
        <span>ID do último contato antigo</span>
        <input type="number" min={0} value={cfg.entry_min_contact_id ?? ''} onChange={(e) => set({ entry_min_contact_id: e.target.value === '' ? null : Number(e.target.value) })} />
        <small>Contatos com ID maior que este são novos. Vazio = a IA não pega ninguém das etapas de entrada.</small>
      </label>

      <h4>Etiqueta do agente → etiqueta do chat no Sendgreen</h4>
      <div className="crm-table">
        {labels.map((l) => (
          <div key={l.id} className="crm-row int-row">
            <span className="crm-event"><strong>{l.name}</strong><small><code>{l.id}</code></small></span>
            <select value={cfg.label_map[l.id] ?? ''} onChange={(e) => set({ label_map: { ...cfg.label_map, [l.id]: e.target.value } })}>
              <option value="">— não marcar —</option>
              {(catalog?.labels ?? []).map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
              {!catalog && cfg.label_map[l.id] && <option value={cfg.label_map[l.id]}>#{cfg.label_map[l.id]}</option>}
            </select>
          </div>
        ))}
        {!labels.length && <small className="muted">Sem etiquetas na tela Configuração, em Etapas do CRM.</small>}
      </div>

      <h4>Campos personalizados do contato → dados do atendimento</h4>
      <p className="muted">O que o contato já tem no Sendgreen vira dado conhecido (a IA confirma em vez de perguntar). Use a chave exata do campo personalizado.</p>
      {cfg.field_map.length > 0 && (
        <div className="crm-table">
          {cfg.field_map.map((m, i) => (
            <div key={i} className="crm-row int-map">
              <input value={m.crm_field} placeholder="chave no Sendgreen" onChange={(e) => setMap(i, { crm_field: e.target.value.trim() })} />
              <span>→</span>
              <select value={m.key} onChange={(e) => setMap(i, { key: e.target.value })}>
                {fields.map((f) => <option key={f.key} value={f.key}>Pergunta: {f.key}</option>)}
                <option value="nome">nome</option>
              </select>
              <button type="button" className="icon-btn danger" onClick={() => set({ field_map: cfg.field_map.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      )}
      <button type="button" className="btn add small" onClick={() => set({ field_map: [...cfg.field_map, { crm_field: '', key: fields[0]?.key ?? 'nome' }] })}>+ Campo</button>
    </>
  );
}
