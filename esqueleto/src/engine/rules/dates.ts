// Datas sem ano ("21 de janeiro", "15/04", "junho") viram data completa, inferindo o ano:
//  - data no passado (saída do emprego, nascimento): ano atual; se cairia no futuro, ano passado.
//  - data no futuro (previsão do parto): ano atual; se já passou há mais de 2 meses, ano que vem.
//  - "ano passado" / "ano que vem" no texto mandam no ano.
// Só data só com ano ("em 2024") fica como está: a IA pergunta o mês.
import type { Agent, RequiredField } from '../types';
import { parseDate } from './classificationRules';
import { stripAccents } from './duration';

export type DateKind = 'past' | 'future';

const MONTHS: Record<string, number> = {
  jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12,
};
const MONTH_RE = '(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*';
const pad = (n: number) => String(n).padStart(2, '0');
const DAY_MS = 86_400_000;

/** Tipo da data do campo: explícito no kit, ou pela chave (saída/nascimento = passado, parto/previsão = futuro). */
export function dateKindFor(field: Pick<RequiredField, 'key'> & { date_kind?: DateKind | null }): DateKind | null {
  if (field.date_kind) return field.date_kind;
  const k = stripAccents(field.key.toLowerCase());
  if (/saida|demiss|deslig|nascimento|admiss/.test(k)) return 'past';
  if (/parto|previsao/.test(k)) return 'future';
  return null;
}

/** Completa o ano de uma data sem ano no texto. Texto sem data incompleta volta igual. */
export function inferYear(value: string, kind: DateKind, now: Date = new Date()): string {
  if (parseDate(value)) return value; // já tem data completa
  const src = value.normalize('NFC');
  const t = stripAccents(src.toLowerCase());
  // parto que já aconteceu ("nasceu dia 10 de outubro") é data passada
  const effective: DateKind = kind === 'future' && bornText(t) ? 'past' : kind;

  let m: RegExpExecArray | null;
  let day: number | null = null;
  let month: number;
  let at: { index: number; length: number };
  if ((m = new RegExp(`\\b(\\d{1,2})\\s*(?:de\\s+)?${MONTH_RE}\\b(?!\\s*(?:de\\s+|/\\s*)?\\d{4})`).exec(t))) {
    day = +m[1]; month = MONTHS[m[2]];
  } else if ((m = /\b(\d{1,2})[/.](\d{1,2})\b(?![/.]\d)/.exec(t))) {
    day = +m[1]; month = +m[2];
  } else if ((m = new RegExp(`\\b${MONTH_RE}\\b(?!\\s*(?:de\\s+|/\\s*)?\\d{4})`).exec(t))) {
    month = MONTHS[m[1]];
  } else return value;
  at = { index: m.index, length: m[0].length };
  if (!month || month > 12 || (day != null && (day < 1 || day > 31))) return value;

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let year = today.getFullYear();
  const build = (y: number) => new Date(y, month - 1, day ?? 1);
  if (/\bano passado\b/.test(t)) year -= 1;
  else if (/\b(ano que vem|proximo ano)\b/.test(t)) year += 1;
  else if (effective === 'past') {
    if (build(year) > today) year -= 1;
  } else if (build(year).getTime() < today.getTime() - 60 * DAY_MS) year += 1;

  const d = build(year);
  if (day != null && d.getDate() !== day) return value; // 31/02 etc.
  const norm = day != null ? `${pad(day)}/${pad(month)}/${year}` : `${pad(month)}/${year}`;
  return src.slice(0, at.index) + norm + src.slice(at.index + at.length);
}

const BORN_RE = /\bnasceu\b/;
const NOT_BORN_RE = /\bn(a|ã)o nasceu\b/;
const bornText = (t: string) => BORN_RE.test(t) && !NOT_BORN_RE.test(t);

/**
 * Data futura (previsão do parto) que já passou: o bebê não "nasceu" no texto e a data é anterior a hoje.
 * Ex: formulário com "12 de abril de 2026" para quem está grávida.
 */
export function isPastExpectedDate(value: string, now: Date = new Date()): boolean {
  const t = stripAccents(value.toLowerCase());
  if (bornText(t)) return false;
  const d = parseDate(value);
  if (!d) return false;
  return d < new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Corrige o ano de uma previsão de parto que o extrator completou errado: a lead disse "20 julho" e veio
 * "20/07/2026" (passado). Se a lead nunca escreveu esse ano, o ano vira a próxima ocorrência da data.
 * Ano que a lead escreveu ("20/07/2026") é respeitado (a confirmação/validação trata depois).
 */
export function fixFutureYear(value: string, leadText: string, now: Date = new Date()): string {
  if (bornText(stripAccents(value.toLowerCase()))) return value;
  const m = /\b(\d{1,2}[/.\-])?(\d{1,2})[/.\-](\d{4})\b/.exec(value);
  if (!m) return value;
  const year = +m[3];
  const day = m[1] ? parseInt(m[1], 10) : 1;
  const month = +m[2];
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const limit = today.getTime() - 60 * DAY_MS;
  if (new Date(year, month - 1, day).getTime() >= limit) return value;
  if (new RegExp(`\\b${year}\\b`).test(leadText)) return value; // ela escreveu esse ano
  let y = year;
  while (new Date(y, month - 1, day).getTime() < limit) y++;
  return value.slice(0, m.index) + m[0].replace(/\d{4}$/, String(y)) + value.slice(m.index + m[0].length);
}

/** Aplica `fixFutureYear` nos campos de data futura (previsão do parto) que o extrator acabou de salvar. */
export function fixExtractedFutureDates(
  agent: Agent, collected: Record<string, unknown>, leadText: string, now?: Date,
): Record<string, unknown> {
  let out = collected;
  for (const f of agent.required_fields) {
    const v = collected[f.key];
    if (typeof v !== 'string' || dateKindFor(f) !== 'future') continue;
    const next = fixFutureYear(v, leadText, now);
    if (next !== v) out = { ...out, [f.key]: next };
  }
  return out;
}

/** Aplica `inferYear` nos campos de data do roteiro. Devolve o mesmo objeto se nada mudou. */
export function normalizeKnownDates(agent: Agent, known: Record<string, unknown>, now?: Date): Record<string, unknown> {
  let out = known;
  for (const f of agent.required_fields) {
    const v = known[f.key];
    const kind = dateKindFor(f);
    if (!kind || typeof v !== 'string' || !v.trim()) continue;
    const next = inferYear(v, kind, now);
    if (next !== v) out = { ...out, [f.key]: next };
  }
  return out;
}
