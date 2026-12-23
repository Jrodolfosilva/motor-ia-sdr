import { describe, expect, it } from 'vitest';
import type { SimMessage } from '../src/adapters/simulator';
import type { ClassificationLabel } from '../src/engine/types';
import { performanceRow } from '../src/integrations/performance';

const from = new Date('2026-12-01T03:00:00Z');
const to = new Date('2026-12-09T03:00:00Z');
const now = new Date('2026-12-23T12:00:00Z');
const labels = [
  { key: 'elegivel', label: 'Elegível', outcome: 'qualify' },
  { key: 'inelegivel', label: 'Inelegível', outcome: 'disqualify' },
] as unknown as ClassificationLabel[];

const msg = (role: string, createdAt: string, body = 'x') => ({ id: createdAt, role, type: 'text', body, createdAt }) as unknown as SimMessage;
const ev = (createdAt: string, event: Record<string, unknown>) => ({ id: createdAt, role: 'event', type: 'internal_note', body: '', createdAt, event }) as unknown as SimMessage;
const info = (createdAt: string, message: string) => ev(createdAt, { kind: 'info', message });
const row = (ms: SimMessage[], status = 'active') => performanceRow(ms, { status } as any, labels, from, to, now);

const talk = [msg('user', '2026-12-02T12:00:00Z'), msg('assistant', '2026-12-02T12:01:00Z')];

describe('desempenho da IA por período', () => {
  it('documento recebido e classificação que qualifica = entregue', () => {
    const doc = row([...talk, ev('2026-12-02T12:05:00Z', { kind: 'handoff', reason: 'file_received', classification: null })], 'handed_off');
    expect(doc).toMatchObject({ outcome: 'delivered', aiActed: true, endedAt: '2026-12-02T12:05:00Z' });
    const cls = row([...talk, ev('2026-12-02T12:05:00Z', { kind: 'handoff', reason: 'classified', classification: 'elegivel' })], 'handed_off');
    expect(cls).toMatchObject({ outcome: 'delivered', classification: 'Elegível' });
  });

  it('desqualificada, erro e pedido de humano não contam como entregue', () => {
    expect(row([...talk, ev('2026-12-02T12:05:00Z', { kind: 'disqualify', classification: 'inelegivel' })])?.outcome).toBe('disqualified');
    expect(row([...talk, ev('2026-12-02T12:05:00Z', { kind: 'handoff', reason: 'turn_failed' })])?.outcome).toBe('error');
    expect(row([...talk, ev('2026-12-02T12:05:00Z', { kind: 'handoff', reason: 'handoff_keyword' })])?.outcome).toBe('team');
  });

  it('entregue antes do período não conta de novo quando a lead volta a escrever', () => {
    const r = row([
      msg('user', '2026-11-30T12:00:00Z'), msg('assistant', '2026-11-30T12:01:00Z'),
      ev('2026-11-30T12:05:00Z', { kind: 'handoff', reason: 'file_received' }),
      msg('user', '2026-12-01T12:00:00Z'),
    ], 'handed_off');
    expect(r).toMatchObject({ outcome: 'before', aiActed: false });
  });

  it('entregue depois do período ainda não conta nele', () => {
    const r = row([...talk, msg('user', '2026-12-10T12:00:00Z'), ev('2026-12-10T12:05:00Z', { kind: 'handoff', reason: 'file_received' })], 'handed_off');
    expect(r).toMatchObject({ outcome: 'stopped', endedAt: null });
  });

  it('follow-up: conta enviado, respondido e onde parou; ignora o pulado', () => {
    const r = row([
      ...talk,
      info('2026-12-02T12:31:00Z', 'Follow-up 1/3 · Pergunta data_parto'), msg('assistant', '2026-12-02T12:31:01Z'),
      msg('user', '2026-12-02T12:40:00Z'), msg('assistant', '2026-12-02T12:41:00Z'),
      info('2026-12-02T13:11:00Z', 'Follow-up 1/3 · Pergunta seguro'), msg('assistant', '2026-12-02T13:11:01Z'),
      info('2026-12-02T14:41:00Z', 'Follow-up 2/3 · Pergunta seguro pulado: janela de 24h fechada e o passo não tem template.'),
    ]);
    expect(r).toMatchObject({ outcome: 'stopped', followups: 2, followupsReplied: 1, stoppedAt: 'Pergunta seguro' });
  });

  it('equipe assumiu', () => {
    expect(row([...talk, info('2026-12-02T12:05:00Z', '⏸️ IA pausada: Bruno já está conversando com o lead.')])?.outcome).toBe('team');
  });

  it('sem mensagem no período, ou lead que nunca escreveu, fica fora', () => {
    expect(row([msg('user', '2026-11-20T12:00:00Z')])).toBeNull();
    expect(row([msg('assistant', '2026-12-02T12:00:00Z')])).toBeNull();
  });
});
