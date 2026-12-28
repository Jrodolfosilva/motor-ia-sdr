import { describe, expect, it } from 'vitest';
import { missingToEnable } from '../src/integrations/ready';

const kit = (integration: any, stages = [{ id: 'ia_atendimento' }]) => ({ agent: { integration, crm: { stages } } });

describe('o que falta para ligar o atendimento', () => {
  it('sem integração', () => expect(missingToEnable({ agent: {} }, {})).toHaveLength(1));
  it('Bitrix completo liga; sem webhook ou sem etapa da IA, não', () => {
    const ok = { channel: 'falefacil', send_via: 'bitrix', stage_map: { ia_atendimento: 'UC_1' } };
    expect(missingToEnable(kit(ok), { bitrix_webhook_url: 'x' })).toEqual([]);
    expect(missingToEnable(kit(ok), {})).toEqual(['webhook do Bitrix']);
    expect(missingToEnable(kit({ ...ok, stage_map: {} }), { bitrix_webhook_url: 'x' })[0]).toContain('Atendimento IA');
    expect(missingToEnable(kit({ ...ok, send_via: 'falefacil' }), { bitrix_webhook_url: 'x' })).toEqual(['API key do Fale Fácil']);
  });
  it('Sendgreen', () => {
    const sec = { sendgreen_api_url: 'u', sendgreen_api_key: 'k', sendgreen_signing_secret: 's' };
    expect(missingToEnable(kit({ channel: 'sendgreen', sendgreen_account_id: 15 }), sec)).toEqual([]);
    expect(missingToEnable(kit({ channel: 'sendgreen' }), {})).toHaveLength(4);
  });
});
