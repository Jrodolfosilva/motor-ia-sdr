// Card de um serviço na visão geral de Integrações.
export type IntegrationPart = 'geral' | 'falefacil' | 'bitrix' | 'sendgreen' | 'ia' | 'conversas';
/** Provedor de IA e as funções/modelos do agente que passam por ele. */
export interface AiUse { id: 'together' | 'google'; name: string; hasKey: boolean; roles: string[]; models: string[] }
export interface CardStatus { tone: 'success' | 'danger' | 'info' | 'neutral'; text: string }

const MARK = {
  falefacil: ['FF', '#1d4680'], bitrix: ['B', '#0a7ea4'], sendgreen: ['S', '#1c7440'], together: ['T', '#10302f'], google: ['G', '#2459a8'],
} as const;

export function IntegrationCard({ id, name, what, detail, status, onOpen }: {
  id: keyof typeof MARK; name: string; what: string; detail?: string; status: CardStatus; onOpen: () => void;
}) {
  const [letters, color] = MARK[id];
  return (
    <article className="int-card">
      <div className="int-card-head">
        <span className="int-mark" style={{ background: color }} aria-hidden="true">{letters}</span>
        <div><h3>{name}</h3><small>{what}</small></div>
      </div>
      <span className={`badge ${status.tone}`}>{status.text}</span>
      <p>{detail}</p>
      <button type="button" className="btn small" aria-label={`Abrir ${name}`} onClick={onOpen}>Abrir</button>
    </article>
  );
}
