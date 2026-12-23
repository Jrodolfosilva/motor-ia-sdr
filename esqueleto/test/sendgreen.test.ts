import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/engine/types';
import { buildSimulatorContext, createSession } from '../src/adapters/simulator';
import { normalizeApiUrl, sendgreen, sendgreenInbound, validSignature, type Sendgreen, type SendgreenContact, type SendgreenEvent } from '../src/integrations/sendgreen';
import { buildSendgreenContext, inAiStage, sendgreenKnownFields } from '../src/integrations/sendgreenLive';
import { defaultIntegration, type IntegrationConfig } from '../src/integrations/types';

const noVision = { supports: () => false, analyze: async () => null };

function agent(): Agent {
  return {
    id: 'a', kit: { id: 'k', name: 'k', faq: [], media_library: [] },
    provider: 'together', apiKey: 'x', model: 'm', system_prompt: 'persona',
    required_fields: [{ key: 'data_parto', label: 'Parto', question: 'Quando é o parto?' }],
    required_documents: [], classification_labels: [], handoff_keywords: [], max_turns: 20, debounce_seconds: 0,
    followup_steps: [], log_executions: true,
    crm: { stages: [{ id: 'pre', name: 'Pré-qualificado' }], labels: [{ id: 'urgente', name: 'Urgente' }], actions: {} },
  } as Agent;
}

const cfg = (over: Partial<IntegrationConfig> = {}): IntegrationConfig => ({
  ...defaultIntegration(), enabled: true, channel: 'sendgreen', crm: 'sendgreen', sendgreen_account_id: 7,
  stage_map: { pre: '30' }, label_map: { urgente: '5' }, active_stages: ['10'], ...over,
});

function event(over: Partial<SendgreenEvent> = {}): SendgreenEvent {
  return {
    event: 'message.received', connection_id: 1, chat_id: 3,
    account: { id: 7, provider: 'evolution', phone_number: '+5581900000000', display_name: 'Loja' },
    contact: { id: 9, phone: '+5581987702501', name: 'Maria', kanban_stage: { id: 10, name: 'Atendimento IA' }, automation_paused: false, custom_fields: { parto: '20/07/2027' } },
    message: { id: 55, provider_message_id: 'EVO1', direction: 'inbound', type: 'text', body: 'oi', transcript: null, media_url: null, sent_at: null, sender_name: null },
    ...over,
  };
}

/** Sendgreen de mentira: guarda as chamadas e devolve o contato configurado. */
function fakeSg(contact: SendgreenContact | null) {
  const calls: [string, ...unknown[]][] = [];
  const sg: Sendgreen = {
    async sendText(to, body) { calls.push(['sendText', to, body]); return 'id'; },
    async sendMedia(to, type, url) { calls.push(['sendMedia', to, type, url]); return 'id'; },
    async presence(to, state) { calls.push(['presence', to, state]); },
    async lookup(phone) { calls.push(['lookup', phone]); return contact; },
    async moveStage(phone, stageId, note) { calls.push(['moveStage', phone, stageId, note]); },
    async labels(phone, add, remove) { calls.push(['labels', phone, add, remove]); },
    async setAutomationPaused(phone, paused) { calls.push(['pause', phone, paused]); },
    async note(phone, text) { calls.push(['note', phone, text]); },
    async catalog() { return { stages: [], labels: [], users: [], accounts: [] }; },
  };
  return { sg, calls };
}

function liveCtx(contact: SendgreenContact | null, c = cfg()) {
  const s = createSession('a', '5581987702501', {});
  s.live = { kitKey: 'a', leadId: '9', portal: null, startedAt: '', channel: 'sendgreen', provider: 'evolution' };
  const base = buildSimulatorContext(s, agent(), { chat: async () => ({ text: '', toolCalls: [], raw: {} }) } as any, noVision);
  const { sg, calls } = fakeSg(contact);
  return { ctx: buildSendgreenContext(s, agent(), base, c, sg, { publicUrl: (p) => `https://motor/pub/${p}` }), calls, s };
}

describe('Sendgreen: eventos', () => {
  it('assinatura HMAC confere só com o segredo certo', () => {
    const body = JSON.stringify({ event: 'ping' });
    const sig = `sha256=${createHmac('sha256', 'segredo').update(body).digest('hex')}`;
    expect(validSignature(body, sig, 'segredo')).toBe(true);
    expect(validSignature(body, sig, 'outro')).toBe(false);
    expect(validSignature(body, undefined, 'segredo')).toBe(false);
  });

  it('message.received vira mensagem do motor; mídia sem legenda não vira texto', () => {
    expect(sendgreenInbound(event())).toMatchObject({ id: 'sg_EVO1', from: '5581987702501', type: 'text', text: 'oi', fromMe: false });
    const img = sendgreenInbound(event({ message: { ...event().message!, type: 'image', body: '[Image]', media_url: 'https://sg/storage/a.jpg' } }));
    expect(img).toMatchObject({ type: 'image', text: '', media: { url: 'https://sg/storage/a.jpg' } });
    expect(sendgreenInbound(event({ event: 'message.sent_by_human' }))).toBeNull();
  });

  it('contato vira dados conhecidos pelo mapa de campos (nome só se não for o telefone)', () => {
    const c = cfg({ field_map: [{ crm_field: 'parto', key: 'data_parto' }] });
    expect(sendgreenKnownFields(event().contact, c)).toEqual({ nome: 'Maria', data_parto: '20/07/2027' });
    expect(sendgreenKnownFields({ phone: '+5581987702501', name: '+5581987702501' }, c)).toEqual({});
  });

  it('URL da API precisa terminar em /api/v1', () => {
    expect(normalizeApiUrl('https://sg.exemplo.com/api/v1/')).toBe('https://sg.exemplo.com/api/v1');
    expect(() => normalizeApiUrl('https://sg.exemplo.com')).toThrow();
  });

  it('cliente da API manda a conta e o Bearer', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ message_id: 'EVO9' }), { status: 200 });
    }) as unknown as typeof fetch;
    const id = await sendgreen('https://sg/api/v1', 'zm_live_x', 7, fake).sendText('+5581987702501', 'Olá');
    expect(id).toBe('EVO9');
    expect(seen[0].url).toBe('https://sg/api/v1/messages/send');
    expect((seen[0].init.headers as Record<string, string>).Authorization).toBe('Bearer zm_live_x');
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ account_id: 7, to: '+5581987702501', type: 'text', body: 'Olá' });
  });
});

describe('Sendgreen: conversa real', () => {
  const contact = (over: Partial<SendgreenContact> = {}): SendgreenContact => ({ phone: '+5581987702501', kanban_stage: { id: 10, name: 'IA' }, automation_paused: false, ...over });

  it('IA atende só na etapa ativa e com a automação ligada', async () => {
    expect(await liveCtx(contact()).ctx.pipeline.isInOnboarding()).toBe(true);
    expect(await liveCtx(contact({ kanban_stage: { id: 11, name: 'Em atendimento' } })).ctx.pipeline.isInOnboarding()).toBe(false);
    expect(await liveCtx(contact({ automation_paused: true })).ctx.pipeline.isInOnboarding()).toBe(false);
    expect(await liveCtx(null).ctx.pipeline.isInOnboarding()).toBe(false);
  });

  it('consulta o contato uma vez por contexto', async () => {
    const { ctx, calls } = liveCtx(contact());
    await ctx.pipeline.isInOnboarding();
    await ctx.pipeline.isInOnboarding();
    expect(calls.filter((c) => c[0] === 'lookup')).toHaveLength(1);
  });

  it('envia pelo Sendgreen e registra na sessão', async () => {
    const { ctx, calls, s } = liveCtx(contact());
    await ctx.channel.sendText('Oi! Tudo bem?');
    expect(calls).toContainEqual(['sendText', '5581987702501', 'Oi! Tudo bem?']);
    expect(s.messages.at(-1)?.body).toBe('Oi! Tudo bem?');
  });

  it('etapa e etiqueta do kit viram ids do Sendgreen; sem mapa, só avisa', async () => {
    const { ctx, calls } = liveCtx(contact());
    await ctx.pipeline.moveToStage!('pre', 'Documento recebido');
    await ctx.pipeline.addLabels!(['urgente', 'sem_mapa']);
    expect(calls).toContainEqual(['moveStage', '5581987702501', 30, 'Documento recebido']);
    expect(calls).toContainEqual(['labels', '5581987702501', [5], []]);

    const other = liveCtx(contact(), cfg({ stage_map: {} }));
    await other.ctx.pipeline.moveToStage!('pre', '');
    expect(other.calls.some((c) => c[0] === 'moveStage')).toBe(false);
    expect(JSON.stringify(other.s.messages)).toContain('sem etapa do Sendgreen');
  });

  it('API oficial respeita a janela de 24h; Evolution sempre pode texto livre', async () => {
    const { ctx, s } = liveCtx(contact());
    expect(await ctx.channel.canSendFreeText!()).toBe(true);
    s.live!.provider = 'meta';
    expect(await ctx.channel.canSendFreeText!()).toBe(false); // nenhuma mensagem da lead ainda
  });

  it('etapa de entrada: só contato novo; card antigo fica com a equipe', () => {
    const c = cfg({ entry_stages: ['72'], entry_min_contact_id: 4026 });
    const at = (id: number, stage: number) => contact({ id, kanban_stage: { id: stage, name: '' } });
    expect(inAiStage(at(4027, 72), c)).toBe(true);
    expect(inAiStage(at(4026, 72), c)).toBe(false);
    expect(inAiStage(at(100, 10), c)).toBe(true); // arrastado para a etapa da IA: vale mesmo antigo
    expect(inAiStage(at(4027, 73), c)).toBe(false);
    expect(inAiStage(at(4027, 72), cfg({ entry_stages: ['72'] }))).toBe(false); // sem o id de corte não pega ninguém
    expect(inAiStage(at(4027, 72), cfg({ active_stages: [], entry_stages: ['72'], entry_min_contact_id: 4026 }))).toBe(true);
  });

  it('equipe assumiu no meio do turno: nada mais sai para o cliente', async () => {
    const { ctx, calls, s } = liveCtx(contact());
    s.live!.humanTookOver = true;
    await ctx.channel.sendText('resposta atrasada');
    expect(calls.some((x) => x[0] === 'sendText')).toBe(false);
    expect(s.messages).toHaveLength(0);
    expect(await ctx.pipeline.isInOnboarding()).toBe(false);
  });
});
