// Tipos centrais do motor. Nada aqui depende de Express, banco ou WhatsApp.

export type ProviderName = 'together' | 'google' | 'openai' | 'anthropic' | 'deepseek';
export type ModelRole = 'responder' | 'extractor' | 'qualifier' | 'vision';

/** PERGUNTA do roteiro: dado que o lead informa por texto. */
export interface RequiredField {
  key: string;
  label: string;
  question: string;
  /** Como confirmar quando o dado já veio do formulário (Meta/LP). Opcional. */
  confirm_question?: string | null;
  /** Rótulo curto na mensagem pronta de confirmação do formulário. Vazio = a pergunta. */
  confirm_label?: string | null;
  /** Rótulo curto no resumo para a equipe. Vazio = o label (que pode trazer instruções para a IA). */
  note_label?: string | null;
  /**
   * A pergunta como pedaço de frase (ex: "em qual cidade vai ser"). Com ela em todas as que faltam, {perguntas}
   * vira uma frase corrida em vez de lista numerada.
   */
  short_question?: string | null;
  /** Por que precisamos desse dado. A IA usa para reforçar quando o lead não sabe, recusa ou responde vago. */
  why?: string | null;
  /** Como o lead consegue descobrir/responder (onde olhar, o que serve como aproximação). */
  help?: string | null;
  /** Quantas vezes a IA reforça e pede de novo antes de deixar para a equipe. Vazio = padrão (2). */
  insist?: number | null;
  /** Follow-up se a lead parar de responder nesta pergunta. Vazio = sequência padrão do agente. */
  followup?: FollowUpStep[] | null;
  /**
   * Pergunta condicional: só entra no roteiro quando TODAS estas regras batem com o que já se sabe
   * (ex: seguro-desemprego só se a saída do emprego fica a 12+ meses do parto). Vazio = sempre.
   */
  ask_if?: Rule[] | null;
  /**
   * Campo de data: 'past' (saída, nascimento) ou 'future' (previsão do parto). Data sem ano ganha o ano
   * inferido. Vazio = deduz pela chave (saida/nascimento/parto/previsao).
   */
  date_kind?: 'past' | 'future' | null;
}

export type DocumentFileType = 'image' | 'pdf';

/** DOCUMENTO do roteiro: arquivo que o lead envia para comprovar dados. */
export interface RequiredDocument {
  key: string;
  /** O que é (ex: "Print da Carteira de Trabalho"). */
  label: string;
  /** Formatos aceitos. */
  file_types: DocumentFileType[];
  /** O que serve como esse documento (ex: "ultrassom", "cartão da gestante"). */
  accepted: string[];
  /** Onde/como o lead consegue o documento. Usado quando ele não sabe ou não tem. */
  how_to_get?: string | null;
  /** Como pedir o documento. */
  request_message: string;
  /** Keys das PERGUNTAS que este documento comprova (ex: print_ctps → data_saida_ctps). */
  validates?: string[];
  /** Quando pedir (texto livre para a IA). Vazio = sempre. Ex: "só se já trabalhou registrada". */
  condition?: string | null;
  /** Por que precisamos do documento. A IA usa para reforçar quando o lead não tem, recusa ou manda errado. */
  why?: string | null;
  /** Quantas vezes a IA reforça e pede de novo antes de deixar para a equipe. Vazio = padrão (2). */
  insist?: number | null;
  /**
   * Essencial: sem ele não dá pra seguir. Resposta errada, vaga, sem sentido ou recusa → a IA pede de novo
   * sempre (nunca libera). Só passa para o próximo documento se a lead disser que manda depois ou que não
   * tem no momento: aí fica pendente (a IA avisa que é essencial) e é lembrado no fim.
   */
  essential?: boolean | null;
  /** Follow-up se a lead parar de responder neste documento. Vazio = sequência padrão do agente. */
  followup?: FollowUpStep[] | null;
}

export type RuleOperator =
  | 'present'
  | 'contains_any'
  | 'not_contains_any'
  | 'gte_months'
  | 'lt_months'
  | 'months_since_gte'
  | 'months_since_lt'
  /** Meses entre a data de `field` e a data de `to_field` (ex: saída do emprego → parto). */
  | 'months_to_field_gte'
  | 'months_to_field_lt';

export interface Rule {
  field: string;
  operator: RuleOperator;
  value?: unknown;
  /** Segunda data, para months_to_field_*: conta os meses de `field` até `to_field`. */
  to_field?: string | null;
}

export interface ClassificationLabel {
  key: string;
  label: string;
  description: string;
  outcome: 'qualify' | 'disqualify';
  rules?: Rule[];
  disqualify_message?: string | null;
  lost_reason_id?: number | null;
  chat_label_id?: number | null;
}

/**
 * Passo de follow-up: `delay_minutes` conta a partir da última mensagem da conversa
 * (a resposta da IA ou o follow-up anterior). `{nome}` = primeiro nome da lead.
 */
/** Horário em que o follow-up pode sair (Brasília). Fora dele, espera a próxima abertura. */
export interface FollowupHours {
  /** Dias da semana: 0 = domingo … 6 = sábado. */
  days: number[];
  /** "HH:MM" */
  start: string;
  end: string;
}

export interface FollowUpStep {
  step: number;
  delay_minutes: number;
  message: string;
  is_active: boolean;
  /**
   * Template da Meta (id em agent.templates) usado quando a janela de 24h do WhatsApp já fechou
   * (fora dela só sai template). Vazio = fora da janela este passo é pulado.
   */
  template_id?: string | null;
}

// ---------- Templates da Meta (WhatsApp oficial) ----------

/**
 * Template aprovado na Meta, cadastrado à mão (o cliente cria e aprova no WhatsApp Manager).
 * `params[i]` = valor de {{i+1}}: "{nome}" (primeiro nome), "{campo:<key>}" (dado da lead) ou texto fixo.
 */
export interface WhatsAppTemplate {
  id: string;
  /** Nome exato na Meta (ex: atendimento_4). */
  name: string;
  /** Idioma (padrão pt_BR). */
  lang?: string | null;
  /** Texto como foi aprovado, com {{1}}, {{2}}... (vai para o histórico da IA). */
  body: string;
  params?: string[];
  /** Cabeçalho com mídia (opcional): arquivo do kit ("media/...") ou URL pública. */
  header?: { type: 'image' | 'video' | 'document'; path?: string | null; url?: string | null } | null;
  note?: string | null;
}

export interface MediaItem {
  id: string;
  type: 'image' | 'video' | 'document' | 'audio';
  path: string;
  mime?: string;
  file_name?: string;
  caption?: string;
  when_to_use?: string;
  send_on_handoff?: boolean;
  /** O que o áudio/vídeo diz. Entra no histórico para a IA saber o que já foi falado. */
  transcript?: string | null;
  /** Vídeo-recado do WhatsApp (a "bolinha": vídeo curto, redondo, sem legenda). */
  video_note?: boolean;
}

// ---------- Recepção (1º contato) ----------

export type ReceptionKind = 'text' | 'audio' | 'video';

/** Mensagem pronta que lista os dados do formulário para a lead confirmar (sem IA). */
export interface FormConfirmation {
  enabled: boolean;
  /** Antes da lista. `{nome}` = primeiro nome. Vazio = "{nome}, pode confirmar se os dados estão corretos?". */
  intro?: string | null;
  /** Depois da lista (opcional). */
  outro?: string | null;
}

/**
 * Pergunta frequente. `answer` = o que a IA sabe para responder com as palavras dela.
 * `replies` = respostas prontas (texto fixo, áudio ou vídeo da equipe); o motor alterna o formato.
 */
export interface FaqEntry {
  question: string;
  answer: string;
  replies?: ReceptionMessage[] | null;
}

/** Uma mensagem da recepção: texto, ou áudio/vídeo gravado pela equipe. */
export interface ReceptionMessage {
  kind: ReceptionKind;
  /** false = desligada (mantém o conteúdo salvo, mas não envia). */
  enabled?: boolean;
  /** Texto (kind=text). */
  text?: string | null;
  /** Arquivo (kind=audio|video), caminho relativo à pasta do kit. */
  media?: { path: string; mime?: string; file_name?: string } | null;
  /** Legenda do vídeo (vídeo normal; vídeo-recado não tem legenda). */
  caption?: string | null;
  /** O que o áudio/vídeo diz (a IA não ouve o arquivo; usa isto como contexto). */
  transcript?: string | null;
  /** Vídeo vai como vídeo-recado (bolinha, até 60 s). Vazio = sim; false = vídeo normal. */
  video_note?: boolean | null;
}

export interface ReceptionScenario {
  /** Mensagens em ordem (normalmente 2: apresentação + transição). Vazia = sem recepção. */
  messages: ReceptionMessage[];
  /** Depois da recepção: esperar o lead responder, ou a IA já seguir no mesmo turno. */
  after: 'wait' | 'continue';
}

// ---------- CRM / Kanban ----------

/** Etapa (coluna) do kanban no CRM. `id` = id no CRM (por enquanto, cadastrado à mão). */
export interface CrmStage { id: string; name: string }

/** Etiqueta da conversa no CRM. */
export interface CrmLabel { id: string; name: string; color?: string | null }

/** O que fazer no CRM quando um marco do atendimento acontece. */
export interface CrmAction {
  /** Mover o card para esta etapa (id). Vazio = não mexe na etapa. */
  move_to?: string | null;
  add_labels?: string[];
  remove_labels?: string[];
}

export interface CrmConfig {
  stages: CrmStage[];
  labels: CrmLabel[];
  /** Ação por marco (ver engine/crm.ts: CRM_EVENTS). Classificação: "classificado:<key do rótulo>". */
  actions: Record<string, CrmAction>;
  /** Card só anda para a frente (ordem de `stages`). Padrão: true. */
  forward_only?: boolean;
}

/** Conduta e limites: regras negativas + bloqueios de mídia com mensagem fixa. */
export interface Guardrails {
  /** Regras para a IA (fora do escopo, conversa sem sentido, tentativa de mudar instruções…). */
  rules: string[];
  /** Mensagem fixa quando a lead manda vídeo (vazio = a IA responde sozinha). */
  video_reply?: string | null;
  /** Mensagem fixa quando o áudio não deu pra transcrever (vazio = passa para humano). */
  audio_fail_reply?: string | null;
  /** Mensagem fixa quando foto/PDF não deu pra ler. */
  file_fail_reply?: string | null;
  /**
   * Foto/PDF da lead: 'reply' = arquivo ilegível ganha a mensagem fixa e a conversa segue;
   * 'handoff' = arquivo ilegível passa para humano; 'accept' = toda foto/PDF conta como o próximo
   * documento do roteiro (sem pedir reenvio); lido, a IA pede o seguinte e, com todos recebidos,
   * passa para a equipe; não lido, passa direto para a equipe sem avisar a lead;
   * 'team' = a IA não lê: toda foto/PDF passa a conversa para a equipe, sem avisar a lead.
   */
  file_fail_action?: 'reply' | 'handoff' | 'accept' | 'team';
}

/** Módulo de explicação: mensagens fixas entre as perguntas e o pedido de documentos. */
export interface ExplanationModule {
  enabled: boolean;
  /** Sai logo depois da recepção, sem esperar nenhuma resposta (ex: lista {perguntas} na abertura). Ignora trigger_fields. */
  at_start?: boolean;
  /** Mensagens em ordem (texto, áudio ou vídeo). `{perguntas}` no texto = perguntas que ainda faltam (lista numerada, ou frase corrida com short_question). */
  messages: ReceptionMessage[];
  /** Depois de enviar: IA já pede o 1º documento, ou espera o lead responder. */
  after: 'wait' | 'continue';
  /** Dispara quando estas perguntas estiverem respondidas/confirmadas. Vazio = todas as perguntas. */
  trigger_fields: string[];
  /**
   * Explicações alternativas: a primeira cujas regras batem (todas) com os dados da lead substitui
   * `messages` (ex: "mãe de guia" recebe a explicação da contribuição). Nenhuma bate = `messages`.
   */
  variants?: ExplanationVariant[] | null;
}

export interface ExplanationVariant {
  /** Nome para o painel (ex: "Mãe de guia"). */
  label?: string | null;
  when: Rule[];
  messages: ReceptionMessage[];
}

export interface Reception {
  /** Lead de volume (frio, sem dados): recepção + "vou te fazer umas perguntas". */
  volume: ReceptionScenario;
  /** Lead de formulário (pré-qualificado): apresentação + seguir para confirmar dados e pedir documentos. */
  form: ReceptionScenario;
  /** Acrescenta "Atendemos em todo o Brasil, com forte presença em <UF do DDD>" à 1ª mensagem de texto. */
  append_state_presence?: boolean;
}

// ---------- Produtos (kits de venda) ----------

/** Produto do catálogo: o que a IA sabe para tirar dúvidas, ofertar e mandar o link de compra. */
export interface Product {
  id: string;
  name: string;
  /** Desligado = fica cadastrado, mas a IA não oferta nem cita. */
  active: boolean;
  /** Página de compra (checkout da loja). A IA manda este link quando a pessoa quiser comprar. */
  url?: string | null;
  price?: number | null;
  /** Observação de preço (ex: "3 por R$ 250", "frete grátis acima de R$ 200"). */
  price_note?: string | null;
  /** Embalagem (ex: "60 cápsulas", "250 ml"). */
  package?: string | null;
  /** Modo de uso (ex: "2 cápsulas ao dia"). */
  dose?: string | null;
  /** Quantos dias 1 unidade dura no uso indicado (recompra). Vazio = sem aviso de recompra. */
  duration_days?: number | null;
  /** Quantos dias antes de acabar avisar a pessoa (recompra). Vazio = padrão do catálogo. */
  remind_days_before?: number | null;
  /** Resumo curto (sempre no prompt): para que serve, para quem. */
  summary?: string | null;
  /** Descrição completa (só entra no prompt quando o produto está em pauta na conversa). */
  details?: string | null;
  /** Foto do produto (URL pública ou arquivo media/... do kit). A IA pode enviar. */
  image?: string | null;
  /** Palavras que indicam que a conversa é sobre este produto (além do nome). */
  keywords?: string[];
}

export interface ProductCatalog {
  enabled: boolean;
  /** Orientação de venda (ex: "ofereça o combo quando...", "frete: ..."). */
  sales_notes?: string | null;
  /** Aviso obrigatório sobre os produtos. Ausente = aviso de suplemento alimentar (padrão antigo); "" = sem aviso. */
  disclaimer?: string | null;
  /** Padrão de "avisar X dias antes de acabar" (recompra). */
  remind_days_before?: number | null;
  items: Product[];
}

export interface Kit {
  id: string;
  name: string;
  company_info?: string | null;
  faq: FaqEntry[];
  media_library: MediaItem[];
  /** Catálogo de produtos (kits de venda). Ausente/desligado = agente sem produtos. */
  products?: ProductCatalog | null;
  vision_context?: {
    /** Frase de contexto do analisador de arquivos (ex: "Você analisa arquivos que leads enviam para um escritório de salário-maternidade."). */
    intro?: string;
    document_types?: string[];
    react_to_types?: string[];
  } | null;
}

export interface Agent {
  id: string;
  kit: Kit;
  provider: ProviderName;
  apiKey: string;
  model: string;
  /** Modelo por função; `transcription` vazio = TRANSCRIBE_MODEL. */
  models?: Partial<Record<ModelRole | 'transcription', string>>;
  system_prompt: string;
  /** Recepção por cenário. Ausente = derivada de greeting_example/consent_message (formato antigo). */
  reception?: Reception | null;
  /** Vínculo com o CRM: em cada marco do atendimento, mover o card no kanban e/ou mexer em etiquetas. */
  crm?: CrmConfig | null;
  /** Conduta e limites. Ausente = comportamento antigo (mídia ilegível passa para humano). */
  guardrails?: Guardrails | null;
  /** Explicação do benefício antes dos documentos. Ausente/desligado = a IA explica sozinha. */
  explanation?: ExplanationModule | null;
  greeting_example?: string | null;
  consent_message?: string | null;
  required_fields: RequiredField[];
  required_documents: RequiredDocument[];
  classification_labels: ClassificationLabel[];
  handoff_message?: string | null;
  /** Passagem para a equipe sem concluir o roteiro (pediu atendente, limite de turnos...). Vazio = handoff_message. */
  handoff_message_early?: string | null;
  disqualify_message?: string | null;
  fallback_message?: string | null;
  /** Erro da IA: 'message' (padrão) manda o fallback_message; 'handoff' passa para a equipe sem avisar a lead (marco CRM "falha_ia"). */
  fallback_action?: 'message' | 'handoff';
  handoff_keywords: string[];
  max_turns: number;
  debounce_seconds: number;
  /** Sequência padrão (etapa sem sequência própria). */
  followup_steps: FollowUpStep[];
  /** Lead de formulário que parou na confirmação inicial dos dados. Vazio = sequência padrão. */
  followup_confirmation?: FollowUpStep[] | null;
  /** Confirmação dos dados do formulário em mensagem pronta (lista), logo depois da recepção. */
  form_confirmation?: FormConfirmation | null;
  followup_final_wait_minutes?: number | null;
  /** Vazio = follow-up sai a qualquer hora. */
  followup_hours?: FollowupHours | null;
  followup_lost_reason_id?: number | null;
  log_executions: boolean;
  /** Ritmo dos balões: "digitando…" + pausa antes de cada um. Ausente = padrão (2 a 6s). */
  bubble_delay?: BubbleDelay | null;
  /** Nenhuma mensagem sai com emoji (IA e textos prontos). Templates da Meta não mudam. */
  no_emojis?: boolean;
  /** Templates da Meta cadastrados (abertura e follow-up fora da janela de 24h). */
  templates?: WhatsAppTemplate[];
  /** Template que abre a conversa (lead de formulário). null = abre com a recepção normal. */
  opening_template_id?: string | null;
}

export interface BubbleDelay {
  /** Pausa mínima antes de cada balão (s). */
  min_seconds: number;
  /** Pausa máxima (s). */
  max_seconds: number;
  /** Quantos caracteres "digitados" por segundo. */
  chars_per_second: number;
}

/** Item do roteiro que o lead não respondeu/enviou, com o motivo. */
/**
 * Por que o item do roteiro ficou sem resposta válida:
 * depois = não consegue agora; nao_sabe = não lembra/não sabe; vaga = respondeu algo que não serve
 * (vago, estranho, sem a informação); nao_tem = não tem de jeito nenhum; recusou = não quer informar.
 */
export type PendingStatus = 'depois' | 'nao_sabe' | 'vaga' | 'nao_tem' | 'recusou';

export interface PendingItem {
  status: PendingStatus;
  /** Quantas vezes o lead deu essa resposta para o item. */
  count: number;
  detail?: string | null;
}

export function modelFor(agent: Agent, role: ModelRole): string {
  const override = agent.models?.[role];
  return override && override !== '' ? override : agent.model;
}

export type MessageType =
  | 'text' | 'audio' | 'image' | 'document' | 'video' | 'sticker' | 'reaction' | 'internal_note';

export interface MediaAnalysis {
  tipo: string;
  resumo: string;
  dados: Record<string, unknown>;
  legivel: boolean;
  fonte?: string;
  modelo?: string;
}

export interface StoredMessage {
  id: string;                    // monotônico! (bigserial ou ulid)
  direction: 'inbound' | 'outbound';
  type: MessageType;
  body: string;
  mediaPath?: string | null;
  transcript?: string | null;
  aiAnalysis?: MediaAnalysis | { failed: true } | null;
  externalId?: string | null;
  /** Vídeo enviado como vídeo-recado (bolinha). */
  videoNote?: boolean;
}

export type HandoffReason =
  | 'classified' | 'disqualified' | 'media_received' | 'file_received' | 'handoff_keyword'
  | 'max_turns_exceeded' | 'turn_failed' | 'followup_exhausted';

export interface ConversationState {
  status: 'active' | 'handing_off' | 'handed_off';
  turnsCount: number;
  openingCompleted: boolean;
  classification: string | null;
  handoffReason: string | null;
  sentMediaIds: string[];
  followupStepSent: number;
  lastInboundAt: Date | null;
  isNew: boolean;
  /** Perguntas do roteiro que já vieram preenchidas do formulário (fixado no 1º turno). null = ainda não fixado. */
  formKeys: string[] | null;
  /** Perguntas vindas do formulário que o lead já confirmou (ou corrigiu) na conversa. */
  confirmedKeys: string[];
  /** Itens do roteiro (pergunta ou documento) que o lead adiou, não tem ou recusou. */
  pending: Record<string, PendingItem>;
  /** Módulo de explicação já enviado nesta conversa. */
  explanationSent?: boolean;
  /** Marcos de CRM já disparados (cada um dispara uma vez por conversa). */
  crmFired?: string[];
  /** Etapa do kanban onde o motor deixou o card por último. */
  crmStage?: string | null;
  /** Etapa em que a lead parou (ex: "confirmacao", "pergunta:data_parto") - do último follow-up enviado. */
  followupStage?: string | null;
  /** Sequência de follow-up esgotada (passos + espera final) sem resposta. */
  followupDone?: boolean;
  /** A conversa abriu com template (motor ou automação do CRM): a recepção não sai de novo. */
  openedByTemplate?: boolean;
  /** Respostas prontas de FAQ já enviadas ("<índice da pergunta>:<índice do formato>"). */
  faqSent?: string[];
  /** Formato da última resposta pronta de FAQ (para variar: texto / áudio / vídeo). */
  faqLastKind?: ReceptionKind | null;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string | ContentPart[];
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: string; data: string };

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmResult {
  text: string;
  toolCalls: { name: string; arguments: Record<string, any> }[];
  raw: any;
}

export interface LlmProvider {
  chat(args: {
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    system?: string;
    tools?: ToolDef[];
    temperature?: number;
    /** Padrão do provider (20s). Visão/PDF precisa de mais. */
    timeoutMs?: number;
  }): Promise<LlmResult>;
}

export interface CallLog {
  step: 'extractor' | 'qualifier' | 'responder' | 'vision';
  systemPrompt: string;
  model: string;
  raw: any;
}

// ---------- PORTS ----------

export interface ConversationStore {
  loadState(): Promise<ConversationState>;
  saveState(patch: Partial<ConversationState>): Promise<void>;
  getKnownFields(): Promise<Record<string, unknown>>;
  saveKnownFields(fields: Record<string, unknown>): Promise<void>;
  /** Últimas `limit` mensagens, em ordem crescente de id. */
  recentMessages(limit: number): Promise<StoredMessage[]>;
  updateMessage(id: string, patch: Partial<StoredMessage>): Promise<void>;
  /** Última inbound que gera turno (text/audio/image/document/video). */
  lastInboundId(): Promise<string | null>;
  contact(): Promise<{ phone: string; name?: string; assignedToName?: string | null }>;
}

export interface ChannelPort {
  sendText(text: string): Promise<void>;
  sendMedia(item: MediaItem): Promise<void>;
  sendReaction(toMessage: StoredMessage, emoji: string): Promise<void>;
  postInternalNote(text: string): Promise<void>;
  /** Presença "digitando…" / "gravando áudio…" (WhatsApp: composing/recording). Opcional. */
  setTyping?(on: boolean, mode?: 'typing' | 'recording'): Promise<void>;
  /** Envia template da Meta. `known` preenche as variáveis. Opcional (canais sem template). */
  sendTemplate?(tpl: WhatsAppTemplate, known: Record<string, unknown>): Promise<void>;
  /** false = janela de 24h fechada (só template). Ausente = sempre pode texto livre. */
  canSendFreeText?(): Promise<boolean>;
}

export type EngineEvent =
  | { kind: 'handoff'; reason: HandoffReason; classification?: string | null; summary?: string | null; confidence?: string | null }
  | { kind: 'disqualify'; classification: string; summary?: string | null; confidence?: string | null }
  | { kind: 'info'; message: string };

export interface PipelinePort {
  /** Produção: contato na etapa Onboarding e não pausado. Simulador: sempre true. */
  isInOnboarding(): Promise<boolean>;
  moveToHandoff(note: string): Promise<void>;
  moveToLost(note: string, lostReasonId?: number | null): Promise<void>;
  attachLabel(chatLabelId: number): Promise<void>;
  emitEvent(event: EngineEvent): Promise<void>;
  /** CRM genérico (kanban). Opcionais: o adapter do CRM implementa. */
  moveToStage?(stageId: string, note: string): Promise<void>;
  addLabels?(labelIds: string[]): Promise<void>;
  removeLabels?(labelIds: string[]): Promise<void>;
}

export interface MediaAnalyzerPort {
  supports(message: StoredMessage): boolean;
  /** `log` (opcional) = chamada de visão, para registrar uso/custo. */
  analyze(agent: Agent, message: StoredMessage): Promise<(MediaAnalysis & { log?: CallLog }) | null>;
}

export interface UsageRecorder {
  record(log: CallLog, userMessage: string | null): Promise<void>;
}

export interface TurnContext {
  agent: Agent;
  store: ConversationStore;
  channel: ChannelPort;
  pipeline: PipelinePort;
  llm: LlmProvider;
  media: MediaAnalyzerPort;
  usage: UsageRecorder;
  now?: Date;
  /** Relógio para o ritmo dos balões. Ausente = envia sem pausa (testes). */
  pacing?: { sleep(ms: number): Promise<void> };
  /**
   * Conversa real: a IA falhou (erro na API do modelo). true = a integração já tratou (passou o lead para a
   * equipe e avisou); o turno só para. false/ausente = segue o fallback do agente (handoff ou mensagem).
   */
  onFailure?(why: string): Promise<boolean>;
}
