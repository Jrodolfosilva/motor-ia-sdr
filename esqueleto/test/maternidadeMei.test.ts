import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide } from '../src/engine/agents/qualifier';
import { explanationMessages } from '../src/engine/reception';
import { RequiredFieldsStatus } from '../src/engine/rules/requiredFields';
import type { Agent } from '../src/engine/types';

// Kit de salário-maternidade: quem já contribui por conta própria (MEI/autônoma) não é "mãe de guia".
const raw = JSON.parse(readFileSync(join(__dirname, '../../kits/grupo-prev/kit.json'), 'utf8')).agent;
const agent = { ...raw, required_documents: [], system_prompt: '' } as Agent;
const now = new Date(2026, 11, 28);
const llm = { chat: async () => { throw new Error('regra deveria decidir sem IA'); } } as any;
const classify = async (known: Record<string, string>) => (await decide(llm, agent, [], known, now)).decision.classification;
const missing = (known: Record<string, string>) => new RequiredFieldsStatus(agent.required_fields, known).missingQuestions().map((f) => f.key);

const gestante = { data_parto: 'ainda não nasceu, previsão 10/06/2027' };
const nunca = { ...gestante, situacao_trabalho: 'autônoma/MEI', data_saida_ctps: 'nunca trabalhou registrada' };
const antiga = { ...gestante, situacao_trabalho: 'autônoma/MEI', data_saida_ctps: '10/01/2023' };

describe('maternidade: MEI/autônoma que já contribui', () => {
  it('nunca registrada: pergunta a contribuição antes de classificar', async () => {
    expect(missing(nunca)).toEqual(['contribuicao_inss']);
    expect(await classify(nunca)).toBeNull();
    expect(await classify({ ...nunca, contribuicao_inss: 'já contribuiu: MEI, uns 3 anos' })).toBe('contribui_inss');
    expect(await classify({ ...nunca, contribuicao_inss: 'nunca contribuiu' })).toBe('mae_de_guia_sem_registro');
  });
  it('carteira antiga e MEI hoje: mesma pergunta', async () => {
    expect(missing(antiga)).toEqual(['contribuicao_inss_mei']);
    expect(await classify({ ...antiga, contribuicao_inss_mei: 'já contribuiu: MEI, em dia' })).toBe('contribui_inss_mei');
    expect(await classify({ ...antiga, contribuicao_inss_mei: 'nunca contribuiu' })).toBe('mae_de_guia');
  });
  it('demais casos seguem como antes, sem pergunta nova', async () => {
    const d = { situacao_trabalho: 'desempregada' };
    expect(await classify({ ...d, ...gestante, data_saida_ctps: '10/09/2026' })).toBe('elegivel');
    expect(await classify({ ...d, ...gestante, data_saida_ctps: '10/01/2023' })).toBe('mae_de_guia');
    expect(await classify({ ...d, data_saida_ctps: 'nunca trabalhou registrada', data_parto: '10/05/2026' })).toBe('inelegivel');
    expect(await classify({ situacao_trabalho: 'autônoma/MEI', ...gestante, data_saida_ctps: '10/09/2026' })).toBe('elegivel');
  });
  it('explicação da guia não sai para quem já contribui', () => {
    const text = (k: Record<string, string>) => explanationMessages(agent, k, now).map((m: any) => m.text).join(' ');
    expect(text({ ...nunca, contribuicao_inss: 'já contribuiu: MEI' })).not.toContain('guia');
    expect(text({ ...antiga, contribuicao_inss_mei: 'já contribuiu: MEI' })).not.toContain('guia');
    expect(text({ ...nunca, contribuicao_inss: 'nunca contribuiu' })).toContain('guia');
  });
  it('contribuição leva para a mesma etapa da análise da equipe', () => {
    for (const k of ['contribui_inss', 'contribui_inss_mei']) expect(agent.crm!.actions[`classificado:${k}`].move_to).toBe('em_atendimento');
  });
});
