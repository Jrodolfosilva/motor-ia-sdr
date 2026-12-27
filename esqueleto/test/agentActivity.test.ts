import { describe, expect, it } from 'vitest';
import { summarizeActivity } from '../src/adapters/agentActivity';

const now = new Date('2026-12-27T15:00:00Z'); // 12h em Brasília
const row = (kitKey: string, startedAt: string, handoffReason: string | null = null, lastAt = startedAt) =>
  ({ kitKey, startedAt: new Date(startedAt), lastAt: new Date(lastAt), handoffReason });

describe('movimento dos agentes', () => {
  it('conta conversas por dia de Brasília, com hoje por último', () => {
    const r = summarizeActivity(['a', 'b'], [
      row('a', '2026-12-27T03:00:00Z'), // 00h de hoje em Brasília
      row('a', '2026-12-27T02:59:00Z'), // 23h59 de ontem
      row('b', '2026-12-21T12:00:00Z'),
    ], new Map([['a', now]]), now);
    expect(r.a.days.map((d) => d.count)).toEqual([0, 0, 0, 0, 0, 1, 1]);
    expect(r.a.days[6].date).toBe('2026-12-27');
    expect(r.b.days[0]).toEqual({ date: '2026-12-21', count: 1 });
    expect(r.a.lastAt).toEqual(now);
    expect(r.b.lastAt).toBeNull();
  });

  it('falha conta no dia da última mensagem, mesmo em conversa antiga', () => {
    const r = summarizeActivity(['a'], [
      row('a', '2026-12-01T12:00:00Z', 'turn_failed', '2026-12-27T12:00:00Z'),
      row('a', '2026-12-26T12:00:00Z', 'turn_failed'),
      row('a', '2026-12-27T12:00:00Z', 'classified'),
    ], new Map(), now);
    expect(r.a.failuresToday).toBe(1);
    expect(r.a.days[6].count).toBe(1);
  });
});
