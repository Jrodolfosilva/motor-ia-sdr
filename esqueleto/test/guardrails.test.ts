import { describe, expect, it, vi } from 'vitest';
import type { Agent, Guardrails, LlmProvider, LlmResult } from '../src/engine/types';
import { intake, runTurn } from '../src/engine/runTurn';
import { appendUser, buildSimulatorContext, createSession } from '../src/adapters/simulator';

const noVision = { supports: () => false, analyze: async () => null };
const failVision = { supports: () => true, analyze: async () => null };

const guard = (over: Partial<Guardrails> = {}): Guardrails => ({
  rules: ['Assunto fora do escopo: diga que aqui você cuida só do salário-maternidade e volte à pergunta pendente.'],
  video_reply: 'Não consigo assistir vídeos por aqui.',
  audio_fail_reply: 'Não entendi seu áudio, pode repetir?',
  file_fail_reply: 'Não consegui abrir o arquivo, manda de novo?',
  file_fail_action: 'reply',
  ...over,
});

function agent(g: Guardrails | null): Agent {
  return {
    id: 'a', kit: { id: 'k', name: 'k', faq: [], media_library: [] },
    provider: 'together', apiKey: 'x', model: 'm', system_prompt: 'persona',
    reception: { append_state_presence: false, volume: { after: 'continue', messages: [] }, form: { after: 'continue', messages: [] } },
    guardrails: g,
    required_fields: [{ key: 'data_saida_ctps', label: 'Data de saída', question: 'Quando saiu?' }],
    required_documents: [], classification_labels: [], handoff_keywords: [], max_turns: 20, debounce_seconds: 0, followup_steps: [], log_executions: true,
  };
}

function llm(seen: { system?: string } = {}): LlmProvider {
  return {
    async chat({ system }): Promise<LlmResult> {
      if (system?.startsWith('Você é um extrator')) return { text: '', toolCalls: [], raw: {} };
      seen.system = system;
      return { text: 'E quando você saiu da empresa?', toolCalls: [], raw: {} };
    },
  };
}

const doc = (key: string, accepted: string[] = []) => ({ key, label: key, file_types: ['image' as const, 'pdf' as const], accepted, request_message: `manda ${key}` });

const texts = (s: ReturnType<typeof createSession>) => s.messages.filter((m) => m.role === 'assistant').map((m) => m.body);

describe('conduta e limites', () => {
  it('regras de conduta entram no prompt do responder', async () => {
    const s = createSession('a', '5511999990000');
    const seen: { system?: string } = {};
    appendUser(s, { type: 'text', body: 'qual seu time de futebol?' });
    await runTurn(buildSimulatorContext(s, agent(guard()), llm(seen), noVision));
    expect(seen.system).toContain('REGRAS DE CONDUTA');
    expect(seen.system).toContain('cuida só do salário-maternidade');
  });

  it('vídeo: aviso fixo e a IA retoma o roteiro', async () => {
    const s = createSession('a', '5511999990000');
    const seen: { system?: string } = {};
    const ctx = buildSimulatorContext(s, agent(guard()), llm(seen), noVision);
    const m = appendUser(s, { type: 'video', body: '', mediaPath: 'sim/v.mp4' });
    expect(await intake(ctx, m, true)).toBe('schedule');
    await runTurn(ctx);
    expect(texts(s)).toEqual(['Não consigo assistir vídeos por aqui.', 'E quando você saiu da empresa?']);
    expect(seen.system).toContain('AVISO JÁ ENVIADO AGORA');
  });

  it('áudio que não deu pra transcrever: aviso e segue (não passa pra humano)', async () => {
    const s = createSession('a', '5511999990000');
    const ctx = buildSimulatorContext(s, agent(guard()), llm(), noVision);
    const m = appendUser(s, { type: 'audio', body: '', transcript: null });
    expect(await intake(ctx, m, true)).toBe('schedule');
    await runTurn(ctx);
    expect(s.state.status).toBe('active');
    expect(texts(s)[0]).toBe('Não entendi seu áudio, pode repetir?');
  });

  it('arquivo ilegível com ação "reply": aviso e segue', async () => {
    const s = createSession('a', '5511999990000');
    const ctx = buildSimulatorContext(s, agent(guard()), llm(), failVision);
    const m = appendUser(s, { type: 'image', body: '', mediaPath: 'sim/x.png' });
    expect(await intake(ctx, m, true)).toBe('schedule');
    await runTurn(ctx);
    expect(s.state.status).toBe('active');
    expect(texts(s)[0]).toBe('Não consegui abrir o arquivo, manda de novo?');
  });

  it('arquivo ilegível com ação "handoff": passa para humano (comportamento antigo)', async () => {
    const s = createSession('a', '5511999990000');
    const ctx = buildSimulatorContext(s, agent(guard({ file_fail_action: 'handoff' })), llm(), failVision);
    appendUser(s, { type: 'image', body: '', mediaPath: 'sim/x.png' });
    await runTurn(ctx);
    expect(s.state.handoffReason).toBe('media_received');
  });

  it('ação "accept": foto lida conta como documento e a IA segue pedindo o próximo', async () => {
    const s = createSession('a', '5511999990000');
    const ag = agent(guard({ file_fail_action: 'accept' }));
    ag.required_documents = [doc('print_ctps'), doc('comprovante_gestacao', ['ultrassom'])];
    const okVision = { supports: () => true, analyze: async () => ({ tipo: 'print_ctps', resumo: 'CTPS com saída em 20/10/2025', legivel: false, dados: {} }) };
    const ctx = buildSimulatorContext(s, ag, llm(), okVision as any);
    const m = appendUser(s, { type: 'image', body: '', mediaPath: 'sim/x.png' });
    expect(await intake(ctx, m, true)).toBe('schedule');
    await runTurn(ctx);
    expect(s.state.status).toBe('active');
    expect(String(s.customFields.print_ctps)).toContain('CTPS com saída em 20/10/2025');
    expect(texts(s).length).toBeGreaterThan(0);
  });

  it('ação "accept": foto que a IA não lê vai para a equipe sem avisar a lead', async () => {
    const s = createSession('a', '5511999990000');
    const ag = agent(guard({ file_fail_action: 'accept' }));
    ag.required_documents = [doc('print_ctps'), doc('comprovante_gestacao', ['ultrassom'])];
    const ctx = buildSimulatorContext(s, ag, llm(), failVision);
    appendUser(s, { type: 'image', body: '', mediaPath: 'sim/x.png' });
    await runTurn(ctx);
    expect(s.state.handoffReason).toBe('file_received');
    expect(s.customFields.print_ctps).toBe('Foto recebida (conferir no chat)');
    expect(texts(s)).not.toContain('Não consegui abrir o arquivo, manda de novo?');
  });

  it('ação "accept": último documento recebido passa para a equipe', async () => {
    const s = createSession('a', '5511999990000');
    const ag = agent(guard({ file_fail_action: 'accept' }));
    ag.required_documents = [doc('print_ctps'), doc('comprovante_gestacao', ['ultrassom'])];
    s.customFields.print_ctps = 'Foto recebida';
    const okVision = { supports: () => true, analyze: async () => ({ tipo: 'ultrassom', resumo: 'Ultrassom de 20 semanas', legivel: false, dados: {} }) };
    const ctx = buildSimulatorContext(s, ag, llm(), okVision as any);
    appendUser(s, { type: 'image', body: '', mediaPath: 'sim/x.png' });
    await runTurn(ctx);
    expect(s.state.handoffReason).toBe('file_received');
    expect(String(s.customFields.comprovante_gestacao)).toContain('Ultrassom de 20 semanas');
  });

  it('ação "accept": foto sem arquivo baixado também é aceita (não passa para humano no intake)', async () => {
    const s = createSession('a', '5511999990000');
    const ctx = buildSimulatorContext(s, agent(guard({ file_fail_action: 'accept' })), llm(), noVision);
    const m = appendUser(s, { type: 'image', body: '', mediaPath: null });
    expect(await intake(ctx, m, true)).toBe('schedule');
  });

  it('ação "team": foto vai para a equipe sem ser lida nem avisar a lead', async () => {
    const s = createSession('a', '5511999990000');
    const analyze = vi.fn();
    const ctx = buildSimulatorContext(s, agent(guard({ file_fail_action: 'team' })), llm(), { supports: () => true, analyze } as any);
    const m = appendUser(s, { type: 'image', body: '', mediaPath: 'sim/x.png' });
    expect(await intake(ctx, m, true)).toBe('schedule');
    await runTurn(ctx);
    expect(analyze).not.toHaveBeenCalled();
    expect(s.state.handoffReason).toBe('file_received');
    expect(texts(s)).not.toContain('Não consegui abrir o arquivo, manda de novo?');
  });

  it('ação "team": áudio transcrito segue com a IA', async () => {
    const s = createSession('a', '5511999990000');
    const ctx = buildSimulatorContext(s, agent(guard({ file_fail_action: 'team' })), llm(), noVision);
    const m = appendUser(s, { type: 'audio', body: '', transcript: 'trabalhei até setembro' });
    expect(await intake(ctx, m, true)).toBe('schedule');
    await runTurn(ctx);
    expect(s.state.status).toBe('active');
  });

  it('sem conduta configurada: áudio sem transcrição passa para humano no intake', async () => {
    const s = createSession('a', '5511999990000');
    const ctx = buildSimulatorContext(s, agent(null), llm(), noVision);
    const m = appendUser(s, { type: 'audio', body: '', transcript: null });
    expect(await intake(ctx, m, true)).toBe('handed_off');
  });
});

describe('handoff ao receber documento', () => {
  const okVision = { supports: () => true, analyze: async () => ({ tipo: 'ctps', resumo: 'CTPS saída 10/2026', legivel: true, dados: {} }) };
  const classifying = (key: string): LlmProvider => ({
    async chat({ system, tools }: any): Promise<LlmResult> {
      if (system?.startsWith('Você é um extrator')) return { text: '', toolCalls: [], raw: {} };
      if (tools?.some((t: any) => t.name === 'classificar_lead')) {
        return { text: '', raw: {}, toolCalls: [{ name: 'classificar_lead', arguments: { classificacao: key, resumo: 'Saiu há 2 meses', certeza: 'alta' } }] };
      }
      return { text: 'ok', toolCalls: [], raw: {} };
    },
  });
  const setup = () => {
    const s = createSession('a', '5511999990000', { data_saida_ctps: '10/2026' });
    s.state.formKeys = []; // dado dito na conversa (roteiro completo)
    const ag = agent(guard({ file_fail_action: 'accept' }));
    ag.required_documents = [doc('print_ctps')];
    ag.classification_labels = [
      { key: 'elegivel', label: 'Elegível', description: '', outcome: 'qualify' },
      { key: 'empregada', label: 'Empregada', description: '', outcome: 'disqualify' },
    ];
    ag.handoff_message = 'Perfeito 💛 Agora {atendente} da nossa equipe segue com você.';
    appendUser(s, { type: 'image', body: '', mediaPath: 'sim/x.png' });
    return { s, ag };
  };

  it('classifica (rótulo que qualifica) e a mensagem não repete "nossa equipe"', async () => {
    const { s, ag } = setup();
    await runTurn(buildSimulatorContext(s, ag, classifying('elegivel'), okVision as any));
    expect(s.state.handoffReason).toBe('file_received');
    expect(s.state.classification).toBe('elegivel');
    expect(texts(s)).toContain('Perfeito 💛 Agora nossa equipe segue com você.');
  });

  it('rótulo que desqualifica não vale: passa sem classificação', async () => {
    const { s, ag } = setup();
    await runTurn(buildSimulatorContext(s, ag, classifying('empregada'), okVision as any));
    expect(s.state.handoffReason).toBe('file_received');
    expect(s.state.classification ?? null).toBeNull();
    expect(s.state.status).toBe('handed_off');
  });
});

describe('{atendente} no handoff', () => {
  it('com nome usa o nome; sem nome tira o "da nossa equipe" repetido', async () => {
    const { fillAttendant } = await import('../src/engine/runTurn');
    const t = 'Agora {atendente} da nossa equipe segue com você.';
    expect(fillAttendant(t, 'Bruno')).toBe('Agora Bruno da nossa equipe segue com você.');
    expect(fillAttendant(t, null)).toBe('Agora nossa equipe segue com você.');
    expect(fillAttendant('Agora {atendente} segue com você.', null)).toBe('Agora nossa equipe segue com você.');
  });
});
