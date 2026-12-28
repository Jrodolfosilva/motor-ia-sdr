import { useState } from 'react';
import { kitFileUrl } from './api';

// Logo ou iniciais e cor do agente (lista, menu, foto de contato no celular do simulador) e nome do segmento.

/** Palavras que se repetem nos nomes e não identificam ninguém. */
const GENERIC = /^(sdr|closer|agente|atendimento|ia|de|da|do|e)$/i;

export function agentInitials(name = ''): string {
  const words = name.replace(/\(.*?\)/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const own = words.filter((w) => !GENERIC.test(w));
  const [a, b] = own.length ? own : words;
  if (!a) return '?';
  if (a.length === 2 && a === a.toUpperCase()) return a; // "CS Suplementos" → CS
  return (a[0] + (b?.[0] ?? '')).toUpperCase();
}

/** [fundo, letra]: a cor sai do nome, então o mesmo agente tem sempre a mesma. */
const TONES = [['#aee7de', '#12403b'], ['#fde0b8', '#6b3f07'], ['#d3d3f7', '#312f86'], ['#e8d6f3', '#5b2a7a'], ['#cfe3fb', '#1d4680'], ['#f9d3d8', '#84253a'], ['#dcebc0', '#3f5511'], ['#10302f', '#ffffff']];
function tone(name = '') {
  let h = 0x811c9dc5; // FNV-1a: nomes parecidos caem em cores diferentes
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return TONES[(h >>> 6) % TONES.length];
}

/** Endereço da logo enviada em Configuração > Geral. null = usa as iniciais. */
export const agentLogoUrl = (key: string, logo?: string | null) => (logo ? kitFileUrl(logo, key) : null);

export function AgentAvatar({ name, logo, size = 40 }: { name?: string; logo?: string | null; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null); // logo que não carregou: volta para as iniciais
  const [background, color] = tone(name);
  if (logo && logo !== broken) return <img className="agent-avatar logo-img" src={logo} width={size} height={size} alt="" onError={() => setBroken(logo)} />;
  return (
    <span className="agent-avatar" style={{ width: size, height: size, background, color, fontSize: Math.round(size * 0.38) }} aria-hidden="true">
      {agentInitials(name)}
    </span>
  );
}

const CATEGORY: Record<string, string> = {
  salario_maternidade: 'Salário-maternidade',
  vendas_ecommerce: 'Venda em loja virtual',
  vendas_saas: 'Venda de software',
  orcamento_servicos: 'Orçamento de serviços',
};
export const categoryLabel = (c: string | null) =>
  !c ? null : CATEGORY[c] ?? (c.charAt(0).toUpperCase() + c.slice(1)).replace(/_/g, ' ');

const WORDS: Record<string, string> = { saida: 'saída', ultimo: 'último', ultima: 'última', numero: 'número', endereco: 'endereço', residencia: 'residência', orcamento: 'orçamento', area: 'área', ctps: 'CTPS', cpf: 'CPF', rg: 'RG', cep: 'CEP', cnpj: 'CNPJ', inss: 'INSS', uf: 'UF' };
/** Chave do roteiro em texto de gente: "data_saida_ctps" → "Data saída CTPS". */
export const humanKey = (k: string) => {
  const t = k.trim().split(/_+/).map((w) => WORDS[w] ?? w.replace(/cao$/, 'ção').replace(/coes$/, 'ções')).join(' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
