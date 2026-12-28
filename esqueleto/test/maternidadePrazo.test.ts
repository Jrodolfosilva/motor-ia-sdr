import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide } from '../src/engine/agents/qualifier';
import { explanationMessages } from '../src/engine/reception';
import type { Agent } from '../src/engine/types';

// Kit de salário-maternidade: 12 a 14 meses da saída ao parto pode estar no prazo do INSS, a equipe confere.
const raw = JSON.parse(readFileSync(join(__dirname, '../../kits/grupo-prev/kit.json'), 'utf8')).agent;
const agent = { ...raw, required_documents: [], system_prompt: '' } as Agent;
const now = new Date(2026, 11, 28);
const llm = { chat: async () => { throw new Error('regra deveria decidir sem IA'); } } as any;

async function run(saida: string, seguro = 'não') {
  const known = {
    situacao_trabalho: 'desempregada', data_saida_ctps: saida, seguro_desemprego: seguro,
    data_parto: 'ainda não nasceu, previsão 20/08/2027',
  };
  const text = explanationMessages(agent, known, now).map((m) => m.text).join(' ');
  return { label: (await decide(llm, agent, [], known, now)).decision.classification, guia: text.includes('guia') };
}

describe('maternidade: prazo de 12 a 14 meses', () => {
  it.each([
    ['21/08/2026', 'elegivel', false], // 11 meses
    ['20/08/2026', 'prazo_limite', false], // 12
    ['30/06/2026', 'prazo_limite', false], // 13
    ['20/06/2026', 'prazo_limite', false], // 14
    ['20/05/2026', 'mae_de_guia', true], // 15
  ])('saída em %s: %s', async (saida, label, guia) => {
    expect(await run(saida)).toEqual({ label, guia });
  });
  it('com seguro-desemprego continua elegível', async () => {
    expect(await run('30/06/2026', 'sim')).toEqual({ label: 'elegivel_seguro', guia: false });
  });
  it('vai para EM ATENDIMENTO', () => {
    expect(agent.crm!.actions['classificado:prazo_limite'].move_to).toBe('em_atendimento');
  });
});
