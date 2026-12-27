// Iniciais do agente (foto de contato no celular do simulador) e nome do segmento.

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

export function AgentAvatar({ name, size = 40 }: { name?: string; size?: number }) {
  return (
    <span className="agent-avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} aria-hidden="true">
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
