import { describe, expect, it } from 'vitest';
import { buildSimulatorContext, createSession } from '../src/adapters/simulator';
import type { Agent } from '../src/engine/types';
import { bitrix } from '../src/integrations/bitrix';
import { buildLiveContext } from '../src/integrations/live';
import { defaultIntegration, integrationOf } from '../src/integrations/types';

const agent = {
  id: 'a', kit: { id: 'k', name: 'k', faq: [], media_library: [] }, required_fields: [], required_documents: [],
  classification_labels: [], crm: { stages: [{ id: 'eq', name: 'EM ATENDIMENTO' }], labels: [] },
} as unknown as Agent;

function setup(notify: boolean, fail = false) {
  const log: string[] = [];
  const bx: any = {
    comment: async () => {},
    updateLead: async (_id: string, f: any) => { log.push(`update ${Object.keys(f)[0]}`); },
    notifyResponsible: async (_id: string, t: string) => { if (fail) throw new Error('sem escopo im'); log.push(`aviso ${t}`); },
  };
  const s = createSession('a', '5581987702501', {});
  s.live = { kitKey: 'k', leadId: '42', portal: null, startedAt: '' };
  const base = buildSimulatorContext(s, agent, {} as any, { supports: () => false, analyze: async () => null });
  const d = defaultIntegration();
  const cfg = { ...d, enabled: true, notify_responsible: notify, stage_map: { eq: 'UC_1' }, handoff: { ...d.handoff, assign_user_id: '9' } };
  return { log, s, ctx: buildLiveContext(s, agent, base, cfg, { ff: {} as any, bx }, { publicUrl: (p) => p }) };
}

describe('aviso ao responsável no Bitrix', () => {
  it('passagem para a equipe: avisa uma vez, depois de trocar o responsável', async () => {
    const { log, ctx } = setup(true);
    await ctx.pipeline.moveToHandoff('resumo');
    await ctx.pipeline.moveToStage!('eq', '');
    expect(log).toEqual(['update ASSIGNED_BY_ID', expect.stringMatching(/^aviso .*passou este lead[^]*resumo/), 'update STATUS_ID']);
  });

  it('IA só move o card: avisa a etapa; opção desligada: não avisa', async () => {
    const on = setup(true);
    await on.ctx.pipeline.moveToStage!('eq', '');
    expect(on.log[1]).toContain('EM ATENDIMENTO');
    const off = setup(false);
    await off.ctx.pipeline.moveToStage!('eq', '');
    expect(off.log).toEqual(['update STATUS_ID']);
  });

  it('falha no aviso não derruba o turno e fica registrada', async () => {
    const { ctx, s } = setup(true, true);
    await ctx.pipeline.moveToStage!('eq', '');
    expect(JSON.stringify(s.messages)).toContain('avisar responsável');
  });

  it('configuração salva antes da opção fica ligada', () => {
    expect(integrationOf({ agent: { integration: { enabled: true } } })!.notify_responsible).toBe(true);
  });

  it('manda para o responsável atual, com link do lead e sem BB code da lead', async () => {
    let body: any;
    const fetchImpl = (async (url: string, init: any) => {
      const get = url.includes('crm.lead.get');
      if (!get) { expect(url).toContain('im.notify.system.add'); body = JSON.parse(init.body); }
      return new Response(JSON.stringify({ result: get ? { ASSIGNED_BY_ID: '7', NAME: 'Ana' } : 1 }), { status: 200 });
    }) as typeof fetch;
    await bitrix('https://x.bitrix24.com.br/rest/1/abc/', fetchImpl).notifyResponsible(42, 'oi [URL=http://mal]x[/URL]');
    expect(body.USER_ID).toBe(7);
    expect(body.MESSAGE).toBe('oi (URL=http://mal)x(/URL)\n[URL=https://x.bitrix24.com.br/crm/lead/details/42/]Ana (#42)[/URL]');
  });
});
