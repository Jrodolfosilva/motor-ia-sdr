import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readKitJson } from '../src/adapters/kitRepo';
import { appendUser, buildSimulatorContext, createSession } from '../src/adapters/simulator';
import { buildResponderPrompt } from '../src/engine/agents/responder';
import { NO_EMOJI_RULE, stripEmojis } from '../src/engine/emojis';
import { runFollowup } from '../src/engine/followup';
import { runTurn, sendBubbles } from '../src/engine/runTurn';
import type { Agent } from '../src/engine/types';

const EMOJI = /\p{Extended_Pictographic}/u;
const noVision = { supports: () => false, analyze: async () => null };
const agent = (kit: string, patch: Partial<Agent> = {}): Agent => {
  const raw = readKitJson(join(__dirname, `../../kits/floorflex-${kit}/kit.json`));
  return { ...raw.agent, id: raw.key, kit: { id: raw.key, ...raw.kit }, apiKey: 'x', model: 'm', bubble_delay: null, ...patch } as Agent;
};

describe('agente sem emojis', () => {
  it('limpa o emoji e acerta espaço e pontuação', () => {
    expect(stripEmojis('Oi, tudo bem? 😊 Aqui é da FloorFlex!')).toBe('Oi, tudo bem? Aqui é da FloorFlex!');
    expect(stripEmojis('Não consigo abrir por aqui 😅 Me conta por texto?')).toBe('Não consigo abrir por aqui. Me conta por texto?');
    expect(stripEmojis('Boa 🙌🏽!\n😊 Quantos m²? ❤️👨‍👩‍👧 🇧🇷')).toBe('Boa!\nQuantos m²?');
    expect(stripEmojis('1️⃣ A?\n\n2️⃣ B?')).toBe('1) A?\n\n2) B?');
    expect(stripEmojis('40 m² em 10/12, FloorFlex®  ok')).toBe('40 m² em 10/12, FloorFlex®  ok');
  });

  it.each(['modular', 'vinilico'])('kit %s: textos e prompt sem emoji', (kit) => {
    const a = agent(kit);
    expect(a.no_emojis).toBe(true);
    expect(EMOJI.test(JSON.stringify(a))).toBe(false);
    const p = buildResponderPrompt(a, {}, false, '5548999990000', []);
    expect(EMOJI.test(p)).toBe(false);
    expect(p).toContain(NO_EMOJI_RULE);
  });

  it('IA e follow-up com emoji saem limpos; sem a opção, nada muda', async () => {
    const llm = { chat: async ({ tools }: any) => ({ text: tools?.some((t: any) => t.name === 'salvar_dado_lead') ? '' : 'Boa! 😊 Quantos m² são? 🙌', toolCalls: [], raw: {} }) } as any;
    for (const on of [true, false]) {
      const s = createSession('floorflex', '5548999990000', {});
      const ctx = buildSimulatorContext(s, agent('vinilico', { no_emojis: on }), llm, noVision);
      for (const body of ['oi', 'vocês atendem Tubarão?']) { appendUser(s, { type: 'text', body } as any); await runTurn(ctx); }
      await runFollowup(ctx, { kind: 'step', index: 0, plan: { steps: [{ message: 'Conseguiu ver? 😊' }], label: 'x', stage: 'x' } } as any);
      await sendBubbles(ctx, ['😊'], null);
      const out = s.messages.filter((m) => m.role === 'assistant' && m.type === 'text').map((m) => m.body);
      expect(out).toContain(on ? 'Boa! Quantos m² são?' : 'Boa! 😊 Quantos m² são? 🙌');
      expect(out).toContain(on ? 'Conseguiu ver?' : 'Conseguiu ver? 😊');
      expect(out.includes('😊')).toBe(!on);
      if (on) expect(out.join()).not.toMatch(EMOJI);
    }
  });
});
