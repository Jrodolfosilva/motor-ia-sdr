import { describe, expect, it } from 'vitest';
import { buildSimulatorContext, createSession } from '../src/adapters/simulator';
import { bitrix } from '../src/integrations/bitrix';
import { buildLiveContext } from '../src/integrations/live';
import { defaultIntegration } from '../src/integrations/types';
import type { Agent } from '../src/engine/types';

const agent = {
  id: 'a', kit: { id: 'k', name: 'k', faq: [], media_library: [] }, provider: 'together', apiKey: 'x', model: 'm',
  system_prompt: 'p', required_fields: [], required_documents: [], classification_labels: [], handoff_keywords: [],
  max_turns: 20, debounce_seconds: 0, log_executions: true,
} as unknown as Agent;

function setup(sendVia: 'falefacil' | 'bitrix', chat: boolean | 'error', human: string | null = 'Jéssica') {
  const sent = { ff: [] as string[], chat: [] as string[] };
  const ff: any = { sendText: async (_to: string, t: string) => { sent.ff.push(t); return '1'; } };
  const bx: any = {
    comment: async () => {},
    getLead: async () => ({ STATUS_ID: 'UC_IA', DATE_CREATE: '2026-01-01' }),
    humanInChat: async () => human,
    sendToChat: async (_id: string, t: string) => {
      if (chat === 'error') throw new Error('Bitrix im.message.add: falhou');
      if (chat) sent.chat.push(t);
      return chat;
    },
  };
  const s = createSession('a', '5581987702501', {});
  s.live = { kitKey: 'k', leadId: '42', portal: null, startedAt: '' };
  const base = buildSimulatorContext(s, agent, {} as any, { supports: () => false, analyze: async () => null });
  const cfg = { ...defaultIntegration(), enabled: true, send_via: sendVia, active_stages: ['UC_IA'] };
  const ctx = buildLiveContext(s, agent, base, cfg, { ff, bx }, { publicUrl: (p) => p });
  return { ctx, sent, s };
}

describe('envio da IA: Fale Fácil ou chat do Bitrix', () => {
  it('falefacil: texto sai pela API; humano no chat pausa a IA', async () => {
    const { ctx, sent } = setup('falefacil', true);
    await ctx.channel.sendText('oi');
    expect(sent).toEqual({ ff: ['oi'], chat: [] });
    expect(await ctx.pipeline.isInOnboarding()).toBe(false);
  });

  it('bitrix: texto vai no chat do lead, não pela API; humano no chat NÃO pausa (só a etapa)', async () => {
    const { ctx, sent, s } = setup('bitrix', true);
    await ctx.channel.sendText('oi');
    expect(sent).toEqual({ ff: [], chat: ['oi'] });
    expect(await ctx.pipeline.isInOnboarding()).toBe(true);
    expect(s.state.status).toBe('active');
  });

  it('bitrix sem chat ativo ou com erro: cai na API do Fale Fácil', async () => {
    for (const chat of [false, 'error'] as const) {
      const { ctx, sent } = setup('bitrix', chat);
      await ctx.channel.sendText('oi');
      expect(sent.ff).toEqual(['oi']);
    }
  });
});

describe('Bitrix.sendToChat', () => {
  it('acha o chat ativo mais recente e escreve nele; sem acesso, entra na conversa e tenta de novo', async () => {
    const calls: [string, any][] = [];
    let denied = true;
    const fetchImpl = (async (url: string, init: any) => {
      const method = url.split('/').pop()!.replace('.json', '');
      const body = JSON.parse(init.body);
      calls.push([method, body]);
      const ok = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200 });
      if (method === 'imopenlines.crm.chat.get') return ok([{ CHAT_ID: '10' }, { CHAT_ID: '15' }]);
      if (method === 'im.message.add' && denied) { denied = false; return new Response(JSON.stringify({ error: 'ACCESS_ERROR', error_description: 'You do not have access to this chat' }), { status: 400 }); }
      return ok(true);
    }) as typeof fetch;
    const bx = bitrix('https://x.bitrix24.com.br/rest/1/abc/', fetchImpl);
    expect(await bx.sendToChat(42, 'olá')).toBe(true);
    expect(calls.map((c) => c[0])).toEqual(['imopenlines.crm.chat.get', 'im.message.add', 'imopenlines.session.join', 'im.message.add']);
    expect(calls[3][1]).toEqual({ DIALOG_ID: 'chat15', MESSAGE: 'olá' });
  });

  it('erro CANCELED ("Você não pode enviar") também entra na conversa e tenta de novo', async () => {
    const calls: string[] = [];
    let denied = true;
    const fetchImpl = (async (url: string) => {
      const method = url.split('/').pop()!.replace('.json', '');
      calls.push(method);
      const ok = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200 });
      if (method === 'imopenlines.crm.chat.get') return ok([{ CHAT_ID: '8171' }]);
      if (method === 'im.message.add' && denied) {
        denied = false;
        return new Response(JSON.stringify({ error: 'CANCELED', error_description: 'Você não pode enviar mensagens para o bate-papo especificado.' }), { status: 400 });
      }
      return ok(true);
    }) as typeof fetch;
    expect(await bitrix('https://x.bitrix24.com.br/rest/1/abc/', fetchImpl).sendToChat(42, 'olá')).toBe(true);
    expect(calls).toEqual(['imopenlines.crm.chat.get', 'im.message.add', 'imopenlines.session.join', 'im.message.add']);
  });

  it('lead sem chat: usa o chat do lead duplicado/contato com o mesmo telefone', async () => {
    const fetchImpl = (async (url: string, init: any) => {
      const method = url.split('/').pop()!.replace('.json', '');
      const body = JSON.parse(init.body);
      const ok = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200 });
      if (method === 'imopenlines.crm.chat.get') return ok(body.CRM_ENTITY_TYPE === 'LEAD' && body.CRM_ENTITY === 43 ? [{ CHAT_ID: '99' }] : []);
      if (method === 'crm.lead.get') return ok({ ID: '42', CONTACT_ID: '7', PHONE: [{ VALUE: '+5581987702501' }] });
      if (method === 'crm.duplicate.findbycomm') return ok(body.entity_type === 'LEAD' ? { LEAD: [42, 43] } : { CONTACT: [7] });
      if (method === 'im.message.add') { expect(body.DIALOG_ID).toBe('chat99'); return ok(1); }
      return ok(true);
    }) as typeof fetch;
    expect(await bitrix('https://x.bitrix24.com.br/rest/1/abc/', fetchImpl).sendToChat(42, 'olá')).toBe(true);
  });

  it('webhook sem escopo im: erro claro', async () => {
    const fetchImpl = (async (url: string) => {
      const method = url.split('/').pop()!.replace('.json', '');
      if (method === 'imopenlines.crm.chat.get') return new Response(JSON.stringify({ result: [{ CHAT_ID: '1' }] }), { status: 200 });
      return new Response(JSON.stringify({ error: 'insufficient_scope', error_description: 'The request requires higher privileges than provided by the webhook token' }), { status: 401 });
    }) as typeof fetch;
    await expect(bitrix('https://x.bitrix24.com.br/rest/1/abc/', fetchImpl).sendToChat(42, 'olá')).rejects.toThrow(/\(im\)/);
  });

  it('conversa na fila (nenhum SDR aceitou): acha o chat sem filtro de ativo, entra e envia', async () => {
    const calls: string[] = [];
    let denied = true;
    const fetchImpl = (async (url: string, init: any) => {
      const method = url.split('/').pop()!.replace('.json', '');
      const body = JSON.parse(init.body);
      calls.push(method === 'imopenlines.crm.chat.get' ? `${method}:${body.CRM_ENTITY_TYPE}:${body.ACTIVE_ONLY}` : method);
      const ok = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200 });
      if (method === 'imopenlines.crm.chat.get') return ok(body.CRM_ENTITY_TYPE === 'LEAD' && body.ACTIVE_ONLY === 'N' ? [{ CHAT_ID: '8451' }] : []);
      if (method === 'crm.lead.get') return ok({ ID: '42', PHONE: [] });
      if (method === 'im.message.add' && denied) {
        denied = false;
        return new Response(JSON.stringify({ error: 'CANCELED', error_description: 'Você não pode enviar mensagens para o bate-papo especificado.' }), { status: 400 });
      }
      if (method === 'im.message.add') { expect(body.DIALOG_ID).toBe('chat8451'); return ok(1); }
      return ok(true);
    }) as typeof fetch;
    expect(await bitrix('https://x.bitrix24.com.br/rest/1/abc/', fetchImpl).sendToChat(42, 'olá')).toBe(true);
    expect(calls).toEqual([
      'imopenlines.crm.chat.get:LEAD:Y', 'crm.lead.get', 'imopenlines.crm.chat.get:LEAD:N',
      'im.message.add', 'imopenlines.session.join', 'im.message.add',
    ]);
  });

  it('sem chat ativo: false', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ result: [] }), { status: 200 })) as unknown as typeof fetch;
    expect(await bitrix('https://x.bitrix24.com.br/rest/1/abc/', fetchImpl).sendToChat(42, 'olá')).toBe(false);
  });
});
