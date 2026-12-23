// Relatório de desempenho da IA: o que aconteceu em cada conversa real DENTRO do período
// (atendeu, entregou para a equipe, desqualificou, follow-ups). Lê a sessão, que não expira como o live_logs.
import type { SimMessage } from '../adapters/simulator';
import type { ClassificationLabel, ConversationState } from '../engine/types';

export type PerformanceOutcome =
  | 'delivered'     // a IA qualificou (ou recebeu o documento) e passou para a equipe
  | 'disqualified'  // a IA desqualificou
  | 'team'          // a equipe assumiu, ou a IA passou sem qualificar (pediu humano, limite de turnos…)
  | 'error'         // erro da IA
  | 'stopped'       // a lead parou de responder
  | 'open'          // em andamento
  | 'before';       // já tinha saído da IA antes do período

export interface PerformanceRow {
  outcome: PerformanceOutcome;
  /** Quando a IA encerrou a conversa (entregou, desqualificou ou falhou). */
  endedAt: string | null;
  classification: string | null;
  /** Etapa do roteiro em que a lead parou (do último follow-up). */
  stoppedAt: string | null;
  aiActed: boolean;
  askedDocs: boolean;
  followups: number;
  followupsReplied: number;
  lastAt: string;
}

const DAY_MS = 86_400_000;
const ASKED_DOCS = /precisar de alguns documentos|print d[aoe] (sua )?carteira|carteira de trabalho digital|tela de contratos|comprovante d[ae] gesta|foto da (sua )?carteira/i;
const FOLLOWUP = /^Follow-up \d+\/\d+ · (.*)$/;
const FOLLOWUP_END = /^Follow-up (\d+\/\d+ ·|esgotado)/;
const TEAM_TOOK = /IA pausada|equipe atendendo/;

const info = (m: SimMessage): string => (m.event && 'message' in m.event ? String(m.event.message ?? '') : '');

/** null = a conversa não teve mensagem no período (ou a lead nunca escreveu). `to` é exclusivo. */
export function performanceRow(
  messages: SimMessage[], state: Pick<ConversationState, 'status'>, labels: ClassificationLabel[], from: Date, to: Date, now = new Date(),
): PerformanceRow | null {
  const at = (m: SimMessage) => Date.parse(m.createdAt);
  const inPeriod = (m: SimMessage) => at(m) >= from.getTime() && at(m) < to.getTime();
  const seen = messages.filter((m) => at(m) < to.getTime());
  const talk = seen.filter((m) => m.role !== 'event');
  const last = talk[talk.length - 1];
  const firstUser = seen.findIndex((m) => m.role === 'user');
  if (firstUser < 0 || !inPeriod(last)) return null;

  let followups = 0;
  let followupsReplied = 0;
  let stoppedAt: string | null = null;
  seen.forEach((m, i) => {
    const hit = FOLLOWUP.exec(info(m));
    if (!hit || / pulado:/.test(hit[1])) return;
    stoppedAt = hit[1].replace(/ \(fora da janela.*$/, '');
    if (!inPeriod(m)) return;
    followups++;
    // respondeu antes do próximo follow-up
    for (const n of seen.slice(i + 1)) {
      if (FOLLOWUP_END.test(info(n))) break;
      if (n.role === 'user') { followupsReplied++; break; }
    }
  });

  const end = [...seen].reverse().find((m) => m.event?.kind === 'handoff' || m.event?.kind === 'disqualify');
  const ev = end?.event as { kind: string; reason?: string; classification?: string | null } | undefined;
  const label = labels.find((l) => l.key === ev?.classification);
  const silentMs = Math.min(now.getTime(), to.getTime()) - at(last);

  let outcome: PerformanceOutcome;
  if (end && at(end) < from.getTime()) outcome = 'before';
  else if (ev?.kind === 'disqualify' || (ev && label?.outcome === 'disqualify')) outcome = 'disqualified';
  else if (ev && (ev.reason === 'classified' || ev.reason === 'file_received')) outcome = 'delivered';
  else if (ev?.reason === 'turn_failed') outcome = 'error';
  else if (ev && ev.reason !== 'followup_exhausted') outcome = 'team';
  else if (seen.some((m) => TEAM_TOOK.test(info(m)))) outcome = 'team';
  else if (ev || (last.role === 'assistant' && silentMs >= DAY_MS)) outcome = 'stopped';
  // saiu da IA sem evento registrado (ex: status mudado pela equipe)
  else if (state.status !== 'active' && to.getTime() >= now.getTime()) outcome = 'team';
  else outcome = 'open';

  return {
    outcome,
    endedAt: end?.createdAt ?? null,
    classification: label?.label ?? ev?.classification ?? null,
    stoppedAt: outcome === 'stopped' ? stoppedAt : null,
    aiActed: seen.some((m, i) => i > firstUser && m.role === 'assistant' && inPeriod(m)),
    askedDocs: seen.some((m) => m.role === 'assistant' && inPeriod(m) && ASKED_DOCS.test(m.body ?? '')),
    followups, followupsReplied,
    lastAt: last.createdAt,
  };
}
