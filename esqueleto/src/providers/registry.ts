import type { LlmProvider } from '../engine/types';
import { apiKeyOf, providerOf, PROVIDERS } from './endpoints';
import { openAiCompatible } from './openaiCompatible';

/** LLM do sistema: manda cada chamada para o provedor do modelo, com a chave dele (ignora `apiKey` da chamada). */
export function routedLlm(): LlmProvider {
  const byProvider = { together: openAiCompatible('together'), google: openAiCompatible('google') };
  return {
    async chat(args) {
      const p = providerOf(args.model);
      const apiKey = apiKeyOf(p);
      if (!apiKey) throw new Error(`${PROVIDERS[p].env} não definida (modelo ${args.model}, ${PROVIDERS[p].label})`);
      return byProvider[p].chat({ ...args, apiKey });
    },
  };
}
