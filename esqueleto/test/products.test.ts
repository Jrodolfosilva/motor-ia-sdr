import { describe, expect, it } from 'vitest';
import type { Agent, LlmProvider, LlmResult, Product } from '../src/engine/types';
import { runTurn } from '../src/engine/runTurn';
import { productsBlock, productsInFocus } from '../src/engine/products';
import { appendUser, buildSimulatorContext, createSession } from '../src/adapters/simulator';
import { importSendgreenStages } from '../web/src/sendgreenStages';

const noVision = { supports: () => false, analyze: async () => null };

const items: Product[] = [
  {
    id: 'beta_d', name: 'Healthy Beta D - 60 Capsulas', active: true, price: 70, package: '60 cápsulas',
    url: 'https://loja.com/beta-d', summary: 'apoio ao metabolismo', details: 'DETALHE-BETA', image: 'https://img/beta.jpg', keywords: ['betad'],
  },
  { id: 'apis', name: 'HEALTHY APIS - 250 ml - Extrato de Propolis Verde', active: true, price: 25, details: 'DETALHE-APIS' },
  { id: 'velho', name: 'Produto Antigo', active: false, price: 10 },
];

function agent(enabled = true): Agent {
  return {
    id: 'a', kit: { id: 'k', name: 'k', faq: [], media_library: [], products: { enabled, sales_notes: 'Frete grátis acima de R$ 200.', items } },
    provider: 'together', apiKey: 'x', model: 'm', system_prompt: 'persona',
    required_fields: [], required_documents: [], classification_labels: [], handoff_keywords: [], max_turns: 20, debounce_seconds: 0,
    followup_steps: [], log_executions: true,
  };
}

describe('catálogo de produtos', () => {
  it('lista só os ligados; descrição completa só do produto em pauta', () => {
    const none = productsBlock(agent(), [{ role: 'user', content: 'oi, quero emagrecer' }])!;
    expect(none).toContain('[beta_d] Healthy Beta D - 60 Capsulas');
    expect(none).toContain('preço: R$ 70');
    expect(none).toContain('link de compra: https://loja.com/beta-d');
    expect(none).toContain('Frete grátis acima de R$ 200.');
    expect(none).not.toContain('Produto Antigo');
    expect(none).not.toContain('DETALHE-BETA');

    const focus = productsBlock(agent(), [{ role: 'user', content: 'Quanto custa o BETA D?' }])!;
    expect(focus).toContain('DETALHE-BETA');
    expect(focus).not.toContain('DETALHE-APIS');
    expect(productsInFocus(items, [{ role: 'user', content: 'e o betad serve pra mim?' }]).map((p) => p.id)).toEqual(['beta_d']);
    expect(productsInFocus(items, [{ role: 'user', content: 'tem própolis? o healthy apis' }]).map((p) => p.id)).toEqual(['apis']);
  });

  it('desligado = sem catálogo', () => {
    expect(productsBlock(agent(false), [])).toBeNull();
  });

  it('IA pede a foto: sai a foto do produto uma vez só', async () => {
    const s = createSession('a', '5511999990000');
    s.state.openingCompleted = true;
    const llm: LlmProvider = {
      async chat({ system, tools }): Promise<LlmResult> {
        if (system?.startsWith('Você é um extrator')) return { text: '', raw: {}, toolCalls: [] };
        const can = (tools ?? []).some((t) => t.name === 'enviar_foto_produto');
        return { text: 'Olha ele aqui 😊', raw: {}, toolCalls: can ? [{ name: 'enviar_foto_produto', arguments: { produto_id: 'beta_d' } }] : [] };
      },
    };
    appendUser(s, { type: 'text', body: 'tem foto do beta d?' });
    await runTurn(buildSimulatorContext(s, agent(), llm, noVision));
    const out = () => s.messages.filter((m) => m.role === 'assistant').map((m) => `${m.type}:${m.mediaPath ?? m.body}`);
    expect(out()).toEqual(['text:Olha ele aqui 😊', 'image:https://img/beta.jpg']);
    expect(s.state.sentMediaIds).toContain('produto:beta_d');

    appendUser(s, { type: 'text', body: 'manda de novo' });
    await runTurn(buildSimulatorContext(s, agent(), llm, noVision));
    expect(out().filter((x) => x.startsWith('image:'))).toHaveLength(1);
  });
});

describe('modelo chama a ferramenta sem escrever', () => {
  it('pede o texto de novo sem ferramentas e manda texto + foto', async () => {
    const s = createSession('a', '5511999990000');
    s.state.openingCompleted = true;
    const llm: LlmProvider = {
      async chat({ system, tools }): Promise<LlmResult> {
        if (system?.startsWith('Você é um extrator')) return { text: '', raw: {}, toolCalls: [] };
        const can = (tools ?? []).some((t) => t.name === 'enviar_foto_produto');
        return can
          ? { text: '🙂', raw: {}, toolCalls: [{ name: 'enviar_foto_produto', arguments: { produto_id: 'beta_d' } }] }
          : { text: 'O Beta D ajuda no metabolismo 😊', raw: {}, toolCalls: [] };
      },
    };
    appendUser(s, { type: 'text', body: 'me fala do beta d' });
    await runTurn(buildSimulatorContext(s, agent(), llm, noVision));
    expect(s.messages.filter((m) => m.role === 'assistant').map((m) => `${m.type}:${m.mediaPath ?? m.body}`))
      .toEqual(['text:O Beta D ajuda no metabolismo 😊', 'image:https://img/beta.jpg']);
  });
});

describe('importar etapas do Sendgreen', () => {
  it('mantém as etapas do agente, casa pelo mapa/nome e cria as que faltam', () => {
    const r = importSendgreenStages(
      [{ id: 'novo_lead', name: 'Novo lead' }, { id: 'ia', name: 'IA atendendo' }],
      { ia: '2' },
      [
        { id: 2, name: 'Primeiro Contato Realizado', role: null, position: 2 },
        { id: 1, name: 'Novo Lead', role: null, position: 1 },
        { id: 12, name: 'Sem Interesse', role: null, position: 12 },
      ],
    );
    expect(r.stages.map((s) => s.id)).toEqual(['novo_lead', 'ia', 'sem_interesse']);
    expect(r.stage_map).toEqual({ novo_lead: '1', ia: '2', sem_interesse: '12' });
  });
});

describe('lead frio que já respondeu na conversa', () => {
  it('continua no modo lead frio (não pede confirmação de "cadastro")', async () => {
    const { buildResponderPrompt } = await import('../src/engine/agents/responder');
    const a = { ...agent(), required_fields: [{ key: 'objetivo', label: 'Objetivo', question: 'O que busca?' }] };
    const known = { objetivo: 'emagrecer' };
    const cold = buildResponderPrompt(a, known, false, null, [], undefined, { formKeys: [], confirmedKeys: [] });
    expect(cold).toContain('LEAD FRIO');
    expect(cold).not.toContain('LEAD DE FORMULÁRIO');
    const form = buildResponderPrompt(a, known, false, null, [], undefined, { formKeys: ['objetivo'], confirmedKeys: [] });
    expect(form).toContain('LEAD DE FORMULÁRIO');
  });
});
