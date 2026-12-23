// Catálogo de produtos (kits de venda): o que entra no prompt do responder e a foto que a IA pode mandar.
// Todos os produtos ativos entram resumidos; a descrição completa só dos que estão em pauta na conversa
// (citados nas últimas mensagens), para não gastar token com o catálogo inteiro a cada turno.
import type { Agent, ChatMessage, MediaItem, Product, ToolDef } from './types';

/** Prefixo dos ids de foto de produto em sentMediaIds / requestedMedia (não colide com a biblioteca). */
export const PRODUCT_MEDIA_PREFIX = 'produto:';

/** Mensagens recentes olhadas para saber que produto está em pauta. */
const FOCUS_WINDOW = 6;
/** No máximo tantos produtos com a descrição completa no prompt. */
const MAX_FOCUS = 3;

export function activeProducts(agent: Agent): Product[] {
  const c = agent.kit.products;
  if (!c?.enabled) return [];
  return (c.items ?? []).filter((p) => p.active !== false && p.id && p.name);
}

const norm = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Nome curto: o que vem antes do primeiro " - " (ex: "Healthy Beta D - 60 Capsulas" → "Healthy Beta D"). */
export function shortName(p: Product): string {
  return p.name.split(/\s+-\s+/)[0].trim() || p.name;
}

/**
 * Termos que indicam o produto na conversa: nome curto, nome curto sem a 1ª palavra (a pessoa fala
 * "beta d", não "healthy beta d") e palavras-chave.
 */
function terms(p: Product): string[] {
  const short = norm(shortName(p));
  const tail = short.split(' ').slice(1).join(' ');
  return [...[short, tail].filter((t) => t.length >= 4), ...(p.keywords ?? []).map(norm).filter((t) => t.length >= 3)];
}

const textOf = (m: ChatMessage) =>
  typeof m.content === 'string' ? m.content : m.content.map((c) => (c.type === 'text' ? c.text : '')).join(' ');

/** Produtos citados nas últimas mensagens (mais recente primeiro). */
export function productsInFocus(products: Product[], history: ChatMessage[]): Product[] {
  const recent = history.slice(-FOCUS_WINDOW).reverse().map((m) => ` ${norm(textOf(m))} `);
  const hits: { p: Product; at: number }[] = [];
  for (const p of products) {
    const ts = terms(p);
    const at = recent.findIndex((t) => ts.some((term) => t.includes(` ${term} `)));
    if (at >= 0) hits.push({ p, at });
  }
  return hits.sort((a, b) => a.at - b.at).slice(0, MAX_FOCUS).map((h) => h.p);
}

const brl = (v: number) => `R$ ${v.toFixed(2).replace('.', ',').replace(',00', '')}`;

function productLine(p: Product, canPhoto: boolean): string {
  const bits = [
    p.package ? `embalagem: ${p.package}` : null,
    p.price != null ? `preço: ${brl(p.price)}${p.price_note ? ` (${p.price_note})` : ''}` : p.price_note ? `preço: ${p.price_note}` : null,
    p.dose ? `modo de uso: ${p.dose}` : null,
    p.duration_days ? `dura cerca de ${p.duration_days} dias` : null,
    p.url ? `link de compra: ${p.url}` : null,
    canPhoto && p.image ? 'tem foto (enviar_foto_produto)' : null,
  ].filter(Boolean);
  return `- [${p.id}] ${p.name}${p.summary ? ` - ${p.summary}` : ''}${bits.length ? `\n    ${bits.join(' | ')}` : ''}`;
}

const SUPPLEMENT_DISCLAIMER = 'Suplemento não é remédio: não prometa cura nem trate doença. Se a pessoa tiver condição de saúde, gestação ou usar medicamento, recomende conversar com o médico ou nutricionista antes.';

/** Bloco do catálogo para o prompt do responder. null = agente sem produtos. */
export function productsBlock(agent: Agent, history: ChatMessage[], sentMediaIds: string[] = []): string | null {
  const products = activeProducts(agent);
  if (!products.length) return null;
  const sent = new Set(sentMediaIds);
  const canPhoto = (p: Product) => !!p.image && !sent.has(PRODUCT_MEDIA_PREFIX + p.id);
  const focus = productsInFocus(products, history).filter((p) => p.details);
  const parts = [
    '### CATÁLOGO DE PRODUTOS',
    'Estes são os ÚNICOS produtos que vendemos. Use só estas informações: nunca invente preço, composição, benefício, prazo ou promoção. Se não souber algo do produto, diga que vai confirmar com a equipe.',
    (agent.kit.products?.disclaimer ?? SUPPLEMENT_DISCLAIMER).trim(),
    // catálogo sem página de compra (venda por orçamento): não há link para mandar
    products.some((p) => p.url) ? 'Para COMPRAR: mande o link de compra do produto (a pessoa finaliza no site). Mande o link quando ela quiser comprar ou pedir, um produto por vez, sem empurrar link antes da hora.' : '',
    products.map((p) => productLine(p, canPhoto(p))).join('\n'),
  ];
  const notes = agent.kit.products?.sales_notes?.trim();
  if (notes) parts.push(`ORIENTAÇÕES DE VENDA:\n${notes}`);
  if (focus.length) {
    parts.push(`DETALHES DOS PRODUTOS EM PAUTA NA CONVERSA (use para responder dúvidas; não cole o texto, resuma no seu tom):\n${focus.map((p) => `## ${p.name}\n${p.details!.trim()}`).join('\n\n')}`);
  }
  return parts.filter(Boolean).join('\n');
}

/** Produtos com foto ainda não enviada nesta conversa. */
export function photoProducts(agent: Agent, sentMediaIds: string[]): Product[] {
  const sent = new Set(sentMediaIds);
  return activeProducts(agent).filter((p) => p.image && !sent.has(PRODUCT_MEDIA_PREFIX + p.id));
}

export function productPhotoTool(items: Product[]): ToolDef {
  return {
    name: 'enviar_foto_produto',
    description: 'Envia a foto de um produto do catálogo. Chame junto com a sua resposta em texto quando a pessoa pedir para ver o produto ou quando mostrar ajudar na decisão (cada foto no máximo uma vez).',
    parameters: {
      type: 'object',
      properties: { produto_id: { type: 'string', enum: items.map((p) => p.id), description: 'Id do produto no catálogo.' } },
      required: ['produto_id'],
    },
  };
}

/** Foto do produto como item de mídia (o canal envia igual a um item da biblioteca). */
export function productMedia(p: Product): MediaItem | null {
  if (!p.image) return null;
  return { id: PRODUCT_MEDIA_PREFIX + p.id, type: 'image', path: p.image, caption: shortName(p) };
}

/** Fotos de produto pedidas, como itens de mídia. */
export function productMediaFor(agent: Agent, ids: string[]): MediaItem[] {
  const want = new Set(ids.filter((id) => id.startsWith(PRODUCT_MEDIA_PREFIX)));
  if (!want.size) return [];
  return activeProducts(agent).map(productMedia).filter((m): m is MediaItem => !!m && want.has(m.id));
}
