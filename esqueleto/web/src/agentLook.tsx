// Identidade visual de cada agente (cor + ícone), usada na lista, no simulador e no link público.
// É calculada da chave/nome/segmento: não grava nada no kit e o mesmo agente tem sempre o mesmo visual.
import type { CSSProperties } from 'react';
import { Baby, Bot, Dumbbell, Headset, Home, Layers, ReceiptText, Scale, ShoppingBag, Stethoscope, type LucideIcon } from 'lucide-react';

/** Fundo do avatar com texto branco por cima (contraste ≥ 4,5). */
const COLORS = ['#0f766e', '#6d4bd8', '#b4530f', '#2563c9', '#be3a6b', '#4d7c0f', '#0e7490', '#8b3fb5'];

const ICONS: [RegExp, LucideIcon][] = [
  [/matern|m[ãa]e|prevx|grupo_prev|beb[êe]/i, Baby],
  [/suplement|academia|fitness/i, Dumbbell],
  [/vin[ií]lic|piso|floor|modular/i, Layers],
  [/nota|fiscal|emite/i, ReceiptText],
  [/prev|jur[ií]d|advoca|aux[ií]lio|benef[ií]cio/i, Scale],
  [/cl[ií]nic|sa[úu]de|m[ée]dic|odonto/i, Stethoscope],
  [/im[óo]ve|imobili/i, Home],
  [/venda|ecommerce|loja/i, ShoppingBag],
  [/suporte|atendimento/i, Headset],
];

export function agentLook(key: string, name = '', category: string | null = null): { color: string; Icon: LucideIcon } {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const text = `${key} ${name} ${category ?? ''}`;
  return { color: COLORS[h % COLORS.length], Icon: ICONS.find(([re]) => re.test(text))?.[1] ?? Bot };
}

/** Deixa a cor do agente disponível no CSS como var(--agent). */
export const agentVars = (key: string) => ({ '--agent': agentLook(key).color }) as CSSProperties;

export function AgentAvatar({ agentKey, name, category, size = 40 }: { agentKey: string; name?: string; category?: string | null; size?: number }) {
  const { color, Icon } = agentLook(agentKey, name, category);
  return (
    <span className="agent-avatar" style={{ width: size, height: size, background: color }} aria-hidden="true">
      <Icon size={Math.round(size * 0.5)} strokeWidth={1.8} />
    </span>
  );
}

const CATEGORY: Record<string, string> = {
  salario_maternidade: 'Salário-maternidade',
  vendas_ecommerce: 'Vendas · e-commerce',
  vendas_saas: 'Vendas · SaaS',
  orcamento_servicos: 'Orçamento de serviços',
};
export const categoryLabel = (c: string | null) =>
  !c ? null : CATEGORY[c] ?? (c.charAt(0).toUpperCase() + c.slice(1)).replace(/_/g, ' ');
