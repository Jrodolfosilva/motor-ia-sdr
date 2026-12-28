import { describe, expect, it } from 'vitest';
import { errorMessage, validEndpoint } from '../src/push/push';

const err = { kitKey: 'sdr_a', agentName: 'SDR A', phone: '5511999999999', reason: 'modelo X: 402', status: 'Card movido para EM ATENDIMENTO.' };
const user = (role: 'admin' | 'editor') => ({ id: '1', name: 'n', email: 'e', role, agents: ['sdr_a'] });

describe('notificação de erro no celular', () => {
  it('só envia para os serviços de push dos navegadores', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://web.push.apple.com/abc', 'https://updates.push.services.mozilla.com/wpush/v2/a', 'https://db5p.notify.windows.com/w/?token=a']) expect(validEndpoint(ok)).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/a', 'https://fcm.googleapis.com.evil.com/a', 'https://localhost/a', 'https://169.254.169.254/a', 'https://evilpush.apple.com/a', 'https://fcm.googleapis.com:8443/a', '', null]) expect(validEndpoint(bad)).toBe(false);
  });
  it('admin vê o motivo e abre o relatório; editor não vê o motivo técnico', () => {
    const a = errorMessage(err, user('admin'));
    expect(a.body).toContain('402');
    expect(a.url).toBe('/agentes/sdr_a/relatorio');
    const e = errorMessage(err, user('editor'));
    expect(e.body).toBe('Conversa com 5511999999999. Card movido para EM ATENDIMENTO.');
    expect(e.url).toBe('/agentes/sdr_a');
  });
});
