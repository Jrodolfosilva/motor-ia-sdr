// Provedores de IA disponíveis. O provedor sai do nome do modelo ("gemini-…" = Google AI Studio, resto = Together),
// então cada função do agente (resposta, extração, visão, áudio) pode usar um provedor diferente.

export type AiProvider = 'together' | 'google';

export const PROVIDERS: Record<AiProvider, { label: string; env: string; chatUrl: string }> = {
  together: { label: 'Together', env: 'TOGETHER_API_KEY', chatUrl: 'https://api.together.xyz/v1/chat/completions' },
  google: { label: 'Google AI Studio', env: 'GEMINI_API_KEY', chatUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' },
};

export const providerOf = (model: string): AiProvider => (/^(models\/)?gemini-/i.test(model.trim()) ? 'google' : 'together');

export const apiKeyOf = (p: AiProvider): string => (process.env[PROVIDERS[p].env] ?? '').trim();

/** Parâmetros a mais por provedor. Gemini "pensa" por padrão (lento e cobrado como saída): esforço baixo. */
export const extraParams = (p: AiProvider): Record<string, unknown> => (p === 'google' ? { reasoning_effort: 'low' } : {});
