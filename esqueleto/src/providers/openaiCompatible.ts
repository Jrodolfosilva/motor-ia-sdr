// OpenAI / Together / DeepSeek / Google (Gemini): mesmo formato chat-completions.
import type { ChatMessage, LlmProvider, LlmResult, ToolDef } from '../engine/types';
import { extraParams, PROVIDERS } from './endpoints';

const ENDPOINTS = {
  openai: 'https://api.openai.com/v1/chat/completions',
  together: PROVIDERS.together.chatUrl,
  deepseek: 'https://api.deepseek.com/chat/completions',
  google: PROVIDERS.google.chatUrl,
} as const;

// Modelos com raciocínio (ex: DeepSeek V4 Pro) levam 30s+ num prompt grande sem cache: 20s cortava
// a resposta e o retry recomeçava do zero. LLM_TIMEOUT_MS ajusta sem mexer no código.
const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 60_000);
const RETRIES = 2;
/** Estouro de tempo repete só uma vez (cada tentativa já esperou o limite inteiro). */
const TIMEOUT_RETRIES = 1;
const isTimeout = (e: unknown) => e instanceof Error && (e.name === 'TimeoutError' || /timeout/i.test(e.message));

function toOpenAiContent(c: ChatMessage['content']) {
  if (typeof c === 'string') return c;
  return c.map((p) => (p.type === 'text'
    ? { type: 'text', text: p.text }
    : { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } }));
}

/** Gemini só aceita `enum` em texto: nos outros tipos os valores vão na descrição (o motor já valida a resposta). */
export function geminiSchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: any = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, k === 'enum' ? v : geminiSchema(v)]));
  if (Array.isArray(out.enum) && out.type !== 'string') {
    out.description = `${out.description ?? ''} Valores aceitos: ${out.enum.join(', ')}.`.trim();
    delete out.enum;
  }
  return out;
}

async function postWithRetry(url: string, apiKey: string, body: unknown, timeoutMs = TIMEOUT_MS): Promise<any> {
  let lastErr: unknown;
  let timeouts = 0;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return res.json();
      const retriable = res.status === 429 || res.status >= 500;
      lastErr = new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
      if (!retriable) throw lastErr;
    } catch (e) {
      lastErr = e;
      const isHttpNonRetriable = e instanceof Error && /^HTTP (4\d\d)/.test(e.message) && !e.message.startsWith('HTTP 429');
      if (isHttpNonRetriable) throw e;
      if (isTimeout(e) && ++timeouts > TIMEOUT_RETRIES) throw e;
    }
    if (attempt < RETRIES) await new Promise((r) => setTimeout(r, 1000));
  }
  throw lastErr;
}

export function openAiCompatible(provider: keyof typeof ENDPOINTS): LlmProvider {
  return {
    async chat({ apiKey, model, messages, system, tools = [], temperature, timeoutMs }): Promise<LlmResult> {
      const payload: Record<string, unknown> = {
        model,
        ...(provider === 'google' ? extraParams('google') : {}),
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          ...messages.map((m) => ({ role: m.role, content: toOpenAiContent(m.content) })),
        ],
      };
      if (temperature !== undefined) payload.temperature = temperature;
      if (tools.length) {
        payload.tools = tools.map((t: ToolDef) => ({ type: 'function', function: provider === 'google' ? { ...t, parameters: geminiSchema(t.parameters) } : t }));
      }

      const raw = await postWithRetry(ENDPOINTS[provider], apiKey, payload, timeoutMs);
      const msg = raw?.choices?.[0]?.message ?? {};
      const toolCalls = (msg.tool_calls ?? []).map((c: any) => {
        let args = {};
        try { args = JSON.parse(c.function?.arguments ?? '{}') ?? {}; } catch { /* {} */ }
        return { name: c.function?.name, arguments: args };
      });
      return { text: msg.content ?? '', toolCalls, raw };
    },
  };
}
