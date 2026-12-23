// Módulo de integração: um CANAL (WhatsApp: Fale Fácil) + um CRM (Bitrix24). Cada um é independente,
// para dar para combinar depois com outros (ex: Fale Fácil + outro CRM). A configuração sem segredo
// fica no kit (agent.integration); chaves e tokens ficam na coleção `integration_secrets`.

/** falefacil = WhatsApp pelo Fale Fácil + lead no Bitrix. sendgreen = WhatsApp, inbox e kanban no Sendgreen. */
export type ChannelProvider = 'falefacil' | 'sendgreen';
export type CrmProvider = 'bitrix' | 'sendgreen';

/** Campo do lead no CRM ↔ dado do atendimento. */
export interface FieldMapping {
  /** Código do campo no CRM (ex: UF_CRM_LEAD_1782484149747, NAME). */
  crm_field: string;
  /** Chave da pergunta do roteiro (ex: data_parto), "nome", ou um rótulo livre (vira contexto para a IA). */
  key: string;
  /** Gravar de volta no CRM quando a IA coletar/corrigir o dado. */
  write_back?: boolean;
}

export interface IntegrationConfig {
  /** Atendimento real ligado. Desligado = webhooks chegam e são ignorados. */
  enabled: boolean;
  channel: ChannelProvider;
  crm: CrmProvider;
  /**
   * Quem manda o template de abertura (lead de formulário):
   * engine = o motor, quando o CRM avisa que o lead entrou (robô/webhook do Bitrix chama /hooks/bitrix/...);
   * external = a automação do CRM (robô do Fale Fácil); o motor assume quando a lead responder.
   */
  opening_mode: 'engine' | 'external';
  /** Etapa do kit (agent.crm.stages[].id) → etapa do CRM (STATUS_ID). */
  stage_map: Record<string, string>;
  /** Etapas do CRM (STATUS_ID) em que a IA atende. Vazio = todas. Card fora delas = a equipe assumiu. */
  active_stages: string[];
  /**
   * Sendgreen: etapas de ENTRADA (onde o CRM põe o contato novo). A IA só pega daqui contato novo, com id maior
   * que `entry_min_contact_id`; o card antigo parado na entrada continua com a equipe.
   */
  entry_stages: string[];
  /** Sendgreen: id do último contato que já existia quando a IA foi ligada. Vazio = não pega ninguém da entrada. */
  entry_min_contact_id: number | null;
  field_map: FieldMapping[];
  handoff: {
    /** Transferir o chat do Canal Aberto ao passar para a equipe. */
    transfer_type: 'user' | 'queue';
    transfer_id: string | null;
    /** Trocar o responsável do lead ao passar para a equipe. */
    assign_user_id: string | null;
  };
  /**
   * Avisar o responsável do lead no sino do Bitrix: conversa começou, IA moveu o card, IA passou para a equipe
   * e lead escreveu com a equipe atendendo.
   */
  notify_responsible: boolean;
  /** Copiar as mensagens da IA na timeline do lead (a API oficial não replica no chat do Bitrix). */
  mirror_to_timeline: boolean;
  /**
   * Por onde sai a mensagem da IA (canal Fale Fácil). 'falefacil' = API do Fale Fácil (não aparece no chat do
   * Bitrix). 'bitrix' = mensagem no chat do Canal Aberto do lead (o Bitrix entrega pelo conector e fica salva
   * no "Abrir conversa"), texto e arquivo; sem chat aberto, cai na API do Fale Fácil (se houver chave). Template só pela API.
   * Em 'bitrix' a trava "humano escreveu no chat" sai: a IA para só pela etapa do card.
   */
  send_via: 'falefacil' | 'bitrix';
  /** Só atende estes telefones (teste). Vazio = todos. */
  test_phones: string[];
  /** Sendgreen: id da conta WhatsApp (tela Motor IA do Sendgreen). */
  sendgreen_account_id: number | null;
  /** Sendgreen: etiqueta do kit (agent.crm.labels[].id) → etiqueta do chat no Sendgreen (id). */
  label_map: Record<string, string>;
  /**
   * Alerta de erro no WhatsApp da equipe: a IA falhou numa conversa (card vai para EM ATENDIMENTO) ou a
   * integração foi desligada no painel. Telefones com DDI, só dígitos. Vazio = sem alerta.
   */
  alert_phones: string[];
  /**
   * Agente com canal Sendgreen cuja conexão envia o alerta (texto livre, sem template). O número oficial do
   * Fale Fácil não serve: fora da janela de 24 h a Meta só aceita template.
   */
  alert_sender_agent: string | null;
}

export const defaultIntegration = (): IntegrationConfig => ({
  enabled: false,
  channel: 'falefacil',
  crm: 'bitrix',
  opening_mode: 'external',
  stage_map: {},
  active_stages: [],
  entry_stages: [],
  entry_min_contact_id: null,
  field_map: [],
  handoff: { transfer_type: 'user', transfer_id: null, assign_user_id: null },
  notify_responsible: true,
  mirror_to_timeline: false,
  send_via: 'falefacil',
  test_phones: [],
  sendgreen_account_id: null,
  label_map: {},
  alert_phones: [],
  alert_sender_agent: null,
});

export function integrationOf(raw: Record<string, any> | null | undefined): IntegrationConfig | null {
  const i = raw?.agent?.integration;
  if (!i) return null;
  const d = defaultIntegration();
  return { ...d, ...i, handoff: { ...d.handoff, ...(i.handoff ?? {}) }, field_map: i.field_map ?? [], stage_map: i.stage_map ?? {}, active_stages: i.active_stages ?? [], entry_stages: i.entry_stages ?? [], test_phones: i.test_phones ?? [], label_map: i.label_map ?? {}, alert_phones: i.alert_phones ?? [] };
}

/** Segredos por agente (nunca vão para o kit.json nem voltam inteiros para o painel). */
export interface IntegrationSecrets {
  falefacil_api_key?: string | null;
  /** X-Webhook-Token da aba Desenvolvedor da conexão (valida que o webhook veio do Fale Fácil). */
  falefacil_webhook_token?: string | null;
  /** Webhook de entrada do Bitrix (https://<portal>.bitrix24.com.br/rest/<user>/<código>/). */
  bitrix_webhook_url?: string | null;
  /** Sendgreen: URL da API (…/api/v1), chave da API e segredo de assinatura dos eventos (tela Motor IA). */
  sendgreen_api_url?: string | null;
  sendgreen_api_key?: string | null;
  sendgreen_signing_secret?: string | null;
}

/** Mensagem recebida, já normalizada (Meta Cloud API ou WAPI). */
export interface InboundMessage {
  id: string;
  /** Telefone só com dígitos, como veio. */
  from: string;
  name?: string | null;
  fromMe: boolean;
  isGroup: boolean;
  type: 'text' | 'audio' | 'image' | 'document' | 'video' | 'sticker' | 'reaction' | 'other';
  text: string;
  media?: { id?: string | null; url?: string | null; mime?: string | null; filename?: string | null } | null;
}
