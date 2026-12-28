// Rotas e orquestração da integração (canal + CRM) por agente.
//   POST /hooks/falefacil/:hook        ← webhook do Fale Fácil (aba Desenvolvedor da conexão)
//   POST /hooks/sendgreen/:hook        ← eventos assinados do Sendgreen (Configurações > Motor IA)
//   GET|POST /hooks/bitrix/:hook/lead  ← robô "Webhook" do Bitrix (?id={{ID}}) ou webhook de saída ONCRMLEADADD
//   GET  /pub/f/:exp/:sig/*key         ← arquivo público temporário (mídia que o Fale Fácil baixa para enviar)
//   /api/agents/:key/integration/...   ← painel (admin): segredos, teste, catálogo do Bitrix, conversas
import type { AgentError } from '../push/push';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { createSession, deleteSession, type Session, type SimMessage } from '../adapters/simulator';
import { getObject, objectKeyFor, putObject, sendObject } from '../adapters/storage';
import { LIVE_LOG_TTL_DAYS, LiveLogModel } from '../db/models/LiveLog';
import { LiveStatsModel } from '../db/models/LiveStats';
import { PlaygroundSessionModel } from '../db/models/PlaygroundSession';
import { audioCostUsd, fxInfo, pricesInfo, refreshFx, tokensCostUsd } from '../providers/pricing';
import { redis } from '../db/connection';
import { crmActionFor, fireCrm } from '../engine/crm';
import { intake } from '../engine/runTurn';
import { openingTemplate, openWithTemplate, templateHistoryText } from '../engine/templates';
import type { Agent, StoredMessage, TurnContext } from '../engine/types';
import { bitrix, BitrixError, normalizeWebhookUrl, type Bitrix, type LeadNow } from './bitrix';
import { faleFacil, normalizeWebhook } from './falefacil';
import { buildLiveContext, kitStageFor, leadKnownFields, liveSessionId, type LiveClients } from './live';
import { performanceRow } from './performance';
import { canonicalPhone, samePhone } from './phone';
import { normalizeApiUrl, sendgreen, sendgreenInbound, validSignature, type Sendgreen, type SendgreenContact, type SendgreenEvent } from './sendgreen';
import { buildSendgreenContext, inAiStage, sendgreenKnownFields } from './sendgreenLive';
import { getSecrets, kitKeyByHookToken, maskedSecrets, regenerateHookToken, setSecrets } from './secrets';
import { logSummary, rowsFromLogs } from './dailyReport';
import { integrationOf, type InboundMessage, type IntegrationConfig } from './types';

export interface RuntimeDeps {
  agentFor(key: string): Promise<{ raw: Record<string, any>; agent: Agent }>;
  sessions: { get(id: string): Promise<Session | null>; add(s: Session): Promise<Session>; delete(id: string): Promise<void> };
  /** Contexto do simulador (registro na Session + pacing). */
  baseContext(s: Session): Promise<TurnContext>;
  scheduleTurn(s: Session, delayMs: number): void;
  /** Recalcula o próximo follow-up e grava/publica a sessão. */
  afterSend(s: Session): Promise<void>;
  transcribe(kitKey: string, audio: Buffer, mime: string): Promise<{ text: string | null; seconds?: number | null; model?: string }>;
  /** Notificação no celular quando a IA dá erro numa conversa real. */
  pushError?(e: AgentError): Promise<void>;
}

/** O Fale Fácil posta a mídia no chat do Bitrix uns segundos depois do webhook: tenta algumas vezes. */
const MEDIA_CHAT_TRIES = 5;
const MEDIA_CHAT_WAIT_MS = Number(process.env.MEDIA_CHAT_WAIT_MS ?? 3000);
/** Permissões que o webhook do Bitrix precisa ter. */
const BITRIX_SCOPES = { crm: 'CRM', user: 'Usuários', imopenlines: 'Canais Abertos', im: 'Bate-papo e notificações (im)', disk: 'Drive (disk)' };
const OPENING_FALLBACK_LINE ='[Template de abertura enviado pela automação do CRM]';
const reportResetKey = (kitKey: string) => `report:reset:${kitKey}`;
export const TEAM_HANDLING_NOTE = '👤 IA não respondeu: card fora de ATENDIMENTO IA (equipe atendendo).';

// ---------- arquivo público temporário ----------
const FILE_SECRET = process.env.FILE_URL_SECRET || randomBytes(24).toString('hex');
const FILE_TTL_S = 6 * 60 * 60;
let PUBLIC_BASE = (process.env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, '');
const sign = (exp: string, key: string) => createHmac('sha256', FILE_SECRET).update(`${exp}:${key}`).digest('base64url').slice(0, 32);

function rememberBase(req: express.Request) {
  if (!process.env.PUBLIC_BASE_URL && req.get('host')) PUBLIC_BASE = `${req.protocol}://${req.get('host')}`;
}

/**
 * Lead respondeu o template (ainda em NEW ou TEMPLATE ENVIADO): move para "Atendimento IA", a única
 * etapa em que a IA responde (active_stages). true = moveu. Falha aqui não derruba a mensagem: a IA só age se a etapa estiver certa.
 */
async function openIaStage(bx: Bitrix, cfg: IntegrationConfig, leadId: string): Promise<boolean> {
  const ia = cfg.stage_map.ia_atendimento;
  if (!ia) return false;
  const waiting = [cfg.stage_map.indeterminado, cfg.stage_map.template_enviado].filter(Boolean);
  try {
    const lead = await bx.getLead(leadId);
    if (!lead || !waiting.includes(String(lead.STATUS_ID))) return false;
    await bx.updateLead(leadId, { STATUS_ID: ia });
    await bx.comment(leadId, '📌 IA: lead respondeu o template, card movido para "Atendimento IA".').catch(() => {});
    return true;
  } catch (e) {
    console.error(`[integração] lead ${leadId}: não moveu para Atendimento IA`, e);
    return false;
  }
}

/** O mesmo alerta de erro (por conversa) sai no máximo 1 vez neste intervalo. */
const ALERT_EVERY_S = 10 * 60;
/** Telefones que já receberam alerta: mensagem deles no Sendgreen não abre conversa com a IA. */
const ALERT_PHONES_KEY = 'alert:phones';

/** Intervalo mínimo entre avisos "lead escreveu" da mesma conversa. */
const TEAM_NOTIFY_EVERY_S = 5 * 60;

export function createRuntime(deps: RuntimeDeps) {
  const router = express.Router();

  // ---------- clientes por agente ----------
  async function clientsFor(kitKey: string): Promise<LiveClients> {
    const sec = await getSecrets(kitKey);
    // enviando pelo chat do Bitrix, a chave é só reserva
    if (!sec.falefacil_api_key && integrationOf((await deps.agentFor(kitKey)).raw)?.send_via !== 'bitrix') throw new Error('API key do Fale Fácil não salva.');
    if (!sec.bitrix_webhook_url) throw new Error('Webhook do Bitrix não salvo.');
    return { ff: sec.falefacil_api_key ? faleFacil(sec.falefacil_api_key) : null, bx: bitrix(sec.bitrix_webhook_url) };
  }

  async function sendgreenFor(kitKey: string, cfg: IntegrationConfig): Promise<Sendgreen> {
    const sec = await getSecrets(kitKey);
    if (!sec.sendgreen_api_url || !sec.sendgreen_api_key) throw new Error('URL da API e chave do Sendgreen não salvas.');
    if (!cfg.sendgreen_account_id) throw new Error('ID da conta WhatsApp do Sendgreen não informado.');
    return sendgreen(sec.sendgreen_api_url, sec.sendgreen_api_key, cfg.sendgreen_account_id);
  }

  const publicUrlFor = (kitKey: string) => (path: string) => {
    if (/^https?:\/\//i.test(path)) return path; // arquivo já público (ex: foto do produto no site da loja)
    const key = objectKeyFor(path, kitKey);
    if (!key) throw new Error(`Arquivo inválido: ${path}`);
    if (!PUBLIC_BASE) throw new Error('PUBLIC_BASE_URL não definida (URL pública do servidor, para o Fale Fácil baixar a mídia).');
    const exp = String(Math.floor(Date.now() / 1000) + FILE_TTL_S);
    return `${PUBLIC_BASE}/pub/f/${exp}/${sign(exp, key)}/${key.split('/').map(encodeURIComponent).join('/')}`;
  };

  const readFileFor = (kitKey: string) => async (path: string): Promise<{ data: Buffer; mime: string } | null> => {
    if (/^https?:\/\//i.test(path)) {
      const r = await fetch(path, { signal: AbortSignal.timeout(30_000) });
      return r.ok ? { data: Buffer.from(await r.arrayBuffer()), mime: r.headers.get('content-type') ?? 'application/octet-stream' } : null;
    }
    const key = objectKeyFor(path, kitKey);
    return key ? getObject(key) : null;
  };

  /** Contexto da conversa real (o servidor chama no lugar do contexto do simulador). */
  async function liveContext(s: Session, base: TurnContext): Promise<TurnContext> {
    const kitKey = s.live!.kitKey;
    const { raw, agent } = await deps.agentFor(kitKey);
    const cfg = integrationOf(raw);
    if (!cfg) throw new Error('Agente sem integração configurada.');
    const onFailure = (why: string) => reportFailure(s, why);
    if (s.live?.channel === 'sendgreen') {
      return { ...(await buildSendgreenContext(s, agent, base, cfg, await sendgreenFor(kitKey, cfg), { publicUrl: publicUrlFor(kitKey) })), onFailure };
    }
    return { ...(await buildLiveContext(s, agent, base, cfg, await clientsFor(kitKey), { publicUrl: publicUrlFor(kitKey), readFile: readFileFor(kitKey) })), onFailure };
  }

  // ---------- erro / IA desligada: lead vai para a equipe e a equipe é avisada no WhatsApp ----------

  /**
   * Alerta no WhatsApp da equipe (alert_phones) pela conexão Sendgreen do agente `alert_sender_agent`.
   * `dedupe`: o mesmo alerta sai no máximo 1 vez a cada ALERT_EVERY_S. Nunca lança.
   */
  async function sendAlert(kitKey: string, cfg: IntegrationConfig, text: string, dedupe?: string): Promise<{ sent: number; error?: string }> {
    const phones = [...new Set(cfg.alert_phones.map(canonicalPhone).filter(Boolean))];
    if (!phones.length) return { sent: 0, error: 'Nenhum telefone de alerta cadastrado.' };
    if (!cfg.alert_sender_agent) return { sent: 0, error: 'Escolha o agente (Sendgreen) que envia o alerta.' };
    if (dedupe && !(await redis.set(`alert:once:${kitKey}:${dedupe}`, '1', 'EX', ALERT_EVERY_S, 'NX'))) return { sent: 0, error: 'repetido' };
    try {
      const sender = cfg.alert_sender_agent;
      const senderCfg = integrationOf((await deps.agentFor(sender)).raw);
      if (senderCfg?.channel !== 'sendgreen') throw new Error(`O agente "${sender}" não usa o canal Sendgreen.`);
      const sg = await sendgreenFor(sender, senderCfg);
      const name = (await deps.agentFor(kitKey)).raw.agent?.name ?? kitKey;
      const body = `🚨 *${name}*\n${text}`;
      let sent = 0;
      let error: string | undefined;
      for (const p of phones) {
        await redis.sadd(ALERT_PHONES_KEY, p); // resposta da equipe ao alerta não vira conversa com a IA
        try { await sg.sendText(p, body); sent++; } catch (e) { error = (e as Error).message; console.error(`[alerta ${kitKey}] ${p}`, e); }
      }
      return { sent, error };
    } catch (e) {
      console.error(`[alerta ${kitKey}]`, e);
      return { sent: 0, error: (e as Error).message };
    }
  }

  /** Notificação no celular de quem ligou os avisos no painel. Em segundo plano: não atrasa o atendimento. */
  function pushError(kitKey: string, phone: string, reason: string, status = ''): void {
    if (!deps.pushError) return;
    deps.agentFor(kitKey)
      .then(({ raw }) => deps.pushError!({ kitKey, agentName: raw.agent?.name ?? kitKey, phone, reason, status }))
      .catch((e) => console.error(`[push ${kitKey}]`, e));
  }

  /** Card numa etapa da IA → EM ATENDIMENTO (stage_map.em_atendimento), com comentário. true = moveu. */
  async function moveToTeam(bx: Bitrix, cfg: IntegrationConfig, leadId: string, note: string, lead?: Record<string, any> | null): Promise<boolean> {
    const target = cfg.stage_map.em_atendimento;
    const iaStages = cfg.active_stages.length ? cfg.active_stages : [cfg.stage_map.ia_atendimento].filter(Boolean);
    if (!target || !iaStages.length) return false;
    const l = lead ?? (await bx.getLead(leadId));
    if (!l || !iaStages.includes(String(l.STATUS_ID))) return false;
    await bx.updateLead(leadId, { STATUS_ID: target });
    await bx.comment(leadId, note).catch(() => {});
    return true;
  }

  const oneLine = (s: string, max = 300) => s.replace(/\s+/g, ' ').trim().slice(0, max);

  /**
   * A IA falhou numa conversa real. Bitrix: IA sai da conversa, card de ATENDIMENTO IA vai para EM ATENDIMENTO,
   * responsável avisado no sino. Sempre: alerta no WhatsApp da equipe. true = tratou (o turno só para);
   * false = Sendgreen (segue o fallback do agente). Nunca lança.
   */
  async function reportFailure(s: Session, why: string): Promise<boolean> {
    try {
      const live = s.live;
      if (!live) return false;
      const cfg = integrationOf((await deps.agentFor(live.kitKey)).raw);
      if (!cfg) return false;
      const reason = oneLine(why);
      const leadId = live.channel !== 'sendgreen' ? live.leadId : null;
      let status = '';
      if (leadId) {
        const base = await deps.baseContext(s);
        if (s.state.status === 'active') await base.store.saveState({ status: 'handed_off', handoffReason: 'error' });
        await base.pipeline.emitEvent({ kind: 'info', message: `❌ IA parou por erro e passou o lead para a equipe: ${reason}` });
        try {
          const { bx } = await clientsFor(live.kitKey);
          const moved = await moveToTeam(bx, cfg, leadId, `❌ IA parou por erro e saiu da conversa: ${reason}\nCard movido para EM ATENDIMENTO.`);
          status = moved ? 'Card movido para EM ATENDIMENTO.' : 'Card já estava fora de ATENDIMENTO IA.';
          if (cfg.notify_responsible) await bx.notifyResponsible(leadId, '❌ A IA deu erro nesta conversa e saiu. Assuma o atendimento.').catch(() => {});
        } catch (e) {
          status = `Não consegui mover o card: ${oneLine((e as Error).message, 200)}`;
        }
        await deps.afterSend(s);
      }
      pushError(live.kitKey, s.phone, reason, status);
      const link = leadId && live.portal ? `${live.portal}/crm/lead/details/${leadId}/` : leadId ? `Lead ${leadId}` : '';
      await sendAlert(live.kitKey, cfg, [`❌ Erro na conversa com ${s.phone}`, reason, status, link].filter(Boolean).join('\n'), `conv:${s.phone}`);
      return !!leadId;
    } catch (e) {
      console.error('[integração] tratar falha', e);
      return false;
    }
  }

  /** Erro fora do turno (ao receber a mensagem): trata pela conversa, se existe; senão só alerta. */
  async function reportInboundFailure(kitKey: string, from: string, e: unknown): Promise<void> {
    const why = (e as Error)?.message ?? String(e);
    const phone = canonicalPhone(from);
    const s = phone ? await deps.sessions.get(liveSessionId(kitKey, phone)).catch(() => null) : null;
    if (s?.live) { await reportFailure(s, `Erro ao receber a mensagem: ${why}`); return; }
    const cfg = integrationOf((await deps.agentFor(kitKey)).raw);
    pushError(kitKey, phone, oneLine(why), 'A mensagem não foi respondida.');
    if (cfg) await sendAlert(kitKey, cfg, `❌ Erro ao receber mensagem de ${phone}\n${oneLine(why)}`, `in:${phone}`);
  }

  /** Integração desligada e a lead escreveu: card ainda em ATENDIMENTO IA vai para a equipe. */
  async function parkWhileDisabled(kitKey: string, cfg: IntegrationConfig, phone: string): Promise<void> {
    const { bx } = await clientsFor(kitKey);
    const id = await bx.findLeadByPhone(phone);
    if (!id) return;
    if (await moveToTeam(bx, cfg, id, '⏸️ IA desligada: lead escreveu e o card foi movido para EM ATENDIMENTO.')) {
      if (cfg.notify_responsible) await bx.notifyResponsible(id, '⏸️ A IA está desligada e o lead escreveu. Assuma o atendimento.').catch(() => {});
    }
  }

  /**
   * A integração foi desligada no painel: todos os cards de ATENDIMENTO IA vão para EM ATENDIMENTO e a equipe
   * recebe o alerta. Retorna o resumo (também vai no alerta).
   */
  async function onIntegrationDisabled(kitKey: string, by: string | null): Promise<string> {
    const cfg = integrationOf((await deps.agentFor(kitKey)).raw);
    if (!cfg || cfg.channel === 'sendgreen') return 'sem Bitrix';
    const iaStages = cfg.active_stages.length ? cfg.active_stages : [cfg.stage_map.ia_atendimento].filter(Boolean);
    let moved = 0;
    const failed: string[] = [];
    let summary: string;
    try {
      const { bx } = await clientsFor(kitKey);
      for (const st of iaStages) {
        for (const lead of await bx.leadsInStage(st)) {
          const id = String(lead.ID);
          try {
            if (await moveToTeam(bx, cfg, id, '⏸️ IA desligada no painel: card movido para EM ATENDIMENTO.', lead)) moved++;
          } catch (e) { failed.push(`${id} (${oneLine((e as Error).message, 80)})`); }
        }
      }
      summary = `${moved} lead(s) movido(s) de ATENDIMENTO IA para EM ATENDIMENTO.${failed.length ? ` Falhou: ${failed.slice(0, 10).join(', ')}` : ''}`;
    } catch (e) {
      summary = `Não consegui mover os cards: ${oneLine((e as Error).message, 200)}`;
    }
    await sendAlert(kitKey, cfg, `⏸️ IA desligada no painel${by ? ` por ${by}` : ''}.\n${summary}`);
    return summary;
  }

  // uma fila por conversa: mensagens seguidas do mesmo número não criam duas sessões
  const locks = new Map<string, Promise<unknown>>();
  function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    locks.set(key, next);
    next.finally(() => { if (locks.get(key) === next) locks.delete(key); }).catch(() => {});
    return next;
  }

  const allowedPhone = (cfg: IntegrationConfig, phone: string) => !cfg.test_phones.length || cfg.test_phones.some((p) => samePhone(p, phone));

  /** Nova conversa a partir do lead do CRM (dados do formulário viram dados conhecidos). */
  async function newLiveSession(kitKey: string, cfg: IntegrationConfig, bx: Bitrix, lead: Record<string, any>, phone: string): Promise<Session> {
    const known = leadKnownFields(lead, cfg, await bx.fields());
    const s = createSession(kitKey, phone, known);
    deleteSession(s.id); // o mapa em memória do simulador não guarda conversas reais
    s.id = liveSessionId(kitKey, phone);
    s.live = { kitKey, leadId: String(lead.ID), portal: bx.portal, startedAt: new Date().toISOString() };
    const stage = kitStageFor(cfg, lead.STATUS_ID);
    s.state.crmStage = stage;
    s.crm.stageId = stage;
    await deps.sessions.delete(s.id).catch(() => {});
    await deps.sessions.add(s);
    return s;
  }

  /** Nova conversa a partir do contato do Sendgreen (nome e campos personalizados viram dados conhecidos). */
  async function newSendgreenSession(kitKey: string, cfg: IntegrationConfig, contact: SendgreenContact | null, phone: string, provider: string | null): Promise<Session> {
    const s = createSession(kitKey, phone, sendgreenKnownFields(contact, cfg));
    deleteSession(s.id);
    s.id = liveSessionId(kitKey, phone);
    s.live = {
      kitKey, leadId: contact?.id != null ? String(contact.id) : null, portal: null, startedAt: new Date().toISOString(),
      channel: 'sendgreen', provider,
    };
    const stage = contact?.kanban_stage ? kitStageFor(cfg, String(contact.kanban_stage.id)) : null;
    s.state.crmStage = stage;
    s.crm.stageId = stage;
    await deps.sessions.delete(s.id).catch(() => {});
    await deps.sessions.add(s);
    return s;
  }

  async function findLead(bx: Bitrix, phone: string): Promise<Record<string, any> | null> {
    // o Canal Aberto cria o lead quando a 1ª mensagem chega: espera um pouco se ainda não existe
    for (let i = 0; i < 3; i++) {
      const id = await bx.findLeadByPhone(phone);
      if (id) return bx.getLead(id);
      await new Promise((r) => setTimeout(r, 4000));
    }
    return null;
  }

  // só o servidor no log: o link de anexo do Bitrix leva a credencial do webhook
  const hostOf = (url: string) => { try { return new URL(url).host; } catch { return 'link inválido'; } };

  async function storeMedia(kitKey: string, url: string, fallbackMime: string): Promise<{ path: string; data: Buffer; mime: string } | null> {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) {
        console.warn(`[integração ${kitKey}] mídia: download ${r.status} de ${hostOf(url)}`);
        return null;
      }
      const data = Buffer.from(await r.arrayBuffer());
      const mime = (r.headers.get('content-type') ?? fallbackMime).split(';')[0].trim();
      const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin';
      const path = `live/${kitKey}/${Date.now()}-${randomBytes(3).toString('hex')}.${ext}`;
      await putObject(path, data, mime);
      return { path, data, mime };
    } catch (e) {
      console.warn(`[integração ${kitKey}] mídia: falha ao baixar de ${hostOf(url)}: ${(e as Error).message}`);
      return null;
    }
  }

  /** Mensagem da lead → registro na Session (arquivo baixado/transcrito quando o link vem no webhook). */
  async function appendInbound(
    s: Session, kitKey: string, msg: InboundMessage, chatUrl?: () => Promise<string | null>,
  ): Promise<SimMessage> {
    const base: Partial<StoredMessage> = { externalId: msg.id || null };
    /** Baixa pelo link do webhook; sem link (ou falhou), pelo link que o Fale Fácil postou no chat do Bitrix. */
    const fetchMedia = async (fallbackMime: string) => {
      const direct = msg.media?.url ? await storeMedia(kitKey, msg.media.url, fallbackMime) : null;
      if (direct || !chatUrl) return direct;
      for (let i = 0; i < MEDIA_CHAT_TRIES; i++) {
        let denied = false;
        const u = await chatUrl().catch((e) => {
          console.warn(`[integração ${kitKey}] mídia no chat do Bitrix: ${(e as Error).message}`);
          denied = /access|acesso|permissão/i.test((e as Error).message);
          return null;
        });
        if (denied) return null; // esperar não resolve falta de acesso
        if (u) return storeMedia(kitKey, u, fallbackMime);
        if (i < MEDIA_CHAT_TRIES - 1) await new Promise((r) => setTimeout(r, MEDIA_CHAT_WAIT_MS));
      }
      console.warn(`[integração ${kitKey}] mídia ${msg.type} não achada no chat do Bitrix (${msg.id})`);
      return null;
    };
    const push = (m: Partial<SimMessage>) => {
      const full = { direction: 'inbound', role: 'user', createdAt: new Date().toISOString(), body: '', ...base, ...m, id: String(++s.seq).padStart(8, '0') } as SimMessage;
      s.messages.push(full);
      return full;
    };
    if (msg.type === 'text') return push({ type: 'text', body: msg.text });
    if (msg.type === 'audio') {
      const f = await fetchMedia(msg.media?.mime ?? 'audio/ogg');
      const m = push({ type: 'audio', mediaPath: f?.path ?? null });
      if (f) {
        const t = await deps.transcribe(kitKey, f.data, f.mime);
        m.transcript = t.text;
        if (t.seconds) s.audioUsage.push({ model: t.model ?? 'whisper', seconds: t.seconds, messageId: m.id });
      }
      return m;
    }
    if (msg.type === 'image' || msg.type === 'document' || msg.type === 'video') {
      const f = await fetchMedia(msg.media?.mime ?? 'application/octet-stream');
      const type = msg.type === 'document' && f && !/pdf/.test(f.mime) && f.mime.startsWith('image/') ? 'image' : msg.type;
      const m = push({ type, body: msg.text, mediaPath: f?.path ?? null }) as SimMessage & { fileName?: string };
      if (msg.media?.filename) m.fileName = msg.media.filename;
      return m;
    }
    return push({ type: msg.type === 'reaction' ? 'reaction' : 'sticker', body: msg.text });
  }

  /** Registra (uma vez seguida) que a IA ficou calada porque o card está com a equipe. */
  async function noteTeamHandling(s: Session, ctx: TurnContext): Promise<void> {
    const lastEvent = [...s.messages].reverse().find((m) => m.role === 'event');
    const ev = lastEvent?.event;
    if (ev && 'message' in ev && ev.message === TEAM_HANDLING_NOTE) return;
    await ctx.pipeline.emitEvent({ kind: 'info', message: TEAM_HANDLING_NOTE });
  }

  /**
   * Mensagem da lead. `sg` = veio do Sendgreen (contato e provedor do número); sem ele, Fale Fácil + Bitrix.
   * Cada webhook só vale para o agente configurado com o seu canal.
   */
  async function handleInbound(kitKey: string, msg: InboundMessage, sg?: { contact: SendgreenContact | null; provider: string | null }): Promise<void> {
    if (msg.fromMe || msg.isGroup || !msg.from) return;
    if (msg.id && !(await redis.set(`ff:msg:${msg.id}`, '1', 'EX', 2 * 86400, 'NX'))) return; // repetido
    const { raw, agent } = await deps.agentFor(kitKey);
    const cfg = integrationOf(raw);
    if (!cfg) return;
    if ((cfg.channel === 'sendgreen') !== !!sg) return; // webhook de outro canal
    const phone = canonicalPhone(msg.from);
    if (!phone || !allowedPhone(cfg, phone)) return;
    if (!cfg.enabled) {
      // IA desligada: o card não pode ficar parado em ATENDIMENTO IA sem ninguém responder
      if (!sg) await withLock(`${kitKey}:${phone}`, () => parkWhileDisabled(kitKey, cfg, phone));
      return;
    }
    if (sg && (await redis.sismember(ALERT_PHONES_KEY, phone))) return; // equipe respondendo o alerta

    await withLock(`${kitKey}:${phone}`, async () => {
      let s = await deps.sessions.get(liveSessionId(kitKey, phone));
      let opened = false;
      let movedToIa = false;
      /** Aviso no sino do Bitrix para o responsável (só Fale Fácil + Bitrix). */
      let notify: ((text: string) => Promise<void>) | undefined;
      let chatUrl: (() => Promise<string | null>) | undefined;
      if (sg) {
        if (!s) {
          s = await newSendgreenSession(kitKey, cfg, sg.contact, phone, sg.provider);
          opened = true;
        }
      } else {
        const clients = await clientsFor(kitKey);
        if (!s) {
          const lead = await findLead(clients.bx, phone);
          if (!lead) {
            console.warn(`[integração ${kitKey}] ${phone}: lead não encontrado no Bitrix, mensagem ignorada`);
            return;
          }
          s = await newLiveSession(kitKey, cfg, clients.bx, lead, phone);
          opened = true;
          // automação do CRM já mandou o template: entra no histórico (a IA sabe o que foi dito)
          if (cfg.opening_mode === 'external' && (await clients.bx.sentByAutomation(lead.ID).catch(() => false))) {
            const tpl = openingTemplate(agent);
            const base = await deps.baseContext(s);
            await base.channel.sendText(tpl ? templateHistoryText(tpl, s.customFields) : OPENING_FALLBACK_LINE);
            await base.store.saveState({ openedByTemplate: true });
          }
        }
        if (s.live?.leadId) movedToIa = await openIaStage(clients.bx, cfg, s.live.leadId);
        const leadId = s.live?.leadId;
        if (leadId && cfg.notify_responsible) notify = (text) => clients.bx.notifyResponsible(leadId, text);
        if (leadId && msg.media && msg.id) {
          // só entra no chat para ler o anexo se a conversa ainda é da IA (não aparece no chat que a equipe assumiu)
          let mine: boolean | null = s.state.status === 'active' ? null : false;
          chatUrl = async () => {
            if (mine === null) {
              const lead = await clients.bx.getLead(leadId);
              mine = !!lead && (!cfg.active_stages.length || cfg.active_stages.includes(String(lead.STATUS_ID)));
            }
            return clients.bx.mediaUrlInChat(leadId, msg.id, mine);
          };
        }
      }
      const m = await appendInbound(s, kitKey, msg, chatUrl);
      const ctx = await liveContext(s, await deps.baseContext(s));
      const avisar = async (text: string) => {
        await notify?.(text).catch((e) => ctx.pipeline.emitEvent({ kind: 'info', message: `⚠️ Bitrix (avisar responsável): ${(e as Error).message.slice(0, 200)}` }));
      };
      /** Lead escreveu e a IA não vai responder: avisa o responsável (no máximo 1 aviso a cada 5 min por conversa). */
      const avisarEquipe = async () => {
        if (!notify || m.type === 'reaction') return;
        if (!(await redis.set(`bx:notify:${kitKey}:${phone}`, '1', 'EX', TEAM_NOTIFY_EVERY_S, 'NX'))) return;
        const said = (m.body || m.transcript || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        await avisar(`💬 O lead mandou mensagem e aguarda a equipe${said ? `: "${said}"` : ' (arquivo, áudio ou figurinha).'}`);
      };
      if (s.state.status !== 'active') { await avisarEquipe(); await deps.afterSend(s); return; } // equipe atendendo
      // card fora de ATENDIMENTO IA = a equipe assumiu: a IA não responde e não marca "+IA atendendo"
      if (!(await ctx.pipeline.isInOnboarding())) {
        await noteTeamHandling(s, ctx);
        await avisarEquipe();
        await deps.afterSend(s);
        return;
      }
      if (opened && s.state.openedByTemplate) await fireCrm(ctx, 'atendimento_iniciado');
      if (opened || movedToIa) await avisar('🤖 O lead respondeu no WhatsApp e a IA começou o atendimento.');
      const decision = await intake(ctx, m, true);
      await deps.afterSend(s);
      if (decision === 'schedule') deps.scheduleTurn(s, Math.max(1, agent.debounce_seconds) * 1000);
    });
  }

  /** Lead entrou no CRM (motor abre a conversa com o template). */
  async function handleLeadEvent(kitKey: string, leadId: string): Promise<string> {
    const { raw, agent } = await deps.agentFor(kitKey);
    const cfg = integrationOf(raw);
    if (!cfg?.enabled) return 'integração desligada';
    if (cfg.opening_mode !== 'engine') return 'abertura feita pela automação do CRM (modo externo)';
    const tpl = openingTemplate(agent);
    if (!tpl) return 'sem template de abertura';
    const clients = await clientsFor(kitKey);
    if (!clients.ff) return 'sem API key do Fale Fácil: o motor não consegue enviar o template (use a automação do CRM)';
    const lead = await clients.bx.getLead(leadId);
    if (!lead) return 'lead não encontrado';
    const raw0 = lead.PHONE?.[0]?.VALUE;
    const phone = canonicalPhone(raw0);
    if (!phone) {
      await clients.bx.comment(leadId, '⚠️ IA: lead sem telefone, atendimento não iniciado.').catch(() => {});
      return 'lead sem telefone';
    }
    if (!allowedPhone(cfg, phone)) return 'telefone fora da lista de teste';
    return withLock(`${kitKey}:${phone}`, async () => {
      const cur = await deps.sessions.get(liveSessionId(kitKey, phone));
      if (cur?.live?.leadId === String(lead.ID) && cur.state.openedByTemplate) return 'já iniciado';
      const s = await newLiveSession(kitKey, cfg, clients.bx, lead, phone);
      await openWithTemplate(await liveContext(s, await deps.baseContext(s)), tpl);
      await deps.afterSend(s);
      return 'template enviado';
    });
  }

  // ---------- webhooks (públicos) ----------

  router.post('/hooks/falefacil/:hook', async (req, res) => {
    const kitKey = await kitKeyByHookToken(String(req.params.hook));
    if (!kitKey) return res.sendStatus(404);
    const sec = await getSecrets(kitKey);
    const got = String(req.get('x-webhook-token') ?? '');
    if (sec.falefacil_webhook_token && !safeEq(got, sec.falefacil_webhook_token)) return res.sendStatus(403);
    rememberBase(req);
    res.sendStatus(200); // responde já (limite de 10 s do Fale Fácil); processa em seguida
    const msg = normalizeWebhook(req.body);
    if (!msg) return;
    if (msg.media && !msg.media.url) {
      // diagnóstico: mídia sem link no webhook (a IA não consegue abrir o arquivo)
      const b: any = req.body ?? {};
      console.warn(`[integração ${kitKey}] mídia ${msg.type} sem URL. Chaves: raiz=${Object.keys(b).join(',')} msg=${Object.keys(b.message ?? b.event?.Message ?? {}).join(',')} file_url=${JSON.stringify(b.file_url ?? null)}`);
    }
    handleInbound(kitKey, msg).catch((e) => {
      console.error(`[integração ${kitKey}] mensagem de ${msg.from}`, e);
      return reportInboundFailure(kitKey, msg.from, e);
    }).catch((e) => console.error(`[integração ${kitKey}] alerta de erro`, e));
  });

  /**
   * Alguém da equipe respondeu pelo Sendgreen (inbox ou celular): a IA sai da conversa e o card vai para a etapa
   * do marco "humano_assumiu" (só se ainda estava numa etapa da IA: card que a equipe já moveu fica onde está).
   */
  async function handleHumanReply(kitKey: string, ev: SendgreenEvent): Promise<void> {
    const phone = canonicalPhone(ev.contact?.phone ?? '');
    if (!phone) return;
    await withLock(`${kitKey}:${phone}`, async () => {
      let s = await deps.sessions.get(liveSessionId(kitKey, phone));
      if (!s) {
        // a equipe falou primeiro (antes de qualquer mensagem do contato chegar ao motor): a conversa já
        // nasce pausada, senão a IA entraria quando o contato respondesse
        const { raw } = await deps.agentFor(kitKey);
        const cfg = integrationOf(raw);
        if (!cfg || cfg.channel !== 'sendgreen' || !allowedPhone(cfg, phone)) return;
        s = await newSendgreenSession(kitKey, cfg, ev.contact, phone, ev.account?.provider ?? null);
      }
      if (!s.live || s.live.humanTookOver) return;
      s.live.humanTookOver = true;
      const base = await deps.baseContext(s);
      const who = ev.message?.sender_name ? `${ev.message.sender_name} respondeu` : 'a equipe respondeu pelo celular';
      // a IA pode já ter encerrado (perguntas respondidas): a conversa fica como está, só o card anda
      if (s.state.status === 'active') {
        await base.store.saveState({ status: 'handed_off', handoffReason: 'human_takeover' });
        await base.pipeline.emitEvent({ kind: 'info', message: `⏸️ IA pausada: ${who} no WhatsApp.` });
      }
      try {
        await moveOnTakeover(kitKey, s, base, `Equipe assumiu: ${who} no WhatsApp.`);
      } catch (e) {
        await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Sendgreen (equipe assumiu): ${(e as Error).message.slice(0, 200)}` });
      }
      await deps.afterSend(s);
    });
  }

  async function moveOnTakeover(kitKey: string, s: Session, base: TurnContext, note: string): Promise<void> {
    const { raw, agent } = await deps.agentFor(kitKey);
    const cfg = integrationOf(raw);
    if (!cfg?.enabled || !crmActionFor(agent, 'humano_assumiu')) return;
    const contact = await (await sendgreenFor(kitKey, cfg)).lookup(s.phone);
    if (!inAiStage(contact, cfg)) return;
    await fireCrm(await liveContext(s, base), 'humano_assumiu', note);
  }

  router.post('/hooks/sendgreen/:hook', async (req, res) => {
    const kitKey = await kitKeyByHookToken(String(req.params.hook));
    if (!kitKey) return res.sendStatus(404);
    const sec = await getSecrets(kitKey);
    const raw: Buffer | undefined = (req as any).rawBody;
    if (!sec.sendgreen_signing_secret || !raw || !validSignature(raw, req.get('x-hub-signature-256'), sec.sendgreen_signing_secret)) {
      return res.status(401).json({ error: 'assinatura inválida' });
    }
    rememberBase(req);
    const ev = req.body as SendgreenEvent;
    res.json({ ok: true, kit: kitKey }); // responde já; processa em seguida
    if (ev.event === 'message.sent_by_human') {
      handleHumanReply(kitKey, ev).catch((e) => console.error(`[sendgreen ${kitKey}] resposta humana`, e));
      return;
    }
    const msg = sendgreenInbound(ev);
    if (!msg) return;
    handleInbound(kitKey, msg, { contact: ev.contact, provider: ev.account?.provider ?? null })
      .catch((e) => {
        console.error(`[sendgreen ${kitKey}] mensagem de ${msg.from}`, e);
        return reportInboundFailure(kitKey, msg.from, e);
      }).catch((e) => console.error(`[sendgreen ${kitKey}] alerta de erro`, e));
  });

  router.all('/hooks/bitrix/:hook/lead', express.urlencoded({ extended: true }), async (req, res) => {
    const kitKey = await kitKeyByHookToken(String(req.params.hook));
    if (!kitKey) return res.sendStatus(404);
    rememberBase(req);
    const body: any = req.body ?? {};
    const id = String(req.query.id ?? body.id ?? body.data?.FIELDS?.ID ?? body['data[FIELDS][ID]'] ?? '').replace(/\D/g, '');
    if (!id) return res.status(400).json({ error: 'id do lead ausente (use ?id={{ID}})' });
    try {
      res.json({ ok: true, result: await handleLeadEvent(kitKey, id) });
    } catch (e) {
      console.error(`[integração ${kitKey}] lead ${id}`, e);
      res.status(500).json({ error: (e as Error).message });
    }
  });

  router.get('/pub/f/:exp/:sig/*key', async (req, res) => {
    const exp = String(req.params.exp);
    const key = ([] as string[]).concat((req.params as any).key ?? []).join('/');
    if (Number(exp) * 1000 < Date.now() || !safeEq(String(req.params.sig), sign(exp, key))) return res.sendStatus(403);
    await sendObject(key, req, res);
  });

  // ---------- painel (admin) ----------

  const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
    (req: express.Request, res: express.Response, next: express.NextFunction) => fn(req, res).catch(next);

  async function info(kitKey: string, req: express.Request) {
    await deps.agentFor(kitKey); // 404 se não existe
    const sec = await getSecrets(kitKey);
    const origin = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
    return {
      secrets: maskedSecrets(sec),
      urls: {
        falefacil_webhook: `${origin}/hooks/falefacil/${sec.hook_token}`,
        bitrix_lead_webhook: `${origin}/hooks/bitrix/${sec.hook_token}/lead?id={{ID}}`,
        sendgreen_webhook: `${origin}/hooks/sendgreen/${sec.hook_token}`,
      },
      public_base: PUBLIC_BASE || null,
    };
  }

  router.get('/api/agents/:key/integration', wrap(async (req, res) => {
    rememberBase(req);
    res.json(await info(String(req.params.key), req));
  }));

  router.put('/api/agents/:key/integration/secrets', wrap(async (req, res) => {
    const key = String(req.params.key);
    const b = req.body ?? {};
    try {
      if (b.bitrix_webhook_url) b.bitrix_webhook_url = normalizeWebhookUrl(String(b.bitrix_webhook_url));
      if (b.sendgreen_api_url) b.sendgreen_api_url = normalizeApiUrl(String(b.sendgreen_api_url));
    } catch (e) { return res.status(400).json({ error: (e as Error).message }); }
    await setSecrets(key, {
      falefacil_api_key: b.falefacil_api_key, falefacil_webhook_token: b.falefacil_webhook_token, bitrix_webhook_url: b.bitrix_webhook_url,
      sendgreen_api_url: b.sendgreen_api_url, sendgreen_api_key: b.sendgreen_api_key, sendgreen_signing_secret: b.sendgreen_signing_secret,
    });
    res.json(await info(key, req));
  }));

  router.post('/api/agents/:key/integration/regenerate', wrap(async (req, res) => {
    const key = String(req.params.key);
    await regenerateHookToken(key);
    res.json(await info(key, req));
  }));

  /** Testa as duas pontas: conexão do Fale Fácil e acesso ao Bitrix. */
  router.post('/api/agents/:key/integration/test', wrap(async (req, res) => {
    const kitKey = String(req.params.key);
    const sec = await getSecrets(kitKey);
    const out: Record<string, { ok: boolean; detail: string }> = {};
    const cfg = integrationOf((await deps.agentFor(kitKey)).raw);
    if (cfg?.channel === 'sendgreen') {
      try {
        const c = await (await sendgreenFor(kitKey, cfg)).catalog();
        const acc = c.accounts.find((a) => a.id === cfg.sendgreen_account_id);
        out.sendgreen = acc
          ? { ok: true, detail: `${acc.display_name ?? ''} ${acc.phone_number ?? ''} · ${acc.provider ?? ''} · ${c.stages.length} etapas · ${c.labels.length} etiquetas` }
          : { ok: false, detail: `Conta ${cfg.sendgreen_account_id} não encontrada no Sendgreen` };
      } catch (e) { out.sendgreen = { ok: false, detail: (e as Error).message }; }
      out.assinatura = sec.sendgreen_signing_secret ? { ok: true, detail: 'segredo salvo' } : { ok: false, detail: 'segredo de assinatura não salvo' };
      return res.json(out);
    }
    if (sec.falefacil_api_key) {
      try {
        const st: any = await faleFacil(sec.falefacil_api_key).status();
        out.falefacil = { ok: st.status === 'connected' || st.status === 'active', detail: `${st.phone ?? ''} · ${st.provider ?? ''} · ${st.status ?? ''}` };
      } catch (e) { out.falefacil = { ok: false, detail: (e as Error).message }; }
    } else if (cfg?.send_via === 'bitrix') out.falefacil = { ok: true, detail: 'sem API key (opcional): tudo sai pelo chat do Bitrix, sem reserva e sem template' };
    else out.falefacil = { ok: false, detail: 'API key não salva' };
    if (sec.bitrix_webhook_url) {
      try {
        const bx = bitrix(sec.bitrix_webhook_url);
        const r: any = await bx.call('crm.status.list', { filter: { ENTITY_ID: 'STATUS' } });
        const has: string[] = (await bx.call('scope')).result ?? [];
        const missing = Object.entries(BITRIX_SCOPES).filter(([k]) => !has.includes(k)).map(([, name]) => name);
        out.bitrix = missing.length
          ? { ok: false, detail: `falta permissão no webhook: ${missing.join(', ')}` }
          : { ok: true, detail: `${(r.result ?? []).length} etapas de lead · permissões ok` };
      } catch (e) { out.bitrix = { ok: false, detail: (e as Error).message }; }
    } else out.bitrix = { ok: false, detail: 'Webhook não salvo' };
    res.json(out);
  }));

  /** Manda um alerta de teste para os telefones de alerta (configuração salva). */
  router.post('/api/agents/:key/integration/alert-test', wrap(async (req, res) => {
    const kitKey = String(req.params.key);
    const cfg = integrationOf((await deps.agentFor(kitKey)).raw);
    if (!cfg) return res.status(400).json({ error: 'Agente sem integração configurada.' });
    const r = await sendAlert(kitKey, cfg, '✅ Teste: este número vai receber os alertas de erro da IA.');
    if (!r.sent) return res.status(400).json({ error: r.error ?? 'Nada enviado.' });
    res.json({ ok: true, sent: r.sent, error: r.error ?? null });
  }));

  /** Etapas, etiquetas, usuários e contas do Sendgreen para os seletores do painel. */
  router.get('/api/agents/:key/integration/sendgreen-catalog', wrap(async (req, res) => {
    const kitKey = String(req.params.key);
    const cfg = integrationOf((await deps.agentFor(kitKey)).raw);
    const sec = await getSecrets(kitKey);
    if (!sec.sendgreen_api_url || !sec.sendgreen_api_key) return res.status(400).json({ error: 'Salve a URL da API e a chave do Sendgreen primeiro.' });
    try {
      res.json(await sendgreen(sec.sendgreen_api_url, sec.sendgreen_api_key, cfg?.sendgreen_account_id ?? 0).catalog());
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  }));

  /** Etapas, usuários, campos e filas do Bitrix para os seletores do painel. */
  router.get('/api/agents/:key/integration/catalog', wrap(async (req, res) => {
    const sec = await getSecrets(String(req.params.key));
    if (!sec.bitrix_webhook_url) return res.status(400).json({ error: 'Salve o webhook do Bitrix primeiro.' });
    try {
      res.json(await bitrix(sec.bitrix_webhook_url).catalog());
    } catch (e) {
      res.status(e instanceof BitrixError ? 502 : 500).json({ error: (e as Error).message });
    }
  }));

  /** Templates aprovados na conta (só para conferir nome/texto; o cadastro é manual). */
  router.get('/api/agents/:key/integration/templates', wrap(async (req, res) => {
    const sec = await getSecrets(String(req.params.key));
    if (!sec.falefacil_api_key) return res.status(400).json({ error: 'Salve a API key do Fale Fácil primeiro.' });
    try { res.json({ templates: await faleFacil(sec.falefacil_api_key).listTemplates() }); } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  }));

  /** Conversas reais do agente (monitor). */
  router.get('/api/agents/:key/integration/conversations', wrap(async (req, res) => {
    // só conversas com atividade no período (padrão: hoje, desde a meia-noite de Brasília)
    const days = Math.min(LIVE_LOG_TTL_DAYS, Math.max(1, Number(req.query.days) || 1));
    const docs = await PlaygroundSessionModel.find({
      agentId: String(req.params.key), 'data.live': { $type: 'object' }, updatedAt: { $gte: startOfDayBR(days - 1) },
    })
      .sort({ updatedAt: -1 }).limit(100).lean();
    res.json({
      conversations: docs.map((d) => {
        const s = d.data as Omit<Session, 'id'>;
        const last = [...(s.messages ?? [])].reverse().find((m) => m.role !== 'event');
        return {
          id: d._id, phone: d.phone, leadId: s.live?.leadId ?? null,
          leadUrl: s.live?.leadId && s.live.portal ? `${s.live.portal}/crm/lead/details/${s.live.leadId}/` : null,
          status: s.state?.status, classification: s.state?.classification ?? null, stage: s.crm?.stageId ?? null,
          messages: (s.messages ?? []).filter((m) => m.role !== 'event').length,
          last: last ? { role: last.role, body: (last.transcript ?? last.body ?? '').slice(0, 140), type: last.type } : null,
          updatedAt: d.updatedAt,
        };
      }),
    });
  }));

  /**
   * Relatório dos últimos N dias (máx. 7, o tempo que o log fica guardado): leads criados no Bitrix
   * × conversas registradas (o lead respondeu? a IA atuou?). Período conta da meia-noite (Brasília): days=1 = só hoje.
   * Leads criados antes do período ficam de fora, mesmo que tenham conversado nele.
   * Sendgreen (sem Bitrix): a lista são as conversas com movimento no período.
   */
  router.get('/api/agents/:key/integration/report', wrap(async (req, res) => {
    const kitKey = String(req.params.key);
    const { raw } = await deps.agentFor(kitKey);
    const days = Math.min(LIVE_LOG_TTL_DAYS, Math.max(1, Number(req.query.days) || 1));
    // "Zerar a partir de agora" no painel: o relatório conta só depois do clique (nada é apagado)
    const resetRaw = await redis.get(reportResetKey(kitKey));
    const resetAt = resetRaw ? new Date(Number(resetRaw)) : null;
    const dayStart = startOfDayBR(days - 1);
    const since = resetAt && resetAt > dayStart ? resetAt : dayStart;
    const fromLogs = async (bitrixError: string | null) => {
      const active = await LiveLogModel.find({ kitKey, lastAt: { $gte: since } }, { messages: 0 }).lean();
      const rows = rowsFromLogs(active, raw.agent?.crm?.stages ?? []);
      res.json({
        source: 'log', days, since, bitrixError, resetAt: since === resetAt ? resetAt : null,
        totals: {
          leads: rows.length,
          replied: rows.filter((r) => r.conversations.some((c) => c.inbound > 0)).length,
          aiActed: rows.filter((r) => r.conversations.some((c) => c.aiReplies > 0)).length,
          conversations: active.filter((l) => l.startedAt >= since).length,
        },
        leads: rows,
      });
    };
    if (integrationOf(raw)?.channel === 'sendgreen') return fromLogs(null);
    const logs = await LiveLogModel.find({ kitKey, startedAt: { $gte: since } }, { messages: 0 }).sort({ startedAt: -1 }).lean();
    const byLead = new Map<string, ReturnType<typeof logSummary>[]>();
    for (const l of logs) if (l.leadId) byLead.set(l.leadId, [...(byLead.get(l.leadId) ?? []), logSummary(l)]);

    let leads: Record<string, any>[] = [];
    let bitrixError: string | null = null;
    let stageNames: Record<string, string> = {};
    let portal: string | null = null;
    const sec = await getSecrets(kitKey);
    if (sec.bitrix_webhook_url) {
      try {
        const bx = bitrix(sec.bitrix_webhook_url);
        portal = bx.portal;
        const [list, st] = await Promise.all([
          bx.recentLeads(since, 1000),
          bx.call('crm.status.list', { filter: { ENTITY_ID: 'STATUS' } }).catch(() => ({ result: [] })),
        ]);
        leads = list;
        stageNames = Object.fromEntries(((st as any).result ?? []).map((s: any) => [String(s.STATUS_ID), String(s.NAME)]));
      } catch (e) { bitrixError = (e as Error).message; }
    } else bitrixError = 'Webhook do Bitrix não salvo.';
    if (bitrixError) return fromLogs(bitrixError);

    const rows = leads.map((l) => {
      const id = String(l.ID);
      const convs = byLead.get(id) ?? [];
      byLead.delete(id);
      return {
        leadId: id,
        leadUrl: portal ? `${portal}/crm/lead/details/${id}/` : null,
        name: [l.NAME, l.LAST_NAME].filter((x) => x && String(x).trim()).join(' ').trim() || String(l.TITLE ?? ''),
        phone: canonicalPhone(l.PHONE?.[0]?.VALUE) || (l.PHONE?.[0]?.VALUE ?? null),
        createdAt: l.DATE_CREATE,
        bitrixStage: stageNames[String(l.STATUS_ID)] ?? String(l.STATUS_ID ?? ''),
        conversations: convs,
      };
    });
    res.json({
      source: 'bitrix', days, since, bitrixError, resetAt: since === resetAt ? resetAt : null,
      totals: {
        leads: rows.length,
        replied: rows.filter((r) => r.conversations.some((c) => c.inbound > 0)).length,
        aiActed: rows.filter((r) => r.conversations.some((c) => c.aiReplies > 0)).length,
        conversations: rows.reduce((n, r) => n + r.conversations.length, 0),
      },
      leads: rows,
    });
  }));

  /** Zera o relatório do dia a partir de agora (POST) ou desfaz (DELETE). Não apaga log nem conversa. */
  router.post('/api/agents/:key/integration/report/reset', wrap(async (req, res) => {
    const kitKey = String(req.params.key);
    await deps.agentFor(kitKey);
    const now = Date.now();
    await redis.set(reportResetKey(kitKey), String(now), 'EX', 8 * 86400); // vale até sair da janela de 7 dias
    res.json({ resetAt: new Date(now) });
  }));
  router.delete('/api/agents/:key/integration/report/reset', wrap(async (req, res) => {
    await redis.del(reportResetKey(String(req.params.key)));
    res.json({ ok: true });
  }));

  /**
   * Relatório de custos das conversas reais iniciadas no período (datas de Brasília, `from`/`to` inclusivos,
   * padrão: últimos 30 dias): custo da IA (tokens + áudio), mensagens e desfecho (qualificada, desqualificada…).
   * Lê o `live_stats` (sem prazo de validade), não o log de 7 dias.
   */
  router.get('/api/agents/:key/integration/cost-report', wrap(async (req, res) => {
    const kitKey = String(req.params.key);
    const { agent } = await deps.agentFor(kitKey);
    await refreshFx();
    const { from, to } = periodBR(String(req.query.from ?? ''), String(req.query.to ?? ''));
    const docs = await LiveStatsModel.find({ kitKey, startedAt: { $gte: from, $lt: to } }).sort({ startedAt: -1 }).lean();
    const { rate } = fxInfo();
    const labels = new Map(agent.classification_labels.map((l) => [l.key, l]));

    const STEP: Record<string, string> = {
      extractor: 'Extrator', qualifier: 'Classificador', responder: 'Resposta', vision: 'Leitura de arquivo', transcription: 'Transcrição de áudio',
    };
    const byStep = new Map<string, { step: string; label: string; model: string; calls: number; input: number; output: number; cached: number; seconds: number; usd: number }>();
    const unpriced = new Set<string>();
    const byClass = new Map<string, { key: string; label: string; outcome: string; count: number }>();
    const byDay = new Map<string, { date: string; conversations: number; qualified: number; disqualified: number; usd: number }>();
    const T = { conversations: 0, replied: 0, aiActed: 0, inbound: 0, aiReplies: 0, outbound: 0, qualified: 0, disqualified: 0, team: 0, open: 0, noReply: 0, usd: 0, input: 0, output: 0, audioSeconds: 0 };

    const conversations = docs.map((d) => {
      let usd = 0;
      for (const u of d.usage ?? []) {
        const c = u.usd ?? tokensCostUsd(u.model, u);
        if (c === null) unpriced.add(u.model);
        usd += c ?? 0;
        const k = `${u.step}|${u.model}`;
        const g = byStep.get(k) ?? { step: u.step, label: STEP[u.step] ?? u.step, model: u.model, calls: 0, input: 0, output: 0, cached: 0, seconds: 0, usd: 0 };
        g.calls += u.calls; g.input += u.input; g.output += u.output; g.cached += u.cached; g.usd += c ?? 0;
        byStep.set(k, g);
        T.input += u.input; T.output += u.output;
      }
      for (const a of d.audio ?? []) {
        const c = a.usd ?? audioCostUsd(a.model, a.seconds);
        if (c === null) unpriced.add(a.model);
        usd += c ?? 0;
        const k = `transcription|${a.model}`;
        const g = byStep.get(k) ?? { step: 'transcription', label: STEP.transcription, model: a.model, calls: 0, input: 0, output: 0, cached: 0, seconds: 0, usd: 0 };
        g.seconds += a.seconds; g.usd += c ?? 0;
        byStep.set(k, g);
        T.audioSeconds += a.seconds;
      }

      const label = d.classification ? labels.get(d.classification) : undefined;
      const done = d.status === 'handed_off' || d.status === 'handing_off';
      const outcome =
        label?.outcome === 'disqualify' || d.handoffReason === 'disqualified' ? 'disqualified'
          : d.classification ? 'qualified'
            : done ? 'team'
              : d.inbound > 0 ? 'open' : 'no_reply';
      T.conversations++;
      if (d.inbound > 0) T.replied++;
      if (d.aiReplies > 0) T.aiActed++;
      T.inbound += d.inbound ?? 0; T.aiReplies += d.aiReplies ?? 0; T.outbound += d.outbound ?? 0; T.usd += usd;
      T[({ qualified: 'qualified', disqualified: 'disqualified', team: 'team', open: 'open', no_reply: 'noReply' } as const)[outcome]]++;
      if (d.classification) {
        const g = byClass.get(d.classification) ?? { key: d.classification, label: label?.label ?? d.classification, outcome, count: 0 };
        g.count++;
        byClass.set(d.classification, g);
      }
      const day = dateBR(d.startedAt);
      const g = byDay.get(day) ?? { date: day, conversations: 0, qualified: 0, disqualified: 0, usd: 0 };
      g.conversations++; g.usd += usd;
      if (outcome === 'qualified') g.qualified++;
      if (outcome === 'disqualified') g.disqualified++;
      byDay.set(day, g);

      return {
        id: d._id, leadId: d.leadId, leadUrl: d.leadUrl, name: d.name, phone: d.phone, startedAt: d.startedAt, lastAt: d.lastAt,
        outcome, classification: d.classification, classificationLabel: label?.label ?? d.classification, handoffReason: d.handoffReason,
        inbound: d.inbound ?? 0, aiReplies: d.aiReplies ?? 0, outbound: d.outbound ?? 0, usd, brl: usd * rate,
      };
    });

    const brl = (usd: number) => usd * rate;
    res.json({
      from: dateBR(from), to: dateBR(new Date(to.getTime() - 1)),
      fx: fxInfo(), prices: pricesInfo(), unpriced: [...unpriced],
      totals: {
        ...T, brl: brl(T.usd),
        perConversationBrl: T.conversations ? brl(T.usd) / T.conversations : 0,
        perAiConversationBrl: T.aiActed ? brl(T.usd) / T.aiActed : 0,
        perQualifiedBrl: T.qualified ? brl(T.usd) / T.qualified : 0,
      },
      byStep: [...byStep.values()].sort((a, b) => b.usd - a.usd).map((g) => ({ ...g, brl: brl(g.usd) })),
      byClassification: [...byClass.values()].sort((a, b) => b.count - a.count),
      byDay: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).map((g) => ({ ...g, brl: brl(g.usd) })),
      conversations,
    });
  }));

  /** Desempenho da IA no período + etapa e responsável atuais de cada lead no Bitrix (só leitura). */
  router.get('/api/agents/:key/integration/performance', wrap(async (req, res) => {
    const kitKey = String(req.params.key);
    const { raw, agent } = await deps.agentFor(kitKey);
    const { from, to } = periodBR(String(req.query.from ?? ''), String(req.query.to ?? ''));
    // sem filtro por createdAt: cada gravação da sessão (replaceOne) refaz essa data. O fim do período sai das mensagens.
    const docs = await PlaygroundSessionModel.find(
      { agentId: kitKey, 'data.live': { $type: 'object' }, updatedAt: { $gte: from } },
      { 'data.logs': 0 }, // prompts: pesado e não usado aqui
    ).lean();
    const found = docs.flatMap((d) => {
      const row = performanceRow(d.data.messages ?? [], d.data.state ?? {}, agent.classification_labels, from, to);
      return row ? [{ d, row }] : [];
    });

    const cfg = integrationOf(raw);
    const sec = await getSecrets(kitKey);
    let crm = new Map<string, LeadNow>();
    let crmError: string | null = null;
    if (cfg?.crm !== 'sendgreen' && sec.bitrix_webhook_url) {
      try {
        const ids = [...new Set(found.map(({ d }) => d.data.live.leadId).filter(Boolean).map(String))];
        if (ids.length) crm = await bitrix(sec.bitrix_webhook_url).leadsNow(ids);
      } catch (e) { crmError = (e as Error).message; }
    }
    const stageName = (id: string | null | undefined) => agent.crm?.stages.find((s) => s.id === id)?.name ?? null;

    res.json({
      from: dateBR(from), to: dateBR(new Date(to.getTime() - 1)), crmError,
      leads: found.map(({ d, row }) => {
        const { leadId, portal } = d.data.live;
        const now = leadId ? crm.get(String(leadId)) : undefined;
        // card já fora das etapas da IA: não está mais em andamento
        const left = row.outcome === 'open' && now && !!cfg?.active_stages.length && !cfg.active_stages.includes(now.stageId);
        return {
          id: d._id, leadId: leadId ?? null, phone: d.phone,
          // "?ver=1": leitor de PDF do WhatsApp corta a barra do fim do link, e sem ela o Bitrix responde 404
          leadUrl: leadId && portal ? `${portal}/crm/lead/details/${leadId}/?ver=1` : null,
          ...row, outcome: left ? 'team' : row.outcome,
          stage: now?.stage ?? stageName(d.data.crm?.stageId), responsible: now?.responsible ?? null,
          converted: now?.converted ?? false, lost: now?.lost ?? false,
        };
      }).sort((a, b) => (b.endedAt ?? b.lastAt).localeCompare(a.endedAt ?? a.lastAt)),
    });
  }));

  /** Histórico completo de uma conversa registrada no log. */
  router.get('/api/agents/:key/integration/logs/:id', wrap(async (req, res) => {
    const log = await LiveLogModel.findOne({ _id: String(req.params.id), kitKey: String(req.params.key) }).lean();
    if (!log) return res.sendStatus(404);
    res.json(log);
  }));

  /** Apaga a conversa real (a próxima mensagem recomeça do zero). Não mexe no Bitrix nem no WhatsApp. */
  router.delete('/api/agents/:key/integration/conversations/:id', wrap(async (req, res) => {
    const id = String(req.params.id);
    if (!id.startsWith(`live_${String(req.params.key)}_`)) return res.sendStatus(404);
    await deps.sessions.delete(id);
    res.json({ ok: true });
  }));

  return { router, liveContext, handleInbound, handleLeadEvent, reportFailure, onIntegrationDisabled };
}

/** Meia-noite (horário de Brasília, UTC-3 fixo) de `daysBack` dias atrás. */
/** Data (AAAA-MM-DD) no fuso de Brasília. */
export const dateBR = (d: Date) => new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);

/** Período em datas de Brasília: [from 00:00, to+1 00:00). Inválido/ausente: últimos 30 dias até hoje. */
export function periodBR(from: string, to: string, now = new Date()): { from: Date; to: Date } {
  const parse = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T03:00:00Z`) : NaN);
  const end = parse(to);
  const start = parse(from);
  const toMs = (Number.isNaN(end) ? startOfDayBR(0, now).getTime() : end) + 86_400_000;
  const fromMs = Number.isNaN(start) ? toMs - 30 * 86_400_000 : start;
  return { from: new Date(Math.min(fromMs, toMs - 86_400_000)), to: new Date(toMs) };
}

export function startOfDayBR(daysBack = 0, now = new Date()): Date {
  const br = new Date(now.getTime() - 3 * 3_600_000); // relógio de Brasília lido como UTC
  const midnight = Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate()) + 3 * 3_600_000;
  return new Date(midnight - daysBack * 86_400_000);
}

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
