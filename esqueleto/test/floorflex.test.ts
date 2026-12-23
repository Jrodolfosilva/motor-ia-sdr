import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/engine/types';
import { readKitJson } from '../src/adapters/kitRepo';
import { appendUser, buildSimulatorContext, createSession } from '../src/adapters/simulator';
import { productsBlock } from '../src/engine/products';
import { runTurn } from '../src/engine/runTurn';

const noVision = { supports: () => false, analyze: async () => null };

function agent(): Agent {
  const raw = readKitJson(join(__dirname, '../../kits/floorflex/kit.json'));
  return { ...raw.agent, id: raw.key, kit: { id: raw.key, ...raw.kit }, apiKey: 'x', model: 'm', bubble_delay: null } as Agent;
}

/** Extrator de mentira: devolve os dados de cada chamada; o responder devolve a marca da explicação. */
function llm(extractions: Record<string, string>[]) {
  let n = 0;
  return {
    async chat({ tools }: any) {
      const names = (tools ?? []).map((t: any) => t.name);
      if (!names.includes('salvar_dado_lead')) return { text: '[[EXPLICACAO]]', toolCalls: [], raw: {} };
      const data = extractions[n++] ?? {};
      return { text: '', raw: {}, toolCalls: Object.entries(data).map(([campo, valor]) => ({ name: 'salvar_dado_lead', arguments: { campo, valor, fonte: 'conversa' } })) };
    },
  } as any;
}

async function talk(turns: string[], extractions: Record<string, string>[]) {
  const s = createSession('floorflex', '5548999990000', {});
  const a = agent();
  const model = llm(extractions);
  for (const t of turns) {
    appendUser(s, { type: 'text', body: t } as any);
    await runTurn(buildSimulatorContext(s, a, model, noVision));
  }
  const out = s.messages.filter((m) => m.role === 'assistant' && m.type === 'text').map((m) => m.body);
  return { s, out };
}

describe('kit FloorFlex', () => {
  it('vinílico: lista as 4 perguntas numa mensagem e passa para a equipe quando respondidas', async () => {
    const { s, out } = await talk(
      ['quero piso vinílico', 'Tubarão, 40m², livre, térreo'],
      [{ produto: 'vinílico' }, {}, { cidade: 'Tubarão', metragem: '40 m²', moveis: 'livre', terreo: 'sim' }],
    );
    const list = out.find((t) => t.includes('me confirma'))!;
    expect(list).toContain('1️⃣ *Cidade de instalação:*');
    expect(list).toContain('3️⃣ *Móveis no ambiente:*');
    expect(list).toContain('4️⃣ É pavimento térreo?');
    expect(list).not.toContain('quadra ou playground');
    expect(s.state).toMatchObject({ status: 'handed_off', classification: 'orcamento_vinilico' });
    expect(out.at(-1)).toContain('nossa equipe');
    expect(JSON.stringify(s.messages)).toContain('- Produto: vinílico');
  });

  it('modular: não pergunta de novo o que a pessoa já contou', async () => {
    const { s, out } = await talk(['quero piso modular pra minha quadra em Criciúma'], [{ produto: 'modular', cidade: 'Criciúma' }, { tipo_espaco: 'quadra' }]);
    const list = out.find((t) => t.includes('me confirma'))!;
    expect(list).toContain('1️⃣ *Metragem do espaço:*');
    expect(list).not.toContain('Cidade de instalação');
    expect(list).not.toContain('playground');
    expect(s.state.status).toBe('active');
  });

  it('outro assunto (fornecedor) vai direto para a equipe, sem perguntas', async () => {
    const { s, out } = await talk(['sou representante de colas'], [{ produto: 'outro assunto' }]);
    expect(s.state).toMatchObject({ status: 'handed_off', classification: 'outro_assunto' });
    expect(out.some((t) => t.includes('me confirma'))).toBe(false);
  });

  it('catálogo sem preço, sem link e sem aviso de suplemento', () => {
    const b = productsBlock(agent(), [{ role: 'user', content: 'tem piso vinílico?' }])!;
    expect(b).toContain('Linha Finottato');
    expect(b).not.toMatch(/Suplemento|link de compra do produto|R\$/);
  });
});
