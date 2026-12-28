// Follow-up por inatividade, por etapa do roteiro.
// A lead parou de responder → descobre ONDE ela parou (confirmação do formulário, uma pergunta ou um
// documento) e usa a sequência daquela etapa (ou a padrão do agente). Cada passo espera `delay_minutes`
// desde a última mensagem da conversa. Esgotou (passos + espera final) → marco "sem_resposta" no CRM.
// Quem chama decide QUANDO (servidor: varredura periódica); aqui fica o "o quê".
import { outgoingText } from './emojis';
import { fireCrm } from './crm';
import { findTemplate } from './templates';
import { RequiredFieldsStatus } from './rules/requiredFields';
import { teamNote } from './runTurn';
import type { Agent, ConversationState, FollowUpStep, FollowupHours, TurnContext } from './types';

export interface FollowupPlan {
  /** Id da etapa: "confirmacao", "pergunta:<key>", "documento:<key>" ou "geral". */
  stage: string;
  /** Rótulo para o painel. */
  label: string;
  steps: FollowUpStep[];
}

const usable = (steps?: FollowUpStep[] | null) => (steps ?? []).filter((s) => s.is_active && s.message.trim());

/** Etapa em que a lead parou e a sequência que vale para ela. null = nada a fazer. */
export function followupPlan(agent: Agent, known: Record<string, unknown>, state: ConversationState): FollowupPlan | null {
  if (state.status !== 'active' || state.followupDone) return null;
  const general = usable(agent.followup_steps);
  const pick = (stage: string, label: string, own?: FollowUpStep[] | null): FollowupPlan | null => {
    const mine = usable(own);
    const steps = mine.length ? mine : general;
    return steps.length ? { stage, label, steps } : null;
  };
  const status = new RequiredFieldsStatus(agent.required_fields, known, agent.required_documents, state);
  if (status.toConfirm().length) return pick('confirmacao', 'Confirmação dos dados do formulário', agent.followup_confirmation);
  const q = status.missingQuestions()[0];
  if (q) return pick(`pergunta:${q.key}`, `Pergunta ${q.key}`, q.followup);
  const d = status.missingDocuments()[0];
  if (d) return pick(`documento:${d.key}`, `Documento ${d.label}`, d.followup);
  return pick('geral', 'Padrão', null);
}

const DAY_MS = 86_400_000;
const BRT_MS = 3 * 3_600_000; // Brasília, UTC-3 fixo
const minutesOf = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

/** `at` se cai no horário comercial; senão, a próxima abertura. Horário vazio ou inválido = não muda. */
export function nextBusinessTime(at: number, hours?: FollowupHours | null): number {
  const start = minutesOf(hours?.start ?? '');
  const end = minutesOf(hours?.end ?? '');
  if (!hours?.days?.length || !(start < end)) return at;
  const local = at - BRT_MS;
  const midnight = Math.floor(local / DAY_MS) * DAY_MS;
  for (let i = 0; i <= 7; i++) {
    const day = midnight + i * DAY_MS;
    if (!hours.days.includes(new Date(day).getUTCDay())) continue;
    if (local < day + end * 60_000) return Math.max(local, day + start * 60_000) + BRT_MS;
  }
  return at;
}

export type FollowupDue =
  | { kind: 'step'; plan: FollowupPlan; index: number; dueAt: number }
  | { kind: 'exhausted'; plan: FollowupPlan; dueAt: number };

/**
 * Próximo follow-up e quando ele vence. `lastAt` = hora da última mensagem da conversa (ms).
 * `minuteMs` deixa o teste local rápido (ex: 1000 = cada "minuto" configurado vira 1 segundo).
 * Com `followup_hours`, o passo só vence em horário comercial (inclusive se já venceu e agora está fechado).
 */
export function nextFollowup(
  agent: Agent, known: Record<string, unknown>, state: ConversationState, lastAt: number, minuteMs = 60_000, now = Date.now(),
): FollowupDue | null {
  const plan = followupPlan(agent, known, state);
  if (!plan) return null;
  const sent = state.followupStepSent ?? 0;
  if (sent < plan.steps.length) {
    let dueAt = nextBusinessTime(lastAt + Math.max(0, plan.steps[sent].delay_minutes) * minuteMs, agent.followup_hours);
    if (dueAt < now && nextBusinessTime(now, agent.followup_hours) !== now) dueAt = nextBusinessTime(now, agent.followup_hours);
    return { kind: 'step', plan, index: sent, dueAt };
  }
  const wait = agent.followup_final_wait_minutes;
  if (wait == null) return null;
  return { kind: 'exhausted', plan, dueAt: lastAt + Math.max(0, wait) * minuteMs };
}

/**
 * Texto do passo sem o {nome}: a IA nunca chama a lead pelo nome (o nome do WhatsApp/Bitrix vem
 * errado com frequência: "Convidado", apelido, nome de outra pessoa).
 */
export function renderFollowup(message: string, _known?: Record<string, unknown>): string {
  return stripNamePlaceholder(message);
}

/** Remove "{nome}" com a vírgula/espaço em volta e acerta a maiúscula do começo. */
export function stripNamePlaceholder(text: string): string {
  const leading = /^\s*\{nome\}/.test(text);
  const out = text
    .replace(/\s*,?\s*\{nome\}\s*,?/g, ' ')
    .replace(/ +([,!?.])/g, '$1').replace(/ {2,}/g, ' ').trim()
    .replace(/^[\s,]+/, '');
  return leading ? out.replace(/^./, (c) => c.toUpperCase()) : out;
}

/** Executa o follow-up vencido: envia o passo, ou fecha a sequência (CRM "sem_resposta"). */
export async function runFollowup(ctx: TurnContext, due: FollowupDue): Promise<void> {
  const { store, channel, pipeline } = ctx;
  if (due.kind === 'step') {
    const known = await store.getKnownFields();
    const step = due.plan.steps[due.index];
    const label = `Follow-up ${due.index + 1}/${due.plan.steps.length} · ${due.plan.label}`;
    // WhatsApp oficial: passada a janela de 24h só sai template
    const free = (await channel.canSendFreeText?.()) ?? true;
    const tpl = findTemplate(ctx.agent, step.template_id);
    if (free) {
      await pipeline.emitEvent({ kind: 'info', message: label });
      await channel.sendText(outgoingText(ctx.agent, renderFollowup(step.message, known)));
    } else if (tpl && channel.sendTemplate) {
      await pipeline.emitEvent({ kind: 'info', message: `${label} (fora da janela de 24h: template ${tpl.name})` });
      await channel.sendTemplate(tpl, known);
    } else {
      await pipeline.emitEvent({ kind: 'info', message: `${label} pulado: janela de 24h fechada e o passo não tem template.` });
    }
    await store.saveState({ followupStepSent: due.index + 1, followupStage: due.plan.stage });
    return;
  }
  await store.saveState({ followupDone: true, followupStage: due.plan.stage });
  await pipeline.emitEvent({ kind: 'info', message: `Follow-up esgotado sem resposta · parou em ${due.plan.label}` });
  await fireCrm(ctx, 'sem_resposta', `Parou em: ${due.plan.label}`);
  // conversa morreu sem passar para a equipe: deixa o resumo do que a lead chegou a responder
  await channel.postInternalNote(await teamNote(ctx, `Lead parou de responder (parou em: ${due.plan.label})`, null));
}
