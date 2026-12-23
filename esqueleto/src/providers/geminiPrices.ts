// Preços do Gemini (nível pago, US$ por 1M tokens). A API do Google não informa preço: tabela manual,
// conferida em 23/12/2026 em https://ai.google.dev/gemini-api/docs/pricing
import type { ModelPrice } from './pricing';

type Row = [input: number, output: number, cached: number];

const TABLE: Record<string, Row> = {
  'gemini-4-carbon': [4, 20, 0.2],
  'gemini-4-neon': [3, 15, 0.15],
  'gemini-4-hydrogen': [1.5, 7.5, 0.075],
  'gemini-helium': [1.5, 7.5, 0.075],
  'gemini-3.8-flash': [1.5, 7.5, 0.15],
  'gemini-3.6-flash': [1.5, 7.5, 0.15],
  'gemini-3.5-flash-lite': [0.3, 2.5, 0.03],
  'gemini-3.1-flash-lite': [0.25, 1.5, 0.025],
};
/** Entrada de áudio com preço próprio (nos outros é igual à de texto). */
const AUDIO_INPUT: Record<string, number> = { 'gemini-3.1-flash-lite': 0.5 };
/** Metade do preço até 31/12/2026. */
const PROMO = new Set(['gemini-3.8-flash', 'gemini-3.6-flash']);
const PROMO_END = Date.parse('2027-01-01T00:00:00-08:00');

/** Áudio: 32 tokens por segundo de entrada; saída estimada em 175 tokens de texto por minuto de fala. */
const AUDIO_IN_PER_MIN = 32 * 60;
const TEXT_OUT_PER_MIN = 175;

export function geminiPrice(model: string, now = Date.now()): ModelPrice | null {
  const id = model.trim().replace(/^models\//, '');
  const row = TABLE[id];
  if (!row) return null;
  const k = PROMO.has(id) && now < PROMO_END ? 0.5 : 1;
  const [input, output, cached_input] = row.map((v) => v * k);
  return { input, output, cached_input, per_minute: (AUDIO_IN_PER_MIN * (AUDIO_INPUT[id] ?? input) + TEXT_OUT_PER_MIN * output) / 1_000_000 };
}
