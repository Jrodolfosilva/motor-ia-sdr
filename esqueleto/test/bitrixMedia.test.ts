import { describe, expect, it } from 'vitest';
import { buildSimulatorContext, createSession } from '../src/adapters/simulator';
import type { Agent } from '../src/engine/types';
import { bitrix, BitrixError } from '../src/integrations/bitrix';
import { buildLiveContext } from '../src/integrations/live';
import { defaultIntegration } from '../src/integrations/types';

const HOOK = 'https://x.bitrix24.com.br/rest/1/abc/';

/** Bitrix falso: `reply` devolve o result, ou lança { error }. */
function fake(reply: (method: string, body: any, calls: string[]) => unknown) {
  const calls: string[] = [];
  const bodies: Record<string, any> = {};
  const fetchImpl = (async (url: string, init: any) => {
    const method = url.split('/').pop()!.replace('.json', '');
    const body = JSON.parse(init.body);
    calls.push(method); bodies[method] = body;
    const r: any = reply(method, body, calls);
    return new Response(JSON.stringify(r?.error ? r : { result: r }), { status: r?.error ? 400 : 200 });
  }) as unknown as typeof fetch;
  return { bx: bitrix(HOOK, fetchImpl), calls, bodies };
}
const denied = { error: 'ACCESS_DENIED', error_description: 'Access denied!' };
const chat = (file: unknown) => (method: string, _b: any, calls: string[]) => {
  if (method === 'imopenlines.crm.chat.get') return [{ CHAT_ID: '77' }];
  if (method === 'im.dialog.messages.get') return { messages: [{ params: { CONNECTOR_MID: ['wamid.A'], FILE_ID: [501] }, text: '' }] };
  if (method === 'disk.file.get') return file === 'join' ? (calls.includes('imopenlines.session.join') ? { DOWNLOAD_URL: 'https://x/f' } : denied) : file;
  return true;
};

describe('receber: anexo no chat do Bitrix', () => {
  it('acha o anexo pela wamid', async () => {
    const { bx, bodies } = fake(chat({ DOWNLOAD_URL: 'https://x/f' }));
    expect(await bx.mediaUrlInChat(42, 'wamid.A')).toBe('https://x/f');
    expect(bodies['disk.file.get']).toEqual({ id: 501 });
    expect(await bx.mediaUrlInChat(42, 'wamid.OUTRA')).toBeNull();
  });

  it('sem acesso: só entra no chat quando a conversa é da IA', async () => {
    const mine = fake(chat('join'));
    expect(await mine.bx.mediaUrlInChat(42, 'wamid.A', true)).toBe('https://x/f');
    const team = fake(chat('join'));
    await expect(team.bx.mediaUrlInChat(42, 'wamid.A', false)).rejects.toThrow(/Access denied/);
    expect(team.calls).not.toContain('imopenlines.session.join');
  });

  it('webhook sem Drive: erro diz qual permissão falta', async () => {
    const { bx } = fake(chat({ error: 'insufficient_scope' }));
    await expect(bx.mediaUrlInChat(42, 'wamid.A', true)).rejects.toThrow(/Drive \(disk\)/);
  });
});

describe('enviar arquivo no chat do Bitrix', () => {
  it('manda em base64; fora do chat, entra e repete', async () => {
    const { bx, calls, bodies } = fake((m, _b, c) => {
      if (m === 'imopenlines.crm.chat.get') return [{ CHAT_ID: '77' }];
      if (m === 'im.v2.File.upload' && !c.includes('imopenlines.session.join')) return denied;
      return true;
    });
    expect(await bx.sendFileToChat(42, { name: 'a.ogg', data: Buffer.from('oi') }, 'legenda')).toBe(true);
    expect(bodies['im.v2.File.upload']).toEqual({ dialogId: 'chat77', fields: { name: 'a.ogg', content: 'b2k=', message: 'legenda' } });
    expect(calls.filter((c) => c === 'im.v2.File.upload')).toHaveLength(2);
  });
});

const agent = {
  id: 'a', kit: { id: 'k', name: 'k', faq: [], media_library: [] }, provider: 'together', apiKey: 'x', model: 'm',
  system_prompt: 'p', required_fields: [], required_documents: [], classification_labels: [], handoff_keywords: [],
  max_turns: 20, debounce_seconds: 0, log_executions: true,
} as unknown as Agent;
const audio = { id: 'm', type: 'audio', path: 'media/oi.ogg' } as any;

function setup(opts: { key: boolean; results: (boolean | Error)[]; sendVia?: 'bitrix' | 'falefacil' }) {
  const sent = { ff: [] as string[], chat: [] as string[], tries: 0 };
  const next = (what: string) => {
    const r = opts.results[Math.min(sent.tries++, opts.results.length - 1)];
    if (r instanceof Error) throw r;
    if (r) sent.chat.push(what);
    return r;
  };
  const ff: any = opts.key ? { sendText: async (_: string, t: string) => { sent.ff.push(t); }, sendMedia: async (_: string, k: string) => { sent.ff.push(k); } } : null;
  const bx: any = { comment: async () => {}, sendToChat: async (_: string, t: string) => next(t), sendFileToChat: async (_: string, f: any) => next(f.name) };
  const s = createSession('a', '5581', {});
  s.live = { kitKey: 'k', leadId: '42', portal: null, startedAt: '' };
  const base = buildSimulatorContext(s, agent, {} as any, { supports: () => false, analyze: async () => null });
  const cfg = { ...defaultIntegration(), enabled: true, send_via: opts.sendVia ?? 'bitrix' as const };
  const ctx = buildLiveContext(s, agent, base, cfg, { ff, bx }, { publicUrl: (p) => p, readFile: async () => ({ data: Buffer.from('x'), mime: 'audio/ogg' }), retryMs: 0 });
  return { ctx, sent, s };
}

describe('API key do Fale Fácil opcional', () => {
  it('sem chave: texto e áudio saem pelo chat; não há template', async () => {
    const { ctx, sent } = setup({ key: false, results: [true] });
    await ctx.channel.sendText('oi');
    await ctx.channel.sendMedia(audio);
    expect(sent.chat).toEqual(['oi', 'oi.ogg']);
    expect(ctx.channel.sendTemplate).toBeUndefined();
  });

  it('sem chave: recusado uma vez, repete e envia', async () => {
    const { ctx, sent } = setup({ key: false, results: [false, true] });
    await ctx.channel.sendText('oi');
    expect(sent.chat).toEqual(['oi']);
  });

  it('sem chave e o chat falhou: lança e não registra como enviada', async () => {
    const { ctx, sent, s } = setup({ key: false, results: [new BitrixError('não deu')] });
    await expect(ctx.channel.sendText('oi')).rejects.toThrow(/não enviada/);
    expect(sent.tries).toBe(2);
    expect(s.messages.some((m) => m.role === 'assistant')).toBe(false);
  });

  it('queda de rede não repete (a mensagem pode ter saído)', async () => {
    const { ctx, sent } = setup({ key: false, results: [new Error('timeout')] });
    await expect(ctx.channel.sendText('oi')).rejects.toThrow();
    expect(sent.tries).toBe(1);
  });

  it('com chave: chat falhou, áudio vai pela API', async () => {
    const { ctx, sent } = setup({ key: true, results: [false] });
    await ctx.channel.sendMedia(audio);
    expect(sent.ff).toEqual(['audio']);
  });
});
