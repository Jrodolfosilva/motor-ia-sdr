import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide } from '../src/engine/agents/qualifier';
import { explanationMessages } from '../src/engine/reception';
import { RequiredFieldsStatus } from '../src/engine/rules/requiredFields';
import type { Agent } from '../src/engine/types';

// Kit de salário-maternidade: da saída do emprego ao parto cabem 14 meses, ou 26 com seguro-desemprego.
const raw = JSON.parse(readFileSync(join(__dirname, '../../kits/grupo-prev/kit.json'), 'utf8')).agent;
const agent = { ...raw, required_documents: [], system_prompt: '' } as Agent;
const now = new Date(2026, 11, 28);
const llm = { chat: async () => { throw new Error('regra deveria decidir sem IA'); } } as any;
const base = { situacao_trabalho: 'desempregada', data_parto: 'ainda não nasceu, previsão 20/08/2027' };

async function run(saida: string, seguro?: string) {
  const known: Record<string, string> = { ...base, data_saida_ctps: saida, ...(seguro ? { seguro_desemprego: seguro } : {}) };
  const text = explanationMessages(agent, known, now).map((m) => m.text).join(' ');
  return { label: (await decide(llm, agent, [], known, now)).decision.classification, guia: text.includes('guia') };
}
const asks = (saida: string) =>
  new RequiredFieldsStatus(agent.required_fields, { ...base, data_saida_ctps: saida }).missingQuestions().some((f) => f.key === 'seguro_desemprego');

describe('maternidade: prazo de 14 meses, 26 com seguro-desemprego', () => {
  it.each([
    ['30/06/2026', undefined, 'elegivel', false], // 13 meses
    ['20/06/2026', undefined, 'elegivel', false], // 14
    ['20/05/2026', 'não', 'mae_de_guia', true], // 15
    ['20/05/2026', 'sim', 'elegivel_seguro', false], // 15
    ['20/06/2025', 'sim', 'elegivel_seguro', false], // 26
    ['20/05/2025', undefined, 'mae_de_guia', true], // 27: o seguro já não muda nada
    ['20/05/2025', 'sim', 'mae_de_guia', true],
    ['20/12/2025', 'não', 'mae_de_guia', true], // 20
  ])('saída em %s, seguro %s: %s', async (saida, seguro, label, guia) => {
    expect(await run(saida, seguro)).toEqual({ label, guia });
  });
  it('só pergunta o seguro quando ele decide o caso', () => {
    expect(['20/06/2026', '20/05/2026', '20/06/2025', '20/05/2025'].map(asks)).toEqual([false, true, true, false]);
  });
  it('saída há 13 meses e bebê já nascido no prazo: urgente', async () => {
    const known = { situacao_trabalho: 'desempregada', data_saida_ctps: '10/11/2025', data_parto: 'nasceu em 01/12/2026' };
    expect((await decide(llm, agent, [], known, now)).decision.classification).toBe('elegivel_urgente');
  });
});
