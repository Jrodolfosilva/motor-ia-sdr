// Agente sem emojis (agent.no_emojis): a regra vai no prompt e, por garantia, o texto é limpo na saída.
import type { Agent } from './types';

const ONE = String.raw`(?:\p{Regional_Indicator}|(?![©®™])\p{Extended_Pictographic})[\p{Emoji_Modifier}\u{FE0F}\u{200D}]*`;
const RUN = String.raw`(?:${ONE}[^\S\n]*)+`;
const KEYCAP = /([0-9#*])\u{FE0F}?\u{20E3}/gu;
/** "por aqui 😅 Me conta" → o emoji fazia o papel do ponto final. */
const AS_PERIOD = new RegExp(String.raw`([\p{L}\d)])[^\S\n]*${RUN}(?=\p{Lu})`, 'gu');
const EMOJIS = new RegExp(String.raw`([^\S\n]*)${RUN}`, 'gu');

export const NO_EMOJI_RULE =
  'EMOJIS (regra fixa, sem exceção): NUNCA use emojis, emoticons nem figurinhas, mesmo que a pessoa use ou que mensagens anteriores desta conversa tenham. Passe simpatia só com as palavras.';

/** Tira os emojis e acerta espaço e pontuação em volta. Texto sem emoji volta igual. */
export function stripEmojis(text: string): string {
  const out = text
    .replace(KEYCAP, '$1)')
    .replace(AS_PERIOD, '$1. ')
    .replace(EMOJIS, ' ');
  if (out === text) return text;
  return out.replace(/ +([,!?.;:])/g, '$1').replace(/ {2,}/g, ' ').replace(/^ | $/gm, '');
}

/** Texto que vai para o lead, conforme a opção do agente. */
export const outgoingText = (agent: Pick<Agent, 'no_emojis'>, text: string): string =>
  agent.no_emojis ? stripEmojis(text) : text;
