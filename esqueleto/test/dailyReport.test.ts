import { describe, expect, it } from 'vitest';
import { rowsFromLogs, type LogRow } from '../src/integrations/dailyReport';

const log = (over: Partial<LogRow>): LogRow => ({
  _id: 'x', leadId: '1', leadUrl: null, phone: '5581', name: 'Ana', startedAt: new Date('2026-12-28T10:00:00Z'), lastAt: new Date('2026-12-28T11:00:00Z'),
  status: 'active', classification: null, stage: 'orcamento', inbound: 2, aiReplies: 1, ...over,
});

describe('conversas do dia pelo log', () => {
  it('uma linha por contato, mais recente primeiro, com o nome da etapa', () => {
    const rows = rowsFromLogs([
      log({ _id: 'a' }),
      log({ _id: 'b', phone: '5582', leadId: null, name: null, stage: null, lastAt: new Date('2026-12-28T13:00:00Z') }),
      log({ _id: 'c', startedAt: new Date('2026-12-28T12:00:00Z'), lastAt: new Date('2026-12-28T12:30:00Z') }),
    ], [{ id: 'orcamento', name: 'Orçamento' }]);
    expect(rows.map((r) => r.phone)).toEqual(['5582', '5581']);
    expect(rows[1].conversations.map((c) => c.id)).toEqual(['c', 'a']);
    expect(rows[1]).toMatchObject({ bitrixStage: 'Orçamento', createdAt: new Date('2026-12-28T10:00:00Z') });
  });
});
