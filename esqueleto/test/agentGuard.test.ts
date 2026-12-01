import { describe, expect, it } from 'vitest';
import { agentGuard, canAccessAgent, requireAdmin, type AuthUser } from '../src/auth/auth';

const admin: AuthUser = { id: '1', name: 'A', email: 'a@x', role: 'admin', agents: [] };
const editor: AuthUser = { id: '2', name: 'E', email: 'e@x', role: 'editor', agents: ['grupo_prev'] };

/** Roda o middleware com o usuário já resolvido (currentUser usa o cache em req._authUser). */
async function run(mw: typeof agentGuard, user: AuthUser | null, method: string, path: string) {
  const req: any = { method, path, _authUser: user, headers: {} };
  let status = 200;
  let passed = false;
  const res: any = { status(s: number) { status = s; return this; }, json() { return this; } };
  await mw(req, res, () => { passed = true; });
  return passed ? 'next' : status;
}

describe('acesso por perfil', () => {
  it('admin passa em tudo', async () => {
    for (const [m, p] of [['GET', '/'], ['POST', '/'], ['DELETE', '/outro'], ['GET', '/outro/health'], ['GET', '/grupo_prev/integration/cost-report']]) {
      expect(await run(agentGuard, admin, m, p)).toBe('next');
    }
  });

  it('editor: só os agentes dele; não cria, não exclui, sem custo nem saúde da IA', async () => {
    expect(await run(agentGuard, editor, 'GET', '/')).toBe('next');
    expect(await run(agentGuard, editor, 'GET', '/grupo_prev')).toBe('next');
    expect(await run(agentGuard, editor, 'PUT', '/grupo_prev')).toBe('next');
    expect(await run(agentGuard, editor, 'GET', '/grupo_prev/integration/conversations')).toBe('next');
    expect(await run(agentGuard, editor, 'PUT', '/grupo_prev/integration/secrets')).toBe('next');
    expect(await run(agentGuard, editor, 'GET', '/emite_aize')).toBe(404);
    expect(await run(agentGuard, editor, 'GET', '/emite_aize/integration')).toBe(404);
    expect(await run(agentGuard, editor, 'POST', '/')).toBe(403);
    expect(await run(agentGuard, editor, 'DELETE', '/grupo_prev')).toBe(403);
    expect(await run(agentGuard, editor, 'GET', '/grupo_prev/health')).toBe(403);
    expect(await run(agentGuard, editor, 'GET', '/grupo_prev/integration/cost-report')).toBe(403);
  });

  it('sem login: 401; custos/usuários só admin', async () => {
    expect(await run(agentGuard, null, 'GET', '/')).toBe(401);
    expect(await run(requireAdmin, editor, 'GET', '/')).toBe(403);
    expect(await run(requireAdmin, admin, 'GET', '/')).toBe('next');
  });

  it('canAccessAgent', () => {
    expect(canAccessAgent(admin, 'qualquer')).toBe(true);
    expect(canAccessAgent(editor, 'grupo_prev')).toBe(true);
    expect(canAccessAgent(editor, 'outro')).toBe(false);
    expect(canAccessAgent(null, 'grupo_prev')).toBe(false);
  });
});
