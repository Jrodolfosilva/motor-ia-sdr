// Movimento de cada agente para a lista do painel: conversas novas por dia, última mensagem e falhas de hoje.
// Lê o resumo permanente (`live_stats`), que só tem conversas reais (o simulador não entra).
import { LiveStatsModel } from '../db/models/LiveStats';
import { dateBR, periodBR } from '../integrations/runtime';

const DAY_MS = 86_400_000;
export const ACTIVITY_DAYS = 7;

export interface AgentActivity {
  /** Conversas iniciadas em cada um dos últimos 7 dias (o último é hoje), datas de Brasília. */
  days: { date: string; count: number }[];
  /** Última mensagem de uma conversa real (null = nunca atendeu). */
  lastAt: Date | null;
  /** Conversas com movimento hoje em que a IA falhou. */
  failuresToday: number;
}

type Row = { kitKey: string; startedAt: Date; lastAt: Date; handoffReason: string | null };

export function summarizeActivity(keys: string[], rows: Row[], last: Map<string, Date>, now = new Date()): Record<string, AgentActivity> {
  const dates = Array.from({ length: ACTIVITY_DAYS }, (_, i) => dateBR(new Date(now.getTime() - (ACTIVITY_DAYS - 1 - i) * DAY_MS)));
  const today = dates[dates.length - 1];
  return Object.fromEntries(keys.map((key) => {
    const mine = rows.filter((r) => r.kitKey === key);
    return [key, {
      days: dates.map((date) => ({ date, count: mine.filter((r) => dateBR(r.startedAt) === date).length })),
      lastAt: last.get(key) ?? null,
      failuresToday: mine.filter((r) => r.handoffReason === 'turn_failed' && dateBR(r.lastAt) === today).length,
    }];
  }));
}

export async function agentActivity(keys: string[], now = new Date()): Promise<Record<string, AgentActivity>> {
  const today = dateBR(now);
  const { from } = periodBR(dateBR(new Date(now.getTime() - (ACTIVITY_DAYS - 1) * DAY_MS)), today, now);
  const [rows, last] = await Promise.all([
    LiveStatsModel.find(
      { kitKey: { $in: keys }, $or: [{ startedAt: { $gte: from } }, { handoffReason: 'turn_failed', lastAt: { $gte: from } }] },
      { kitKey: 1, startedAt: 1, lastAt: 1, handoffReason: 1 },
    ).lean(),
    LiveStatsModel.aggregate<{ _id: string; at: Date }>([
      { $match: { kitKey: { $in: keys } } },
      { $group: { _id: '$kitKey', at: { $max: '$lastAt' } } },
    ]),
  ]);
  return summarizeActivity(keys, rows, new Map(last.map((l) => [l._id, l.at])), now);
}
