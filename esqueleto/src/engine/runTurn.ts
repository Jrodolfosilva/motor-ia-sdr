// Orquestrador único. Mesmo código para simulador (Fase 1) e WhatsApp (Fase 2):
// só mudam os adapters em TurnContext. Ver docs/02-fluxo-do-turno.md.
import { outgoingText } from './emojis';
import type {
  Agent, ChatMessage, ClassificationLabel, HandoffReason, MediaAnalysis, ReceptionMessage, StoredMessage, TurnContext,
} from './types';
import { filled, PENDING_LABEL, RequiredFieldsStatus } from './rules/requiredFields';
import { rulesMatch } from './rules/classificationRules';
import { normalizeDuration } from './rules/duration';
import { DEFAULT_BUBBLE_DELAY, inState, splitIntoBubbles, stateFor, typingDelaySeconds } from './rules/misc';
import { extract } from './agents/extractor';
import { decide } from './agents/qualifier';
import { reply } from './agents/responder';
import { productMediaFor } from './products';
import { nextFaqReplies, sendFaqReply, type FaqPick } from './faq';
import { buildFormConfirmation } from './formConfirmation';
import { fixExtractedFutureDates, normalizeKnownDates } from './rules/dates';
import { acceptsEveryFile, filesGoToTeam, mediaNotices, newInbound, repliesToUnreadable } from './guardrails';
import { classificationEvent, fireCrm } from './crm';
import {
  explanationMessages, explanationReady, fillQuestions, QUESTIONS_MARK, receptionFor, sendReception, splitAroundExplanation, type ExplanationState,
} from './reception';

const HISTORY_LIMIT = 40;
// Tipos de documento que ganham reação ❤️ vêm do kit (vision_context.react_to_types); padrão: nenhum.
const DEFAULT_REACT_TYPES: string[] = [];

export const VIDEO_HISTORY_LINE = '[Vídeo enviado pela lead - você não assiste vídeos]';
export const AUDIO_FAIL_LINE = '[Áudio enviado pela lead que não deu para entender]';
export const FILE_FAIL_LINE = '[Arquivo enviado pela lead que não deu para abrir/ler]';
export const PROACTIVE_OPENING_LINE =
  '[A lead preencheu o formulário e ainda não mandou mensagem. Você inicia o atendimento: continue a partir das mensagens acima, confirmando os dados do formulário.]';

// ---------------------------------------------------------------------------
// ETAPA A: intake (chamado quando a mensagem chega, antes do debounce)
// ---------------------------------------------------------------------------

export type IntakeResult = 'schedule' | 'ignore' | 'handed_off';

/**
 * `transcribe` já deve ter sido tentado para áudio (grave `transcript` na mensagem antes).
 * Retorna 'schedule' quando o chamador deve agendar o turno (debounce).
 */
export async function intake(ctx: TurnContext, msg: StoredMessage, hasVision: boolean): Promise<IntakeResult> {
  if (!(await ctx.pipeline.isInOnboarding())) return 'ignore';

  const type = msg.type === 'audio' && msg.transcript ? 'text' : msg.type;

  if ((type === 'image' || type === 'document') && hasVision && ctx.media.supports(msg)) return 'schedule';
  // arquivo já lido (ex: documento simulado no simulador) → segue o turno normal
  if ((type === 'image' || type === 'document') && msg.aiAnalysis && !('failed' in msg.aiAnalysis)) return 'schedule';
  if (type === 'sticker' || type === 'reaction') return 'ignore';
  if (type === 'video') return 'schedule';
  // áudio que não deu pra transcrever / arquivo que não dá pra ler: aviso fixo e segue o fluxo (se configurado)
  if (type === 'audio' && repliesToUnreadable(ctx.agent, 'audio')) return 'schedule';
  if ((type === 'image' || type === 'document') && acceptsEveryFile(ctx.agent)) return 'schedule';
  if ((type === 'image' || type === 'document') && repliesToUnreadable(ctx.agent, 'file')) return 'schedule';
  if (type !== 'text') {
    await handOff(ctx, 'media_received');
    return 'handed_off';
  }

  const text = (msg.transcript ?? msg.body).trim();
  if (!text) return 'ignore';

  const lower = text.toLocaleLowerCase('pt-BR');
  if (ctx.agent.handoff_keywords.some((k) => k.trim() && lower.includes(k.trim().toLocaleLowerCase('pt-BR')))) {
    await handOff(ctx, 'handoff_keyword');
    return 'handed_off';
  }

  return 'schedule';
}

// ---------------------------------------------------------------------------
// ETAPA C: turno
// ---------------------------------------------------------------------------

export async function runTurn(ctx: TurnContext): Promise<void> {
  const { agent, store, channel, pipeline, llm } = ctx;

  if (!(await pipeline.isInOnboarding())) return;

  // 1b. nada novo para responder: a lead escreveu durante o turno anterior e aquele turno já leu a
  //     mensagem dela (respondeu tudo junto). Sem isso o turno extra apagava a última fala da IA do
  //     histórico e respondia de novo ("Oi! Tudo bem?… você está desempregada hoje?" duas vezes).
  //     Abertura ativa (lead ainda não escreveu nada) segue normal.
  if ((await store.lastInboundId()) && !newInbound(await store.recentMessages(HISTORY_LIMIT)).length) return;

  // 2. estado da conversa
  let state = await store.loadState();
  if (!state.isNew && state.status !== 'active') {
    // humano devolveu o card para Onboarding → nova rodada
    await store.saveState({
      status: 'active', turnsCount: 0, openingCompleted: false,
      classification: null, sentMediaIds: [], handoffReason: null,
    });
    state = await store.loadState();
  }
  const turnsCount = state.turnsCount + 1;
  await store.saveState({ status: 'active', turnsCount, lastInboundAt: ctx.now ?? new Date(), followupStepSent: 0, followupDone: false });

  // 3. limite de turnos
  if (turnsCount > agent.max_turns) return handOff(ctx, 'max_turns_exceeded');

  const contact = await store.contact();
  let known = await store.getKnownFields();
  {
    // data sem ano ("21 de janeiro") ganha o ano inferido antes de confirmar/calcular prazo
    const dated = normalizeKnownDates(agent, known, ctx.now);
    if (dated !== known) { known = dated; await store.saveKnownFields(known); }
  }

  // 3b. fixa o que veio do formulário (Meta/LP): essas perguntas precisam ser confirmadas pelo lead
  let formKeys = state.formKeys ?? new RequiredFieldsStatus(agent.required_fields, known).filledQuestionKeys();
  let confirmedKeys = state.confirmedKeys ?? [];
  let pending = state.pending ?? {};
  if (state.formKeys == null) await store.saveState({ formKeys, confirmedKeys, pending });
  const progress = () => ({ formKeys, confirmedKeys, pending });

  /** Roda o extrator no histórico e grava o que ele achou (dados, origem/confirmação, pendências). */
  const runExtraction = async (history: ChatMessage[], userMessage: string | undefined) => {
    const ex = await extract(llm, agent, history, known, progress(), ctx.now);
    if (ex.log) await ctx.usage.record(ex.log, userMessage ?? null);

    if (Object.keys(ex.collected).length) {
      const normalized = Object.fromEntries(
        Object.entries(ex.collected).map(([k, v]) => [k, typeof v === 'string' ? normalizeDuration(v) : v]),
      );
      // previsão do parto que o extrator completou com ano passado ("20 julho" → 20/07/2026)
      const leadText = history.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
      const fixed = fixExtractedFutureDates(agent, normalized, leadText, ctx.now);
      known = normalizeKnownDates(agent, { ...known, ...fixed }, ctx.now);
      await store.saveKnownFields(known);
    }

    // origem dos dados: formulário → precisa confirmar; dito na conversa ou lido em documento → confirmado
    const questionKeys = new Set(agent.required_fields.map((f) => f.key));
    const nextForm = new Set(formKeys);
    const nextConfirmed = new Set([...confirmedKeys, ...ex.confirmed.filter((k) => nextForm.has(k))]);
    for (const [k, src] of Object.entries(ex.sources)) {
      if (!questionKeys.has(k)) continue;
      if (src === 'formulario') nextForm.add(k);
      else if (nextForm.has(k)) nextConfirmed.add(k);
    }
    if (nextForm.size !== formKeys.length || nextConfirmed.size !== confirmedKeys.length) {
      formKeys = [...nextForm];
      confirmedKeys = [...nextConfirmed];
      await store.saveState({ formKeys, confirmedKeys });
    }

    // pendências: "depois" / "não tem" / "recusou" (mesma resposta de novo soma +1)
    // a lista de abertura ainda não saiu: ninguém perguntou nada, então não há resposta vaga nem recusa
    if (agent.explanation?.enabled && agent.explanation.at_start && !(await store.loadState()).explanationSent) ex.pending = {};
    const nextPending = { ...pending };
    for (const k of Object.keys(ex.collected)) delete nextPending[k];
    for (const [k, p] of Object.entries(ex.pending)) {
      const prev = nextPending[k];
      nextPending[k] = { status: p.status, detail: p.detail ?? prev?.detail ?? null, count: (prev?.count ?? 0) + 1 };
    }
    if (JSON.stringify(nextPending) !== JSON.stringify(pending)) {
      pending = nextPending;
      await store.saveState({ pending });
    }
    return ex;
  };

  // 4. ler imagens/PDF pendentes ANTES da recepção: se o lead abriu a conversa mandando um
  //    arquivo e a recepção "espera o lead", o arquivo já fica lido para o próximo turno
  const toTeam = filesGoToTeam(agent);
  const mediaOk = toTeam || (await analyzePendingMedia(ctx));
  // avisos fixos (vídeo, áudio/arquivo que não deu pra usar) para as mensagens novas - calculado
  // antes da recepção, porque depois dela a "última fala do atendimento" muda
  const fresh = newInbound(await store.recentMessages(HISTORY_LIMIT));
  // kit que aceita toda foto/PDF: cada arquivo conta como o próximo documento do roteiro (sem pedir
  // reenvio); com todos os documentos recebidos, a conversa vai para a equipe
  const acceptFiles = acceptsEveryFile(agent);
  const files = fresh.filter((m) => m.type === 'image' || m.type === 'document');
  if (files.length && acceptFiles) {
    known = await acceptAsDocuments(ctx, files, known);
    const allDocs = agent.required_documents.length > 0 && agent.required_documents.every((d) => filled(known[d.key]));
    // arquivo que a IA não abriu/leu: sem avisar a lead, a equipe confere direto
    const unread = toTeam || files.some((m) => !m.aiAnalysis || 'failed' in m.aiAnalysis);
    if (allDocs) await fireCrm(ctx, 'documentos_completos');
    if (allDocs || unread) {
      // classifica antes de passar (Elegível, Urgente, Mãe de guia…): o card ganha a classificação e as
      // etiquetas dela. Sem classificação que qualifique, passa como "documento recebido".
      const cls = await classifyOnFiles(ctx, known, progress());
      const summary = [cls?.summary, filesSummary(files, toTeam)].filter(Boolean).join('\n\n');
      return handOff(ctx, 'file_received', cls?.key ?? null, summary, cls?.confidence ?? null);
    }
  }
  const notices = mediaNotices(agent, fresh);
  // a lead só mandou mídia que não dá pra usar (nada de texto/áudio/arquivo legível junto)?
  const onlyUnusable = notices.length > 0 && fresh.every((m) =>
    m.type === 'video' || (m.type === 'audio' && !m.transcript)
    || ((m.type === 'image' || m.type === 'document') && (!m.aiAnalysis || 'failed' in m.aiAnalysis)));

  // lead respondeu depois que o atendimento já falou (recepção/template ou 1ª pergunta)
  if ((turnsCount > 1 || state.openedByTemplate) && fresh.length) await fireCrm(ctx, 'lead_respondeu');

  // 5. recepção por cenário (texto/áudio/vídeo fixos; sempre sai inteira, sem abortar)
  const isCold = !new RequiredFieldsStatus(agent.required_fields, known, agent.required_documents).hasAnyKnownData();
  // abertura ativa: lead de formulário que ainda não escreveu nada → a IA puxa a conversa
  const proactive = turnsCount === 1 && !isCold && !(await store.lastInboundId());
  if (turnsCount === 1) {
    await fireCrm(ctx, 'atendimento_iniciado');
    // abriu com template (motor ou automação do CRM): o template foi a recepção
    const scenario = state.openedByTemplate ? { messages: [], after: 'continue' as const } : receptionFor(agent, isCold ? 'volume' : 'form');
    if (scenario.messages.length) {
      await sendReception(ctx, scenario, contact.phone);
      if (scenario.after === 'wait' && mediaOk) return; // IA só fala quando o lead responder
    }
    // lead de formulário: confirmação dos dados em mensagem pronta (lista) e espera a resposta dela.
    // Se ela já escreveu algo (ex: corrigiu a data "12/04/2027"), o extrator lê antes: a lista sai com o valor novo.
    const willConfirm = !isCold && formKeys.length > 0 && mediaOk && !notices.length && !!agent.form_confirmation?.enabled;
    if (willConfirm && fresh.some((m) => m.type === 'text' || !!m.transcript)) {
      const h = buildHistory(await store.recentMessages(HISTORY_LIMIT), acceptFiles);
      const last = [...h].reverse().find((m) => m.role === 'user')?.content;
      try {
        await runExtraction(h, typeof last === 'string' ? last : undefined);
      } catch (e) {
        await pipeline.emitEvent({ kind: 'info', message: `Extrator antes da confirmação falhou: ${(e as Error).message.slice(0, 160)}` });
      }
    }
    const confirmation = willConfirm ? buildFormConfirmation(agent, known, ctx.now) : null;
    if (confirmation) {
      await sendBubbles(ctx, [confirmation], null);
      await store.saveState({ openingCompleted: true });
      return;
    }
  }

  if (!mediaOk && !repliesToUnreadable(agent, 'file') && !acceptFiles) return handOff(ctx, 'media_received');
  if (notices.length) await sendBubbles(ctx, notices, null);

  // 6. histórico
  const messages = await store.recentMessages(HISTORY_LIMIT);
  const history = buildHistory(messages, acceptFiles);
  if (proactive && !history.some((m) => m.role === 'user')) history.push({ role: 'user', content: PROACTIVE_OPENING_LINE });
  while (history.length && history[history.length - 1].role === 'assistant') history.pop();
  if (history.length === 0) return;

  const lastSeenInboundId = await store.lastInboundId();
  const userMessage = [...history].reverse().find((m) => m.role === 'user')?.content as string | undefined;

  // 7.
  // "digitando…" enquanto a IA pensa (desliga ao fim dos balões ou se o turno sair antes)
  if (ctx.pacing) await channel.setTyping?.(true);

  const isFirstResponderTurn = !state.openingCompleted;
  await store.saveState({ openingCompleted: true });

  // 8. extractor → qualifier → responder
  let text: string;
  let requestedMedia: string[];
  let faqToSend: { index: number; pick: FaqPick } | null = null;
  let inlineExplanation: ReceptionMessage[] | null = null;
  let inlineQuestions: { question: string }[] = [];
  try {
    const ex = await runExtraction(history, userMessage);

    // a lista {perguntas} vai sair agora e a resposta da lead abriu perguntas condicionais que o extrator
    // ainda não conhecia ("piso modular pra minha quadra"): lê de novo para não perguntar o que ela já disse
    let listNow = false;
    if (!(await store.loadState()).explanationSent && explanationMessages(agent, known, ctx.now).some((m) => m.text?.includes(QUESTIONS_MARK))) {
      const st = new RequiredFieldsStatus(agent.required_fields, known, agent.required_documents, progress());
      listNow = explanationReady(agent, st);
      if (listNow && st.missingQuestions().some((f) => f.ask_if?.length)) await runExtraction(history, userMessage);
    }

    // marcos do roteiro → CRM (cada um uma vez por conversa)
    const done = new RequiredFieldsStatus(agent.required_fields, known, agent.required_documents, progress());
    const answered = agent.explanation?.at_start ? !done.missingQuestions().length : explanationReady(agent, done);
    if (agent.required_fields.length && answered) await fireCrm(ctx, 'perguntas_completas');
    for (const d of agent.required_documents) if (filled(known[d.key])) await fireCrm(ctx, `documento_recebido:${d.key}`, d.label);
    if (agent.required_documents.length && agent.required_documents.every((d) => filled(known[d.key]))) await fireCrm(ctx, 'documentos_completos');
    for (const k of Object.keys(ex.pending)) await fireCrm(ctx, `pendencia_registrada:${k}`);

    // abertura ativa: a lead ainda não disse nada → não há o que classificar
    const q = proactive ? null : await decide(llm, agent, history, known, ctx.now, progress());
    if (q?.log) await ctx.usage.record(q.log, userMessage ?? null);

    if (q?.decision.classification) {
      const label = agent.classification_labels.find((l) => l.key === q.decision.classification);
      const isDisqualify = label?.outcome === 'disqualify';
      const rejectedByRule = isDisqualify && !!label?.rules?.length && !rulesMatch(label.rules, known, ctx.now);

      if (rejectedByRule) {
        await pipeline.emitEvent({ kind: 'info', message: `Desqualificação "${label!.key}" rejeitada: perfil não satisfaz as regras da label.` });
      } else {
        await store.saveState({ classification: q.decision.classification });
        if (isDisqualify && label) return disqualify(ctx, label, q.decision.summary, q.decision.confidence);
        return handOff(ctx, 'classified', q.decision.classification, q.decision.summary, q.decision.confidence);
      }
    }

    // 8a. lead sem dados, logo após a recepção: a 1ª pergunta do roteiro sai pronta (texto do kit),
    //     sem a IA reescrever ("Claro! Pra eu ver se…"). Só se a lead não fez uma pergunta própria.
    //     Se a lista {perguntas} já vai sair, ela faz esse papel.
    const firstQuestion = listNow ? null : coldOpeningQuestion(agent, known, progress(), fresh, isCold && turnsCount === 1 && isFirstResponderTurn && !notices.length);
    if (firstQuestion) {
      await sendBubbles(ctx, [firstQuestion], lastSeenInboundId);
      return;
    }

    // 8b. módulo de EXPLICAÇÃO (fixo, uma vez): quando as perguntas-gatilho fecham, explica o
    //     benefício antes de pedir documentos. Depois: IA pede o 1º documento ou espera o lead.
    //     A explicação sai NO MEIO da resposta da IA: [reação ao que ela disse] → explicação → [pedido do documento].
    //     Uma chamada só: o responder escreve as duas partes separadas por EXPLANATION_MARK.
    let explanation: ExplanationState = 'off';
    const exMsgs = explanationMessages(agent, known, ctx.now);
    if (exMsgs.length) {
      const now = await store.loadState();
      if (now.explanationSent) explanation = 'sent';
      else if (explanationReady(agent, new RequiredFieldsStatus(agent.required_fields, known, agent.required_documents, progress()))) {
        explanation = agent.explanation!.after === 'wait' ? 'inline_wait' : 'inline';
      } else explanation = 'pending';
    }
    inlineExplanation = explanation === 'inline' || explanation === 'inline_wait' ? exMsgs : null;
    if (inlineExplanation) inlineQuestions = new RequiredFieldsStatus(agent.required_fields, known, agent.required_documents, progress()).missingQuestions();

    const st = await store.loadState();
    const faqNext = nextFaqReplies(agent.kit.faq, st);
    const r = await reply(llm, agent, history, known, isFirstResponderTurn, contact.phone, st.sentMediaIds, ctx.now, progress(), explanation, notices, onlyUnusable, faqNext);
    await ctx.usage.record(r.log, userMessage ?? null);
    text = r.text;
    requestedMedia = r.requestedMedia;
    if (r.requestedFaq != null) faqToSend = { index: r.requestedFaq, pick: faqNext[r.requestedFaq] };

    if (text === '' && requestedMedia.length === 0 && !inlineExplanation && !faqToSend) throw new Error('Responder returned an empty reply');
  } catch (err) {
    const why = (err as Error).message.slice(0, 300);
    await pipeline.emitEvent({ kind: 'info', message: `Falha ao chamar o provedor de IA: ${why}` });
    if (ctx.onFailure && (await ctx.onFailure(`Falha ao chamar o provedor de IA: ${why}`).catch(() => false))) return;
    if (agent.fallback_action === 'handoff') return handOff(ctx, 'turn_failed', null, `Falha da IA (erro na API): ${why}`, null, { silent: true });
    if (agent.fallback_message) await sendBubbles(ctx, [agent.fallback_message], null);
    else if (ctx.pacing) await channel.setTyping?.(false);
    return;
  }

  // 9. balões com "digitando…" e pausa; se o lead escrever no meio, o resto é descartado
  //    (a próxima resposta é gerada de novo já com a mensagem nova)
  if (inlineExplanation) {
    const { before, after } = splitAroundExplanation(text);
    if (!(await sendBubbles(ctx, splitIntoBubbles(before), lastSeenInboundId))) return; // explicação fica para o próximo turno
    await sendReception(ctx, { messages: fillQuestions(inlineExplanation, inlineQuestions), after: agent.explanation!.after }, null);
    await store.saveState({ explanationSent: true });
    await fireCrm(ctx, 'explicacao_enviada');
    if (agent.explanation!.after === 'wait') return;
    if (!(await sendBubbles(ctx, splitIntoBubbles(after), lastSeenInboundId))) return;
  } else if (!(await sendBubbles(ctx, splitIntoBubbles(text), lastSeenInboundId))) return;

  // 10. resposta pronta do FAQ (texto/áudio/vídeo da equipe) e mídia da biblioteca
  if (faqToSend) await sendFaqReply(ctx, faqToSend.index, faqToSend.pick);
  await sendLibraryMedia(ctx, requestedMedia);
}

/**
 * 1ª pergunta do roteiro para o lead sem dados, logo depois da recepção (cenário "volume" com after
 * "continue"). null = deixa a IA responder: a lead perguntou algo, mandou mídia, ou já respondeu tudo.
 */
export function coldOpeningQuestion(
  agent: Agent, known: Record<string, unknown>, progress: ConstructorParameters<typeof RequiredFieldsStatus>[3],
  fresh: StoredMessage[], eligible: boolean,
): string | null {
  if (!eligible) return null;
  const scenario = receptionFor(agent, 'volume');
  if (!scenario.messages.length || scenario.after !== 'continue') return null;
  if (fresh.some((m) => m.type !== 'text' || m.body.includes('?'))) return null;
  const q = new RequiredFieldsStatus(agent.required_fields, known, agent.required_documents, progress).missingQuestions()[0];
  return q?.question?.trim() || null;
}

/**
 * Envia balões um a um, com "digitando…" e pausa proporcional ao texto (agent.bubble_delay).
 * Com `abortIfInboundChangedFrom`, para assim que chegar mensagem nova do lead: o que ainda
 * não saiu provavelmente não faz mais sentido. Retorna false se interrompeu.
 */
export async function sendBubbles(ctx: TurnContext, bubbles: string[], abortIfInboundChangedFrom: string | null): Promise<boolean> {
  const { channel, store, pipeline, agent } = ctx;
  bubbles = bubbles.map((b) => outgoingText(agent, b)).filter((b) => b.trim());
  const cfg = agent.bubble_delay ?? DEFAULT_BUBBLE_DELAY;
  const interrupted = async () =>
    abortIfInboundChangedFrom !== null && (await store.lastInboundId()) !== abortIfInboundChangedFrom;
  try {
    for (let i = 0; i < bubbles.length; i++) {
      // checa antes de "digitar" (resposta já velha) e depois da pausa (lead escreveu durante)
      if (ctx.pacing && !(await interrupted())) {
        await channel.setTyping?.(true);
        await ctx.pacing.sleep(typingDelaySeconds(bubbles[i], cfg) * 1000);
      }
      if (await interrupted()) {
        const dropped = bubbles.length - i;
        await pipeline.emitEvent({
          kind: 'info',
          message: `Lead escreveu enquanto a IA respondia: ${dropped} ${dropped === 1 ? 'balão descartado' : 'balões descartados'}. Nova resposta vai considerar a mensagem nova.`,
        });
        return false;
      }
      await channel.sendText(bubbles[i]);
    }
    return true;
  } finally {
    if (ctx.pacing) await channel.setTyping?.(false);
  }
}

// ---------------------------------------------------------------------------
// Histórico e mídia
// ---------------------------------------------------------------------------

export const FILE_ACCEPTED_LINE = (kind: string) =>
  `[${kind} enviado pela lead - recebido como documento; a equipe confere o arquivo. Não peça para reenviar.]`;

export function historyLine(msg: StoredMessage, a: MediaAnalysis, accepted = false): string {
  const kind = msg.type === 'image' ? 'Imagem' : 'PDF';
  let line = `[${kind} enviado pela lead - ${a.tipo ?? 'outro'}: ${String(a.resumo ?? '').trim()}.`;
  const fields = Object.entries(a.dados ?? {})
    .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v) && String(v) !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'boolean' ? (v ? 'sim' : 'não') : v}`);
  if (fields.length) line += ` Dados lidos: ${fields.join('; ')}.`;
  if (a.legivel === false && !accepted) line += ' Arquivo pouco legível - peça para reenviar com mais nitidez.';
  const caption = msg.body.trim();
  if (caption && !/^\[[A-Za-z ]+\]$/.test(caption)) line += ` Legenda: "${caption}".`;
  return line + ']';
}

/** `acceptFiles`: foto/PDF da lead sempre conta como recebido (kit com file_fail_action "accept"). */
export function buildHistory(messages: StoredMessage[], acceptFiles = false): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    let content: string | null = null;
    // áudio/vídeo que a atendente (recepção/biblioteca) enviou: a IA só conhece pela transcrição cadastrada
    if (m.direction === 'outbound' && (m.type === 'audio' || m.type === 'video')) {
      content = m.transcript ? `[${m.type === 'audio' ? 'Áudio' : 'Vídeo'} enviado pela atendente: "${m.transcript}"]` : null;
    } else if (m.transcript) content = m.transcript;
    else if (m.aiAnalysis && !('failed' in m.aiAnalysis)) content = historyLine(m, m.aiAnalysis, acceptFiles && m.direction === 'inbound');
    else if (m.type === 'text') content = m.body;
    else if (m.type === 'video' && m.direction === 'inbound') content = VIDEO_HISTORY_LINE;
    else if (m.type === 'audio' && m.direction === 'inbound') content = AUDIO_FAIL_LINE;
    else if ((m.type === 'image' || m.type === 'document') && m.direction === 'inbound') content = acceptFiles ? FILE_ACCEPTED_LINE(m.type === 'image' ? 'Imagem' : 'Arquivo') : FILE_FAIL_LINE;
    if (content !== null) out.push({ role: m.direction === 'outbound' ? 'assistant' : 'user', content });
  }
  return out;
}

/** Resumo dos arquivos para a equipe (o que a IA leu em cada um, quando conseguiu). */
/**
 * Classificação na hora de passar pela chegada dos documentos. Só vale rótulo que qualifica:
 * desqualificar depois de a lead mandar documento fica com a equipe. Falha da IA → sem classificação.
 */
async function classifyOnFiles(
  ctx: TurnContext, known: Record<string, unknown>, progress: Parameters<typeof decide>[5],
): Promise<{ key: string; summary: string | null; confidence: string | null } | null> {
  const { agent, store, llm } = ctx;
  if (!agent.classification_labels.length) return null;
  try {
    const history = buildHistory(await store.recentMessages(HISTORY_LIMIT), true);
    if (!history.some((m) => m.role === 'user')) return null;
    const q = await decide(llm, agent, history, known, ctx.now, progress);
    const last = [...history].reverse().find((m) => m.role === 'user')?.content;
    if (q.log) await ctx.usage.record(q.log, typeof last === 'string' ? last : null);
    const label = agent.classification_labels.find((l) => l.key === q.decision.classification);
    if (!label || label.outcome === 'disqualify') return null;
    return { key: label.key, summary: q.decision.summary ?? null, confidence: q.decision.confidence ?? null };
  } catch (e) {
    await ctx.pipeline.emitEvent({ kind: 'info', message: `Classificação ao receber documento falhou: ${(e as Error).message.slice(0, 160)}` });
    return null;
  }
}

export function filesSummary(files: StoredMessage[], notRead = false): string {
  const lines = files.map((m) => {
    const kind = m.type === 'image' ? 'Foto' : 'Arquivo';
    const a = m.aiAnalysis && !('failed' in m.aiAnalysis) ? m.aiAnalysis : null;
    return a ? `- ${kind} (${a.tipo ?? 'outro'}): ${String(a.resumo ?? '').trim()}` : `- ${kind}: ${notRead ? '' : 'a IA não conseguiu abrir, '}conferir no chat.`;
  });
  return `Lead mandou ${files.length === 1 ? 'arquivo' : `${files.length} arquivos`} no WhatsApp:\n${lines.join('\n')}`;
}

const norm = (t: string) => t.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[_-]+/g, ' ').trim();

/**
 * Cada foto/PDF novo preenche um documento pendente do roteiro: o que a IA reconheceu no arquivo
 * (tipo = key do documento ou algo da lista "serve") ou, sem reconhecer/sem abrir, o próximo da fila.
 */
async function acceptAsDocuments(ctx: TurnContext, files: StoredMessage[], known: Record<string, unknown>): Promise<Record<string, unknown>> {
  const next = { ...known };
  const received: string[] = [];
  for (const m of files) {
    const pending = ctx.agent.required_documents.filter((d) => !filled(next[d.key]));
    if (!pending.length) break;
    const a = m.aiAnalysis && !('failed' in m.aiAnalysis) ? m.aiAnalysis : null;
    const tipo = a?.tipo ? norm(a.tipo) : '';
    const doc = (tipo && pending.find((d) => norm(d.key) === tipo || d.accepted.some((x) => norm(x).includes(tipo)))) || pending[0];
    const kind = m.type === 'image' ? 'Foto' : 'Arquivo';
    next[doc.key] = a ? `${kind} recebida - ${String(a.resumo ?? '').trim()}`.slice(0, 300) : `${kind} recebida (conferir no chat)`;
    received.push(doc.key);
  }
  if (!received.length) return known;
  await ctx.store.saveKnownFields(next);
  for (const k of received) {
    const d = ctx.agent.required_documents.find((x) => x.key === k)!;
    await fireCrm(ctx, `documento_recebido:${k}`, d.label);
  }
  return next;
}

async function analyzePendingMedia(ctx: TurnContext): Promise<boolean> {
  const reactTypes = ctx.agent.kit.vision_context?.react_to_types ?? DEFAULT_REACT_TYPES;
  const pending = (await ctx.store.recentMessages(HISTORY_LIMIT)).filter(
    (m) => m.direction === 'inbound' && (m.type === 'image' || m.type === 'document') && !m.aiAnalysis && m.mediaPath && ctx.media.supports(m),
  );

  let allRead = true;
  for (const m of pending) {
    const result = await ctx.media.analyze(ctx.agent, m);
    const { log, ...analysis } = result ?? ({} as NonNullable<typeof result>);
    if (log) await ctx.usage.record(log, null); // custo da visão entra junto com os demais
    await ctx.store.updateMessage(m.id, { aiAnalysis: result ? analysis : { failed: true } }); // nunca cobrar 2x
    allRead &&= result !== null;
    if (result && reactTypes.includes(result.tipo)) {
      try { await ctx.channel.sendReaction(m, '❤️'); } catch { /* best-effort */ }
    }
  }
  return allRead;
}

async function sendLibraryMedia(ctx: TurnContext, ids: string[]): Promise<void> {
  const state = await ctx.store.loadState();
  const sent = new Set(state.sentMediaIds);
  for (const item of [...ctx.agent.kit.media_library, ...productMediaFor(ctx.agent, ids)]) {
    if (!ids.includes(item.id) || sent.has(item.id)) continue;
    try {
      await ctx.channel.sendMedia(item.caption ? { ...item, caption: outgoingText(ctx.agent, item.caption) } : item);
      sent.add(item.id);
    } catch { /* pula item com erro */ }
  }
  await ctx.store.saveState({ sentMediaIds: [...sent] });
}

// ---------------------------------------------------------------------------
// Saídas (docs/07)
// ---------------------------------------------------------------------------

/** Anotação do card quando a conversa vai para a equipe sem classificação. */
const HANDOFF_NOTE: Partial<Record<HandoffReason, string>> = {
  handoff_keyword: 'Lead pediu atendimento humano.',
  max_turns_exceeded: 'Conversa passou do limite de mensagens da IA.',
  media_received: 'Lead mandou arquivo que a IA não conseguiu ler.',
  file_received: 'Lead mandou foto/PDF: equipe confere o documento.',
  turn_failed: 'Falha da IA no atendimento.',
  followup_exhausted: 'Lead parou de responder.',
};

/**
 * `{atendente}` = primeiro nome do SDR atribuído. Sem nome: "nossa equipe", e o "da nossa equipe" que
 * vem logo depois no texto sai ("Agora {atendente} da nossa equipe segue" → "Agora nossa equipe segue").
 */
export function fillAttendant(text: string, first?: string | null): string {
  if (first) return text.replaceAll('{atendente}', first);
  return text
    .replace(/\{atendente\}\s+(?:da|do|de)\s+(?:nossa|nosso)\s+(?:equipe|time)/gi, 'nossa equipe')
    .replaceAll('{atendente}', 'nossa equipe');
}

/** Título do marco "passou para a equipe" no histórico, por motivo (padrão: o nome do marco). */
const HANDOFF_TITLE: Partial<Record<HandoffReason, string>> = {
  file_received: 'Documento recebido: passou para a equipe',
  handoff_keyword: 'Lead pediu atendimento humano',
  max_turns_exceeded: 'Limite de mensagens da IA',
  media_received: 'Arquivo que a IA não leu',
  followup_exhausted: 'Lead parou de responder',
};

const withConfidence = (note: string, c?: string | null) => (c ? `${note} (certeza da IA: ${c})` : note);

export async function handOff(
  ctx: TurnContext, reason: HandoffReason,
  classification: string | null = null, summary: string | null = null, confidence: string | null = null,
  opts: { silent?: boolean } = {},
): Promise<void> {
  const { agent, store, channel, pipeline } = ctx;
  const state = await store.loadState();
  await store.saveState({ status: 'handed_off', classification: classification ?? state.classification, handoffReason: reason });

  await pipeline.moveToHandoff(withConfidence(summary || `Onboarding IA encerrado (${reason}).`, confidence));
  const cls = classification ?? state.classification;
  if ((reason === 'classified' || reason === 'file_received') && cls) await fireCrm(ctx, classificationEvent(cls), summary ?? '');
  else if (reason === 'turn_failed' && opts.silent) await fireCrm(ctx, 'falha_ia', HANDOFF_NOTE[reason] ?? reason);
  else await fireCrm(ctx, 'passou_para_equipe', HANDOFF_NOTE[reason] ?? reason, HANDOFF_TITLE[reason]);

  const label = classification ? agent.classification_labels.find((l) => l.key === classification) : undefined;
  if (label?.chat_label_id) await pipeline.attachLabel(label.chat_label_id);

  const goodbye = (reason === 'classified' ? null : agent.handoff_message_early) || agent.handoff_message;
  if (goodbye && !opts.silent) {
    const contact = await store.contact();
    const first = contact.assignedToName?.trim().split(' ')[0];
    await sendBubbles(ctx, [fillAttendant(goodbye, first)], null);
    await sendLibraryMedia(ctx, agent.kit.media_library.filter((m) => m.send_on_handoff).map((m) => m.id));
  }

  const motivo = reason === 'classified' && label ? `Classificada pela IA: ${label.label}` : HANDOFF_TITLE[reason] ?? reason;
  await channel.postInternalNote(await teamNote(ctx, motivo, summary));
  await pipeline.emitEvent({ kind: 'handoff', reason, classification, summary, confidence });
  if (ctx.pacing) await channel.setTyping?.(false);
}

export async function disqualify(
  ctx: TurnContext, label: ClassificationLabel, summary: string | null, confidence: string | null,
): Promise<void> {
  const { agent, store, channel, pipeline } = ctx;
  await store.saveState({ status: 'handed_off', classification: label.key, handoffReason: 'disqualified' });
  await pipeline.moveToLost(withConfidence(summary || `Onboarding IA: lead desqualificado (${label.label}).`, confidence), label.lost_reason_id);
  await fireCrm(ctx, classificationEvent(label.key), summary ?? '');
  if (label.chat_label_id) await pipeline.attachLabel(label.chat_label_id);

  const msg = label.disqualify_message ?? agent.disqualify_message;
  if (msg) await sendBubbles(ctx, [msg], null);

  await channel.postInternalNote(await teamNote(ctx, `Desqualificada pela IA: ${label.label}`, summary));
  await pipeline.emitEvent({ kind: 'disqualify', classification: label.key, summary, confidence });
  if (ctx.pacing) await channel.setTyping?.(false);
}

/**
 * Comentário final para a equipe (vai para a timeline do lead no Bitrix): motivo, resumo do caso,
 * o que a lead respondeu em cada pergunta/documento do roteiro e o que ficou pendente.
 */
export async function teamNote(ctx: TurnContext, motivo: string, summary: string | null): Promise<string> {
  const known = await ctx.store.getKnownFields();
  const items = [...ctx.agent.required_fields, ...ctx.agent.required_documents].filter((x) => filled(known[x.key]));
  const answers = items.length
    ? `\n\n📝 Respostas da lead:\n${items.map((x) => `- ${noteLabel(x)}: ${answerText(known[x.key])}`).join('\n')}`
    : '';
  return `📋 Resumo da IA para a equipe\nMotivo: ${motivo}${summary ? `\n\n${summary}` : ''}${answers}${await pendingNote(ctx)}`;
}

const noteLabel = (x: { label: string; note_label?: string | null }) => x.note_label?.trim() || x.label;

function answerText(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (Array.isArray(v)) return v.map(answerText).join(', ');
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v).replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Itens do roteiro que ficaram para a equipe cobrar (adiados, sem acesso, recusados). */
async function pendingNote(ctx: TurnContext): Promise<string> {
  const state = await ctx.store.loadState();
  const known = await ctx.store.getKnownFields();
  const status = new RequiredFieldsStatus(ctx.agent.required_fields, known, ctx.agent.required_documents, state);
  const items = [...ctx.agent.required_fields, ...ctx.agent.required_documents]
    .map((x) => ({ x, p: status.pendingFor(x.key) }))
    .filter((e) => e.p);
  if (!items.length) return '';
  return `\n\n⚠️ Pendências para a equipe:\n${items
    .map(({ x, p }) => `- ${noteLabel(x)}: ${PENDING_LABEL[p!.status]}${p!.detail ? ` ("${p!.detail}")` : ''}`)
    .join('\n')}`;
}
