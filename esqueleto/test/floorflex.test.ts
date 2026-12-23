import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/engine/types';
import { readKitJson } from '../src/adapters/kitRepo';
import { appendUser, buildSimulatorContext, createSession } from '../src/adapters/simulator';
import { productsBlock } from '../src/engine/products';
import { runTurn } from '../src/engine/runTurn';
import { sendgreenKnownFields } from '../src/integrations/sendgreenLive';
import { integrationOf } from '../src/integrations/types';

const noVision = { supports: () => false, analyze: async () => null };

function agent(kit: string): Agent {
  const raw = readKitJson(join(__dirname, `../../kits/floorflex-${kit}/kit.json`));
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

async function talk(kit: string, turns: string[], extractions: Record<string, string>[], known: Record<string, unknown> = {}) {
  const s = createSession('floorflex', '5548999990000', known);
  const a = agent(kit);
  const model = llm(extractions);
  for (const t of turns) {
    appendUser(s, { type: 'text', body: t } as any);
    await runTurn(buildSimulatorContext(s, a, model, noVision));
  }
  const out = s.messages.filter((m) => m.role === 'assistant' && m.type === 'text').map((m) => m.body);
  return { s, out };
}

describe('kits FloorFlex (um por conexão do WhatsApp)', () => {
  it('vinílico: "oi" já recebe as 4 perguntas; respondidas, passa para a equipe', async () => {
    const { s, out } = await talk('vinilico', ['oi', 'Tubarão, 40m², livre, térreo'], [{}, { cidade: 'Tubarão', metragem: '40 m²', moveis: 'livre', terreo: 'sim' }]);
    expect(out).toHaveLength(3); // recepção, lista, passagem
    expect(out[1]).toContain('1️⃣ *Cidade de instalação:*');
    expect(out[1]).toContain('3️⃣ *Móveis no ambiente:*');
    expect(out[1]).toContain('4️⃣ É pavimento térreo?');
    expect(out[1]).not.toContain('quadra ou playground');
    expect(s.state).toMatchObject({ status: 'handed_off', classification: 'orcamento' });
    expect(JSON.stringify(s.messages)).toContain('- Cidade: Tubarão');
  });

  it('modular: 3 perguntas, menos o que a pessoa já contou', async () => {
    const all = await talk('modular', ['oi'], [{}]);
    expect(all.out[1]).toContain('3️⃣ O espaço é quadra ou playground?');
    expect(all.out[1]).not.toContain('térreo');
    const { s, out } = await talk('modular', ['orçamento pra minha quadra em Criciúma'], [{ cidade: 'Criciúma', tipo_espaco: 'quadra' }]);
    expect(out[1]).toContain('1️⃣ *Metragem do espaço:*');
    expect(out[1]).not.toContain('Cidade de instalação');
    expect(s.state.status).toBe('active');
  });

  it('extrator que "salva" não informado não tira a pergunta da lista', async () => {
    const { s, out } = await talk('vinilico', ['bom dia'], [{ cidade: 'não informado', metragem: 'Não informada.', moveis: '' }]);
    expect(out[1]).toContain('1️⃣ *Cidade de instalação:*');
    expect(out[1]).toContain('4️⃣ É pavimento térreo?');
    expect(s.customFields).toEqual({});
  });

  it('lead do popup do site: não pergunta de novo o que o formulário já trouxe', async () => {
    const cfg = integrationOf(readKitJson(join(__dirname, '../../kits/floorflex-vinilico/kit.json')))!;
    const known = sendgreenKnownFields({
      phone: '+5548999990000', name: 'Ana',
      custom_fields: { origem: 'Popup site', cidade: 'Tubarão', terreo: '', metragem: 'Até 50 m²', instalacao: 'Sim', email: '' },
    }, cfg);
    expect(known).toEqual({ nome: 'Ana', cidade: 'Tubarão', metragem: 'Até 50 m²' });
    const { s, out } = await talk('vinilico', ['Olá, FloorFlex! Gostaria de um orçamento.'], [{}], known);
    expect(out[1]).toContain('1️⃣ *Móveis no ambiente:*');
    expect(out[1]).toContain('2️⃣ É pavimento térreo?');
    expect(out[1]).not.toMatch(/Cidade de instalação|Metragem do espaço/);
    expect(s.state.status).toBe('active');
  });

  it('catálogo sem preço, sem link e sem aviso de suplemento', () => {
    const b = productsBlock(agent('vinilico'), [{ role: 'user', content: 'tem piso vinílico?' }])!;
    expect(b).toContain('Linha Finottato');
    expect(b).not.toMatch(/Suplemento|link de compra do produto|R\$/);
  });
});
