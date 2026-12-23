// CRM Bitrix24 via webhook de entrada (https://<portal>/rest/<user>/<código>/<método>.json).
// O webhook é criado por um admin do portal (Aplicativos → Webhooks → Webhook de entrada) com
// permissão de CRM, Usuários e Canais Abertos.
import { phoneVariants } from './phone';

export class BitrixError extends Error {}

export interface BitrixStage { id: string; name: string; sort: number; semantics: string | null }
export interface LeadNow { stageId: string; stage: string; responsible: string | null; converted: boolean; lost: boolean }
export interface BitrixUser { id: string; name: string; active: boolean }
export interface BitrixField { code: string; label: string; type: string; items?: { id: string; value: string }[] }
export interface BitrixQueue { id: string; name: string }
export interface BitrixCatalog {
  portal: string;
  stages: BitrixStage[];
  users: BitrixUser[];
  fields: BitrixField[];
  queues: BitrixQueue[];
  /** Avisos (ex: webhook sem permissão de Canais Abertos). */
  warnings: string[];
}

export interface Bitrix {
  portal: string;
  call<T = any>(method: string, params?: Record<string, unknown>): Promise<T>;
  catalog(): Promise<BitrixCatalog>;
  fields(): Promise<BitrixField[]>;
  getLead(id: string | number): Promise<Record<string, any> | null>;
  findLeadByPhone(phone: string): Promise<string | null>;
  updateLead(id: string | number, fields: Record<string, unknown>): Promise<void>;
  comment(leadId: string | number, text: string): Promise<void>;
  /**
   * Avisa o responsável atual do lead no sino do Bitrix (com link para o lead). Necessário porque o que a IA
   * faz pela API não gera aviso nativo. Precisa do escopo "im" no webhook.
   */
  notifyResponsible(leadId: string | number, text: string): Promise<void>;
  /** A automação do Fale Fácil (robô) já mandou WhatsApp para este lead? */
  sentByAutomation(leadId: string | number): Promise<boolean>;
  /**
   * Alguém da equipe falou com o lead no chat do Canal Aberto desde `since`? Retorna o nome (ou null).
   * Conta operador digitando no Bitrix e envio pelo Fale Fácil Helper ("*Fulano:*"). A IA envia pela API e não aparece no chat.
   */
  humanInChat(leadId: string | number, since: Date): Promise<string | null>;
  /**
   * Escreve no chat do Canal Aberto do lead (sessão ativa mais recente). O Bitrix entrega ao cliente pelo
   * conector (Fale Fácil) e a mensagem fica no "Abrir conversa", como envio manual. Sai como o usuário dono do
   * webhook. false = o lead não tem chat ativo (quem chama envia por outro caminho).
   */
  sendToChat(leadId: string | number, text: string): Promise<boolean>;
  /** Envia arquivo no chat do lead, com as mesmas regras de `sendToChat`. */
  sendFileToChat(leadId: string | number, file: { name: string; data: Buffer }, caption?: string | null): Promise<boolean>;
  /**
   * Link do arquivo (áudio/imagem/doc) que o conector postou no chat do lead para a mensagem `wamid`
   * (params.CONNECTOR_MID): anexo do chat (precisa do escopo "disk") ou link público do Fale Fácil no texto.
   * `join` = se o usuário do webhook não participa do chat, entra para poder ler o anexo. null = ainda não chegou.
   * O link de anexo leva a credencial do webhook: não registrar em log.
   */
  mediaUrlInChat(leadId: string | number, wamid: string, join?: boolean): Promise<string | null>;
  /** Leads criados a partir de `since` (mais novos primeiro, até `max`). */
  recentLeads(since: Date, max?: number): Promise<Record<string, any>[]>;
  /** Etapa e responsável atuais dos leads. `converted`/`lost` = etapa final de ganho/perda. */
  leadsNow(ids: string[]): Promise<Map<string, LeadNow>>;
  /** Leads numa etapa (STATUS_ID), até `max`. */
  leadsInStage(statusId: string, max?: number): Promise<Record<string, any>[]>;
}

/** Normaliza o endereço colado no painel (aceita com ou sem método no fim). */
export function normalizeWebhookUrl(url: string): string {
  const u = url.trim().replace(/\/[a-z0-9_.]+\.json$/i, '/').replace(/\/?$/, '/');
  if (!/^https:\/\/[^/]+\/rest\/\d+\/[^/]+\/$/.test(u)) {
    throw new BitrixError('Endereço do webhook inválido. Formato: https://<portal>.bitrix24.com.br/rest/<id>/<código>/');
  }
  return u;
}

const FIELD_CACHE_MS = 10 * 60 * 1000;
const CHAT_CACHE_MS = 5 * 60 * 1000;

export function bitrix(webhookUrl: string, fetchImpl: typeof fetch = fetch): Bitrix {
  const base = normalizeWebhookUrl(webhookUrl);
  const portal = new URL(base).origin;
  let fieldsCache: { at: number; list: BitrixField[] } | null = null;
  const chatCache = new Map<string, { at: number; chatId: number }>();

  async function chatsOf(type: 'LEAD' | 'CONTACT', id: string | number, activeOnly = true): Promise<number[]> {
    const r: any = await call('imopenlines.crm.chat.get', { CRM_ENTITY_TYPE: type, CRM_ENTITY: Number(id), ACTIVE_ONLY: activeOnly ? 'Y' : 'N' });
    return (r.result ?? []).map((x: any) => Number(x.CHAT_ID)).filter((n: number) => n > 0);
  }

  /**
   * Chat do Canal Aberto com sessão ativa do lead (o mais recente). Se o lead não tem chat, procura no contato
   * dele e nos outros leads/contatos com o mesmo telefone: o Bitrix às vezes liga a conversa a um lead duplicado
   * (o criado pelo Canal Aberto) e não ao do formulário.
   */
  async function activeChat(leadId: string | number): Promise<number | null> {
    const key = String(leadId);
    const c = chatCache.get(key);
    if (c && Date.now() - c.at < CHAT_CACHE_MS) return c.chatId;
    let ids = await chatsOf('LEAD', leadId);
    if (!ids.length) {
      const lead: any = (await call('crm.lead.get', { id: leadId }).catch(() => null))?.result ?? {};
      const phones = (lead.PHONE ?? []).flatMap((p: any) => phoneVariants(String(p.VALUE ?? '')));
      const others = { LEAD: new Set<string>(), CONTACT: new Set<string>() };
      if (Number(lead.CONTACT_ID) > 0) others.CONTACT.add(String(lead.CONTACT_ID));
      if (phones.length) {
        for (const type of ['LEAD', 'CONTACT'] as const) {
          const d: any = await call('crm.duplicate.findbycomm', { entity_type: type, type: 'PHONE', values: [...new Set(phones)] }).catch(() => null);
          for (const id of d?.result?.[type] ?? []) if (String(id) !== key) others[type].add(String(id));
        }
      }
      for (const type of ['LEAD', 'CONTACT'] as const) for (const id of others[type]) ids.push(...await chatsOf(type, id));
      // Conversa ainda na fila (nenhum SDR aceitou): o Bitrix não a conta como ativa, mas o chat já existe.
      if (!ids.length) {
        ids = await chatsOf('LEAD', leadId, false);
        for (const type of ['LEAD', 'CONTACT'] as const) for (const id of others[type]) ids.push(...await chatsOf(type, id, false));
      }
    }
    if (!ids.length) { chatCache.delete(key); return null; }
    const chatId = Math.max(...ids);
    chatCache.set(key, { at: Date.now(), chatId });
    return chatId;
  }

  /**
   * Escreve no chat ativo do lead. Usuário do webhook fora do chat: entra na conversa (sem interceptar o operador)
   * e tenta de novo. O Bitrix responde "CANCELED: Você não pode enviar mensagens…" ou "ACCESS_DENIED".
   * join = entra como participante; não aceita a conversa (o SDR da fila continua responsável).
   */
  async function writeToChat(leadId: string | number, send: (dialogId: string) => Promise<unknown>): Promise<boolean> {
    const chatId = await activeChat(leadId);
    if (!chatId) return false;
    try {
      await send(`chat${chatId}`);
    } catch (e) {
      const msg = (e as Error).message;
      if (/insufficient_scope|higher privileges/i.test(msg)) throw new BitrixError('webhook sem a permissão "Bate-papo e notificações (im)"');
      if (!/access|acesso|permission|canceled|não pode enviar|cannot send/i.test(msg)) throw e;
      await call('imopenlines.session.join', { CHAT_ID: chatId }).catch(() => null);
      await send(`chat${chatId}`);
    }
    return true;
  }

  async function call<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const r = await fetchImpl(`${base}${method}.json`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(30_000),
    });
    let json: any = null;
    try { json = await r.json(); } catch { /* corpo não-JSON */ }
    if (!r.ok || json?.error) throw new BitrixError(`Bitrix ${method}: ${json?.error_description || json?.error || r.statusText}`);
    return json as T;
  }

  /** Lista paginada (50 por página). */
  async function all<T>(method: string, params: Record<string, unknown> = {}, max = 1000): Promise<T[]> {
    const out: T[] = [];
    let start: number | undefined = 0;
    while (start != null && out.length < max) {
      const r: any = await call(method, { ...params, start });
      out.push(...(r.result ?? []));
      start = r.next;
    }
    return out;
  }

  async function fields(): Promise<BitrixField[]> {
    if (fieldsCache && Date.now() - fieldsCache.at < FIELD_CACHE_MS) return fieldsCache.list;
    const r: any = await call('crm.lead.fields');
    const list = Object.entries<any>(r.result ?? {})
      .filter(([, v]) => !v.isReadOnly)
      .map(([code, v]) => ({
        code,
        label: String(v.formLabel || v.listLabel || v.title || code),
        type: String(v.type),
        ...(Array.isArray(v.items) ? { items: v.items.map((i: any) => ({ id: String(i.ID), value: String(i.VALUE) })) } : {}),
      }));
    fieldsCache = { at: Date.now(), list };
    return list;
  }

  return {
    portal,
    call,
    fields,
    async catalog() {
      const warnings: string[] = [];
      const stages = ((await call('crm.status.list', { filter: { ENTITY_ID: 'STATUS' }, order: { SORT: 'ASC' } })).result ?? []).map((s: any) => ({
        id: String(s.STATUS_ID), name: String(s.NAME), sort: Number(s.SORT), semantics: s.SEMANTICS ?? null,
      }));
      let users: BitrixUser[] = [];
      try {
        users = (await all<any>('user.get', { FILTER: { ACTIVE: true, USER_TYPE: 'employee' } })).map((u) => ({
          id: String(u.ID), name: [u.NAME, u.LAST_NAME].filter(Boolean).join(' ') || u.EMAIL || `#${u.ID}`, active: u.ACTIVE !== false,
        })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      } catch (e) { warnings.push(`Usuários: ${(e as Error).message} (dê permissão "Usuários" ao webhook).`); }
      let queues: BitrixQueue[] = [];
      try {
        const r: any = await call('imopenlines.config.list.get');
        queues = (r.result ?? []).map((c: any) => ({ id: String(c.ID), name: String(c.LINE_NAME ?? `Canal ${c.ID}`) }));
      } catch (e) { warnings.push(`Canais Abertos: ${(e as Error).message} (dê permissão "Canais Abertos" ao webhook para transferir por fila).`); }
      return { portal, stages, users, fields: await fields(), queues, warnings };
    },
    async getLead(id) {
      try { return (await call('crm.lead.get', { id })).result ?? null; } catch (e) {
        if (/not found/i.test((e as Error).message)) return null;
        throw e;
      }
    },
    async findLeadByPhone(phone) {
      const values = phoneVariants(phone);
      if (!values.length) return null;
      const r: any = await call('crm.duplicate.findbycomm', { entity_type: 'LEAD', type: 'PHONE', values });
      const ids: number[] = (r.result?.LEAD ?? []).map(Number).filter(Boolean);
      return ids.length ? String(Math.max(...ids)) : null; // o mais recente
    },
    async updateLead(id, f) {
      await call('crm.lead.update', { id, fields: f, params: { REGISTER_SONET_EVENT: 'N' } });
    },
    async comment(leadId, text) {
      await call('crm.timeline.comment.add', { fields: { ENTITY_ID: Number(leadId), ENTITY_TYPE: 'lead', COMMENT: text.slice(0, 8000) } });
    },
    async notifyResponsible(leadId, text) {
      const lead: any = (await call('crm.lead.get', { id: leadId })).result ?? {};
      const userId = Number(lead.ASSIGNED_BY_ID);
      if (!(userId > 0)) throw new BitrixError('lead sem responsável');
      const name = plain([lead.NAME, lead.LAST_NAME].filter(Boolean).join(' ') || lead.TITLE || '') || `Lead ${leadId}`;
      const r: any = await call('im.notify.system.add', {
        USER_ID: userId, MESSAGE: `${plain(text)}\n[URL=${portal}/crm/lead/details/${leadId}/]${name} (#${leadId})[/URL]`,
      });
      if (!r.result) throw new BitrixError(`responsável #${userId} não recebeu o aviso (usuário inativo?)`);
    },
    async sentByAutomation(leadId) {
      const r: any = await call('crm.activity.list', {
        filter: { OWNER_TYPE_ID: 1, OWNER_ID: leadId, PROVIDER_ID: 'CONFIGURABLE_REST_APP' }, select: ['ID', 'SUBJECT'],
      });
      return (r.result ?? []).some((a: any) => /whats/i.test(String(a.SUBJECT ?? '')));
    },
    async humanInChat(leadId, since) {
      const chats: any[] = (await call('imopenlines.crm.chat.get', { CRM_ENTITY_TYPE: 'LEAD', CRM_ENTITY: Number(leadId), ACTIVE_ONLY: 'N' })).result ?? [];
      for (const ch of chats) {
        const r: any = await call('im.dialog.messages.get', { DIALOG_ID: `chat${ch.CHAT_ID}`, LIMIT: 50 });
        const name = humanAuthor(r.result?.messages ?? [], r.result?.users ?? [], since);
        if (name) return name;
      }
      return null;
    },
    async sendToChat(leadId, text) {
      return writeToChat(leadId, (dialogId) => call('im.message.add', { DIALOG_ID: dialogId, MESSAGE: text.slice(0, 20000) }));
    },
    async sendFileToChat(leadId, file, caption) {
      const fields = { name: file.name, content: file.data.toString('base64'), ...(caption ? { message: caption } : {}) };
      return writeToChat(leadId, (dialogId) => call('im.v2.File.upload', { dialogId, fields }));
    },
    async mediaUrlInChat(leadId, wamid, join = false) {
      const chatId = await activeChat(leadId);
      if (!chatId) return null;
      const r: any = await call('im.dialog.messages.get', { DIALOG_ID: `chat${chatId}`, LIMIT: 50 });
      const messages = r.result?.messages ?? [];
      const fileId = fileIdOf(messages, wamid);
      if (!fileId) return mediaUrlOf(messages, wamid);
      const url = async () => String((await call('disk.file.get', { id: fileId })).result?.DOWNLOAD_URL ?? '') || null;
      try {
        return await url();
      } catch (e) {
        const msg = (e as Error).message;
        if (/insufficient_scope|higher privileges/i.test(msg)) throw new BitrixError('webhook sem a permissão "Drive (disk)"');
        if (!join || !/access|acesso/i.test(msg)) throw e;
        await call('imopenlines.session.join', { CHAT_ID: chatId }).catch(() => null);
        return url();
      }
    },
    async recentLeads(since, max = 500) {
      return all('crm.lead.list', {
        filter: { '>=DATE_CREATE': since.toISOString().replace(/\.\d{3}Z$/, '+00:00') }, order: { DATE_CREATE: 'DESC' },
        select: ['ID', 'TITLE', 'NAME', 'LAST_NAME', 'STATUS_ID', 'SOURCE_ID', 'DATE_CREATE', 'PHONE'],
      }, max);
    },
    async leadsNow(ids) {
      const leads: any[] = [];
      for (let i = 0; i < ids.length; i += 50) { // o Bitrix devolve no máximo 50 por página
        const r: any = await call('crm.lead.list', {
          filter: { '@ID': ids.slice(i, i + 50) }, select: ['ID', 'STATUS_ID', 'STATUS_SEMANTIC_ID', 'ASSIGNED_BY_ID'],
        });
        leads.push(...(r.result ?? []));
      }
      const st: any = await call('crm.status.list', { filter: { ENTITY_ID: 'STATUS' } });
      const stages = new Map<string, string>((st.result ?? []).map((s: any) => [String(s.STATUS_ID), String(s.NAME)]));
      const users = new Map<string, string>();
      for (const id of new Set(leads.map((l) => String(l.ASSIGNED_BY_ID ?? '')).filter((x) => Number(x) > 0))) {
        // webhook sem permissão de Usuários: mostra o número
        const u: any = (await call('user.get', { ID: id }).catch(() => null))?.result?.[0];
        users.set(id, [u?.NAME, u?.LAST_NAME].filter(Boolean).join(' ').trim() || `#${id}`);
      }
      return new Map(leads.map((l) => [String(l.ID), {
        stageId: String(l.STATUS_ID), stage: stages.get(String(l.STATUS_ID)) ?? String(l.STATUS_ID),
        responsible: users.get(String(l.ASSIGNED_BY_ID)) ?? null,
        converted: l.STATUS_SEMANTIC_ID === 'S', lost: l.STATUS_SEMANTIC_ID === 'F',
      }]));
    },
    async leadsInStage(statusId, max = 500) {
      return all('crm.lead.list', { filter: { STATUS_ID: statusId }, order: { ID: 'ASC' }, select: ['ID', 'TITLE', 'NAME', 'STATUS_ID'] }, max);
    },
  };
}

/** Texto sem BB code (a mensagem da lead não pode virar link/formatação no aviso). */
const plain = (s: string) => s.replace(/\[/g, '(').replace(/\]/g, ')').trim();

const byWamid = (messages: any[], wamid: string) => messages.find((x) => [x.params?.CONNECTOR_MID ?? []].flat().map(String).includes(wamid));

/** Id (Drive) do anexo da mensagem do chat cujo CONNECTOR_MID é `wamid`. */
export function fileIdOf(messages: any[], wamid: string): number | null {
  return Number([byWamid(messages, wamid)?.params?.FILE_ID ?? []].flat()[0]) || null;
}

/** Link de arquivo na mensagem do chat cujo CONNECTOR_MID é `wamid` (o do Fale Fácil primeiro). */
export function mediaUrlOf(messages: any[], wamid: string): string | null {
  const m = byWamid(messages, wamid);
  if (!m) return null;
  const urls = [...String(m.text ?? '').matchAll(/\[URL(?:=([^\]]+))?\]([^[]*)\[\/URL\]|(https?:\/\/[^\s[\]]+)/gi)]
    .map((x) => (x[1] || x[2] || x[3] || '').trim()).filter((u) => /^https?:\/\//.test(u));
  return urls.find((u) => /falefacilchat\.com\.br/i.test(u)) ?? null;
}

// ---------- Humano no chat ----------

const HELPER_RE = /^\s*Fale F[áa]cil Helper:\s*\*([^*\n]+):\*/i;

/** Primeira pessoa da equipe que escreveu no chat desde `since` (mensagens do im.dialog.messages.get). */
export function humanAuthor(messages: any[], users: any[], since: Date): string | null {
  const byId = new Map(users.map((u) => [Number(u.id), u]));
  const msgs = [...messages].filter((m) => Date.parse(m.date) >= since.getTime()).sort((a, b) => Number(a.id) - Number(b.id));
  for (const m of msgs) {
    const author = Number(m.author_id);
    if (author > 0) {
      const u = byId.get(author);
      if (u && !u.connector && !u.bot && u.external_auth_id !== 'imconnector') return String(u.name ?? `usuário ${author}`);
      continue;
    }
    const h = HELPER_RE.exec(String(m.text ?? ''));
    if (h) return h[1].trim();
  }
  return null;
}

// ---------- Campos do lead ↔ dados do atendimento ----------

/** Valor de um campo do lead como texto (lista → rótulo, telefone → número, "estou_desempregada!" → "estou desempregada!"). */
export function leadValue(lead: Record<string, any>, code: string, field?: BitrixField): string {
  const v = lead[code];
  if (v == null || v === '' || v === false) return '';
  // checkbox (sim/não): marcado = "sim"; desmarcado = vazio (não dá pra saber se ela respondeu "não")
  if (field?.type === 'boolean') return ['1', 'y', 'true', 'sim'].includes(String(v).toLowerCase()) ? 'sim' : '';
  // "0" sem tipo numérico é campo vazio do formulário, não uma resposta (aparecia "Recebeu seguro-desemprego: 0")
  if (String(v).trim() === '0' && field?.type !== 'integer' && field?.type !== 'double') return '';
  if (Array.isArray(v)) {
    return v.map((x) => (x && typeof x === 'object' ? x.VALUE ?? '' : field?.items?.find((i) => i.id === String(x))?.value ?? x)).filter(Boolean).join(', ');
  }
  if (field?.items) return field.items.find((i) => i.id === String(v))?.value ?? String(v);
  if (field?.type === 'date' || field?.type === 'datetime') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  }
  // respostas de formulário do Bitrix chegam como "sim,_já_fiz_..." (espaço virou _)
  return String(v).replace(/_/g, ' ').trim();
}

/** Valor coletado → formato do campo no Bitrix. null = não dá para gravar (ex: data vaga). */
export function toBitrixValue(value: unknown, field?: BitrixField): unknown {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (field?.type === 'date' || field?.type === 'datetime') {
    const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
    return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
  }
  if (field?.items) {
    const hit = field.items.find((i) => i.value.toLowerCase() === s.toLowerCase());
    return hit ? hit.id : null;
  }
  if (field?.type === 'double' || field?.type === 'integer') {
    const n = Number(s.replace(',', '.').replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (field?.type === 'boolean') return /^(s|sim|y|yes|true|1)/i.test(s) ? 'Y' : 'N';
  return s;
}
