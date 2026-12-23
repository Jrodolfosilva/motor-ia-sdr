import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { providerOf } from '../src/providers/endpoints';
import { geminiPrice } from '../src/providers/geminiPrices';
import { aiHealth, classify } from '../src/providers/health';
import { usageFromRaw } from '../src/providers/pricing';
import { routedLlm } from '../src/providers/registry';
import { transcribe } from '../src/providers/transcribe';

let calls: { url: string; headers: any; body: any }[];
let reply: () => { status?: number; body: any };
beforeEach(() => {
  calls = [];
  reply = () => ({ body: { choices: [{ message: { content: 'oi' } }] } });
  vi.stubEnv('TOGETHER_API_KEY', 'chave-t');
  vi.stubEnv('GEMINI_API_KEY', 'chave-g');
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    calls.push({ url, headers: init.headers, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
    const r = reply();
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const faq = { name: 'responder_faq', description: 'd', parameters: { type: 'object', properties: { pergunta: { type: 'integer', enum: [0, 2], description: 'Número.' }, tom: { type: 'string', enum: ['a', 'b'] } }, required: ['pergunta'] } };
const chat = (model: string) => routedLlm().chat({ apiKey: 'ignorada', model, messages: [{ role: 'user', content: 'oi' }], tools: [faq] } as any);

describe('provedor pelo modelo', () => {
  it('só gemini-… é Google (gemma e outros seguem no Together)', () => {
    expect(providerOf('gemini-3.8-flash')).toBe('google');
    expect(providerOf('google/gemma-4-31B-it')).toBe('together');
    expect(providerOf('deepseek-ai/DeepSeek-V4.1-Flash')).toBe('together');
  });

  it('cada chamada vai para o provedor certo com a chave dele', async () => {
    await chat('gemini-3.8-flash');
    await chat('deepseek-ai/DeepSeek-V4.1-Flash');
    expect(calls[0].url).toContain('generativelanguage.googleapis.com');
    expect(calls[0].headers.Authorization).toBe('Bearer chave-g');
    expect(calls[0].body.reasoning_effort).toBe('low');
    expect(calls[1].url).toContain('api.together.xyz');
    expect(calls[1].headers.Authorization).toBe('Bearer chave-t');
    expect(calls[1].body.reasoning_effort).toBeUndefined();
  });

  it('Gemini: enum numérico vira descrição; o de texto e o do Together ficam', async () => {
    await chat('gemini-3.8-flash');
    await chat('deepseek-ai/DeepSeek-V4.1-Flash');
    const g = calls[0].body.tools[0].function.parameters.properties;
    expect(g.pergunta).toEqual({ type: 'integer', description: 'Número. Valores aceitos: 0, 2.' });
    expect(g.tom.enum).toEqual(['a', 'b']);
    expect(calls[1].body.tools[0].function.parameters).toEqual(faq.parameters);
  });

  it('sem a chave: erro diz qual falta e não chama', async () => {
    vi.stubEnv('GEMINI_API_KEY', '');
    await expect(chat('gemini-3.8-flash')).rejects.toThrow(/GEMINI_API_KEY/);
    expect(calls).toHaveLength(0);
  });
});

describe('transcrição', () => {
  it('Gemini recebe o áudio no pedido, chave fora da URL', async () => {
    reply = () => ({ body: { candidates: [{ content: { parts: [{ text: 'pensando', thought: true }, { text: 'bom dia' }] } }], usageMetadata: { promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 320 }] } } });
    expect(await transcribe(Buffer.from('x'), 'audio/ogg; codecs=opus', 'gemini-3.5-flash-lite')).toEqual({ text: 'bom dia', seconds: 10, error: undefined });
    expect(calls[0].url).toMatch(/gemini-3\.5-flash-lite:generateContent$/);
    expect(calls[0].body.contents[0].parts[0].inlineData).toEqual({ mimeType: 'audio/ogg', data: 'eA==' });
  });

  it('áudio sem fala = sem texto', async () => {
    reply = () => ({ body: { candidates: [{ content: { parts: [{ text: '[sem fala]' }] } }] } });
    expect((await transcribe(Buffer.from('x'), 'audio/ogg', 'gemini-3.5-flash-lite')).text).toBeNull();
  });

  it('modelo padrão continua no Together', async () => {
    reply = () => ({ body: { text: 'oi', duration: 3 } });
    expect(await transcribe(Buffer.from('x'), 'audio/ogg')).toEqual({ text: 'oi', seconds: 3, error: undefined });
    expect(calls[0].url).toContain('api.together.xyz');
  });
});

describe('status e custo', () => {
  it('ping usa o provedor de cada modelo', async () => {
    const h = await aiHealth({ responder: 'deepseek-ai/DeepSeek-V4.1-Flash', vision: 'gemini-3.8-flash' });
    expect(h.ok).toBe(true);
    expect(h.models.map((m) => m.provider)).toEqual(['Together', 'Google AI Studio']);
  });

  it('erros do Google', () => {
    expect(classify(400, 'API key not valid. Please pass a valid API key.')).toBe('invalid_key');
    expect(classify(400, '"message": "Please pass a valid API key"')).toBe('invalid_key');
    expect(classify(429, '{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota"}')).toBe('rate_limited');
  });

  it('preço promocional acaba em 2027; modelo desconhecido fica sem preço', () => {
    expect(geminiPrice('gemini-3.8-flash', Date.parse('2026-12-23'))).toMatchObject({ input: 0.75, output: 3.75 });
    expect(geminiPrice('gemini-3.8-flash', Date.parse('2027-01-02'))).toMatchObject({ input: 1.5, output: 7.5 });
    expect(geminiPrice('gemini-inexistente')).toBeNull();
  });

  it('áudio: 3.1 Flash-Lite cobra entrada em dobro e sai mais caro que o 3.5', () => {
    expect(geminiPrice('gemini-3.1-flash-lite')!.per_minute).toBeCloseTo(0.0012225, 7);
    expect(geminiPrice('gemini-3.5-flash-lite')!.per_minute).toBeCloseTo(0.0010135, 7);
  });

  it('raciocínio que só aparece no total conta como saída', () => {
    expect(usageFromRaw({ usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 150 } })).toEqual({ input: 100, output: 50, cached: 0 });
  });
});
