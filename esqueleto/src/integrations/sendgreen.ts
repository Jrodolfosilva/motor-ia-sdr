// Canal + CRM Sendgreen (Configurações > Motor IA no Sendgreen). O Sendgreen é dono do WhatsApp (API
// oficial da Meta ou Evolution), do inbox e do kanban; o motor só decide o que dizer.
//   Sendgreen → motor: POST /hooks/sendgreen/:hook com eventos assinados (X-Hub-Signature-256 = HMAC sha256
//                      do corpo com o segredo de assinatura): message.received, message.sent_by_human, ping.
//   motor → Sendgreen: API v1 com Bearer (chave criada na tela Motor IA, escopos messages + contacts).
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { InboundMessage } from './types';

export class SendgreenError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Contato como o Sendgreen manda no evento e no /contacts/lookup. */
export interface SendgreenContact {
  id?: number;
  phone: string;
  name?: string | null;
  email?: string | null;
  kanban_stage?: { id: number; name: string; role?: string | null } | null;
  automation_paused?: boolean;
  assigned_to?: { id: number; name: string } | null;
  custom_fields?: Record<string, unknown> | null;
  labels?: { id: number; name: string }[];
}

export interface SendgreenEvent {
  event: 'message.received' | 'message.sent_by_human' | 'ping' | string;
  connection_id: number;
  account: { id: number; provider: string | null; phone_number: string | null; display_name: string | null };
  chat_id: number | null;
  contact: SendgreenContact | null;
  message: {
    id: number; provider_message_id: string | null; direction: 'inbound' | 'outbound'; type: string;
    body: string | null; transcript: string | null; media_url: string | null; sent_at: string | null; sender_name: string | null;
  } | null;
}

export interface SendgreenCatalog {
  stages: { id: number; name: string; role: string | null; position: number }[];
  labels: { id: number; name: string; color: string | null }[];
  users: { id: number; name: string }[];
  accounts: { id: number; provider: string | null; phone_number: string | null; display_name: string | null }[];
}

export type SendgreenMediaType = 'image' | 'video' | 'audio' | 'document';

export interface Sendgreen {
  sendText(to: string, body: string): Promise<string | null>;
  sendMedia(to: string, type: SendgreenMediaType, url: string, opts?: { caption?: string | null; fileName?: string | null; mime?: string | null }): Promise<string | null>;
  presence(to: string, state: 'composing' | 'recording' | 'paused', seconds: number): Promise<void>;
  lookup(phone: string): Promise<SendgreenContact | null>;
  moveStage(phone: string, stageId: number, note?: string | null): Promise<void>;
  labels(phone: string, add: number[], remove: number[]): Promise<void>;
  setAutomationPaused(phone: string, paused: boolean): Promise<void>;
  note(phone: string, text: string): Promise<void>;
  catalog(): Promise<SendgreenCatalog>;
}

/** URL da API como o painel do Sendgreen mostra (…/api/v1), sem barra no fim. */
export function normalizeApiUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+\/api\/v1$/.test(u)) throw new SendgreenError('URL da API inválida. Formato: https://<seu-sendgreen>/api/v1', 400);
  return u;
}

export function sendgreen(apiUrl: string, apiKey: string, accountId: number, fetchImpl: typeof fetch = fetch): Sendgreen {
  async function call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<any> {
    const r = await fetchImpl(`${apiUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    let json: any = null;
    try { json = await r.json(); } catch { /* corpo não-JSON */ }
    if (!r.ok) throw new SendgreenError(`Sendgreen ${r.status}: ${json?.error ?? json?.message ?? r.statusText}`, r.status);
    return json ?? {};
  }
  const account_id = accountId;
  return {
    async sendText(to, body) {
      return (await call('POST', '/messages/send', { account_id, to, type: 'text', body: body.slice(0, 4096) })).message_id ?? null;
    },
    async sendMedia(to, type, url, opts = {}) {
      const r = await call('POST', '/messages/send', {
        account_id, to, type, media_url: url,
        ...(opts.caption ? { body: opts.caption } : {}), ...(opts.fileName ? { file_name: opts.fileName } : {}), ...(opts.mime ? { mime: opts.mime } : {}),
      });
      return r.message_id ?? null;
    },
    async presence(to, state, seconds) {
      await call('POST', '/messages/presence', { account_id, to, state, seconds: Math.max(1, Math.min(25, Math.round(seconds))) });
    },
    async lookup(phone) {
      try {
        return (await call('GET', `/contacts/lookup?account_id=${account_id}&phone=${encodeURIComponent(phone)}`)).contact ?? null;
      } catch (e) {
        if (e instanceof SendgreenError && e.status === 404) return null;
        throw e;
      }
    },
    async moveStage(phone, stageId, note) {
      await call('POST', '/contacts/stage', { phone, stage_id: stageId, ...(note ? { note: note.slice(0, 2000) } : {}) });
    },
    async labels(phone, add, remove) {
      await call('POST', '/contacts/labels', { account_id, phone, add, remove });
    },
    async setAutomationPaused(phone, paused) {
      await call('POST', '/contacts/automation', { phone, paused });
    },
    async note(phone, text) {
      await call('POST', '/contacts/note', { account_id, phone, text: text.slice(0, 10_000) });
    },
    async catalog() {
      return call('GET', '/kanban/catalog');
    },
  };
}

/** Confere a assinatura do evento (mesmo esquema do webhook de saída do Sendgreen). */
export function validSignature(rawBody: Buffer | string, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const TYPES: Record<string, InboundMessage['type']> = {
  text: 'text', audio: 'audio', voice: 'audio', ptt: 'audio', image: 'image', document: 'document', video: 'video', sticker: 'sticker', reaction: 'reaction',
  button: 'text', interactive: 'text', template: 'text',
};

/** message.received → mensagem normalizada do motor. null = não é mensagem de cliente utilizável. */
export function sendgreenInbound(ev: SendgreenEvent): InboundMessage | null {
  const m = ev.message;
  const phone = ev.contact?.phone ?? null;
  if (ev.event !== 'message.received' || !m || m.direction !== 'inbound' || !phone) return null;
  const type = TYPES[m.type] ?? 'other';
  const isMedia = type === 'image' || type === 'document' || type === 'video' || type === 'audio' || type === 'sticker';
  // o Sendgreen põe "[Image]" etc. no corpo de mídia sem legenda: não é texto da lead
  const body = (m.body ?? '').trim();
  const text = isMedia && /^\[[^\]]+\]$/.test(body) ? '' : body;
  return {
    id: `sg_${m.provider_message_id ?? m.id}`,
    from: phone.replace(/\D/g, ''),
    name: ev.contact?.name ?? null,
    fromMe: false,
    isGroup: false,
    type,
    text,
    media: isMedia && m.media_url ? { url: m.media_url, mime: null } : null,
  };
}
