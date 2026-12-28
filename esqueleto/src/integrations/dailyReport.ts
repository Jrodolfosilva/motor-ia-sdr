// "Conversas do dia" sem Bitrix (canal Sendgreen, ou Bitrix fora do ar): a lista sai do log de conversas.
import type { LiveLogDoc } from '../db/models/LiveLog';

export type LogRow = Omit<LiveLogDoc, 'messages' | 'expiresAt' | 'sessionId' | 'kitKey'>;

export const logSummary = (l: LogRow) => ({
  id: l._id, leadId: l.leadId, leadUrl: l.leadUrl, phone: l.phone, name: l.name, startedAt: l.startedAt, lastAt: l.lastAt,
  status: l.status, classification: l.classification, stage: l.stage, inbound: l.inbound, aiReplies: l.aiReplies,
});

/** Uma linha por contato, a conversa mais recente primeiro. */
export function rowsFromLogs(logs: LogRow[], stages: { id: string; name: string }[]) {
  const byPhone = new Map<string, LogRow[]>();
  for (const l of [...logs].sort((a, b) => +b.lastAt - +a.lastAt)) byPhone.set(l.phone, [...(byPhone.get(l.phone) ?? []), l]);
  return [...byPhone.values()].map((mine) => {
    const last = mine[0];
    return {
      leadId: last.leadId ?? '', leadUrl: last.leadUrl, name: last.name ?? '', phone: last.phone,
      createdAt: mine[mine.length - 1].startedAt,
      bitrixStage: stages.find((s) => s.id === last.stage)?.name ?? last.stage ?? '',
      conversations: mine.map(logSummary),
    };
  });
}
