// Confirmação dos dados do formulário em mensagem pronta (sem IA): depois da recepção do lead de
// formulário, sai uma lista com cada pergunta em negrito e a resposta da lead, uma por linha:
//   Pode confirmar se os dados estão corretos?
//
//   *Você está desempregada hoje:* Estou desempregada!
//   *Data de saída do último emprego:* 07/12/2025
// A resposta dela ("sim", ou uma correção) segue o fluxo normal (extractor confirma/corrige).
import type { Agent, RequiredField } from './types';
import { stripNamePlaceholder } from './followup';
import { dateKindFor, isPastExpectedDate } from './rules/dates';

/** Chaves que não entram na lista (identificação da lead, não respostas do formulário). */
const SKIP = new Set(['nome', 'name', 'full_name', 'phone', 'phone_number', 'telefone', 'email', 'e-mail']);

/** Rótulo da pergunta na lista (sem "?" no fim). */
export function confirmLabel(key: string, field?: RequiredField): string {
  const raw = field ? field.confirm_label || field.question || field.key : key;
  return raw.trim().replace(/[?:\s]+$/, '');
}

/** Aviso no lugar do "confere?" quando a previsão do parto do formulário já passou. */
export const PAST_EXPECTED_NOTE = '⚠️ essa data já passou. Qual é a data certa?';

/** Formulário diz que ela NÃO está grávida (aí a "previsão" pode ser o nascimento). */
function saysNotPregnant(known: Record<string, unknown>): boolean {
  return Object.entries(known).some(([k, v]) => /gr[aá]vida/i.test(k) && /^\s*n(ã|a)o\b/i.test(String(v ?? '')));
}

/** Monta a mensagem, ou null se o agente não usa / não há dado do formulário. Ordem = a do formulário. */
export function buildFormConfirmation(agent: Agent, known: Record<string, unknown>, now: Date = new Date()): string | null {
  const cfg = agent.form_confirmation;
  if (!cfg?.enabled) return null;
  const lines: string[] = [];
  const pregnantMaybe = !saysNotPregnant(known);
  for (const [key, value] of Object.entries(known)) {
    if (SKIP.has(key.toLowerCase()) || value == null || String(value).trim() === '') continue;
    const field = agent.required_fields.find((f) => f.key === key);
    const v = String(value).trim();
    // previsão do parto no passado para quem está grávida: não pede "confere", pede a data certa
    const wrong = field && pregnantMaybe && dateKindFor(field) === 'future' && isPastExpectedDate(v, now);
    lines.push(`*${confirmLabel(key, field)}:* ${v}${wrong ? ` ${PAST_EXPECTED_NOTE}` : ''}`);
  }
  if (!lines.length) return null;
  // nunca usa o nome da lead (vem errado com frequência)
  const intro = stripNamePlaceholder(cfg.intro?.trim() || 'Pode confirmar se os dados estão corretos?');
  return [intro, lines.join('\n'), cfg.outro?.trim()].filter(Boolean).join('\n\n');
}
