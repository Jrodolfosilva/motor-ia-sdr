// Login do painel: e-mail + código do autenticador → cookie de sessão (HttpOnly) guardado no Redis.
import { createHash, randomBytes } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { redis } from '../db/connection';
import { UserModel, type UserRole } from '../db/models/User';
import { allowHit } from '../adapters/rateLimit';
import { verifyPassword } from './password';
import { verifyTotp } from './totp';

const COOKIE = 'hub_sid';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const sessKey = (token: string) => `auth:sess:${createHash('sha256').update(token).digest('hex')}`;

export interface AuthUser { id: string; name: string; email: string; role: UserRole; agents: string[] }

export const toAuthUser = (u: { _id: unknown; name: string; email: string; role?: UserRole; agents?: string[] }): AuthUser => ({
  id: String(u._id), name: u.name, email: u.email, role: u.role ?? 'admin', agents: u.role === 'editor' ? (u.agents ?? []) : [],
});

export const isAdminUser = (u: AuthUser | null | undefined): boolean => u?.role === 'admin';
/** Pode abrir/configurar este agente? Admin: todos. Editor: só os da lista dele. */
export const canAccessAgent = (u: AuthUser | null | undefined, key: string): boolean =>
  !!u && (u.role === 'admin' || u.agents.includes(key));

function readCookie(req: Request, name: string): string | null {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function setCookie(req: Request, res: Response, value: string, maxAgeSec: number) {
  const attrs = [`${COOKIE}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (req.secure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

/** Usuário logado (ou null). Guarda em req para não consultar duas vezes. */
export async function currentUser(req: Request): Promise<AuthUser | null> {
  const cached = (req as any)._authUser as AuthUser | null | undefined;
  if (cached !== undefined) return cached;
  let user: AuthUser | null = null;
  const token = readCookie(req, COOKIE);
  if (token) {
    const id = await redis.get(sessKey(token));
    if (id) {
      const u = await UserModel.findById(id).lean();
      if (u?.active) user = toAuthUser(u);
    }
  }
  (req as any)._authUser = user;
  return user;
}

const LOGIN = 'Faça login para continuar.';
const FORBIDDEN = 'Sem permissão para isso.';

/** Qualquer usuário logado (admin ou editor). */
export async function requireLogin(req: Request, res: Response, next: NextFunction) {
  try {
    if (await currentUser(req)) return next();
    res.status(401).json({ error: LOGIN });
  } catch (e) {
    next(e);
  }
}

/** Só admin (custos, usuários, criar/excluir agente). */
export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: LOGIN });
    if (!isAdminUser(u)) return res.status(403).json({ error: FORBIDDEN });
    next();
  } catch (e) {
    next(e);
  }
}

// Rotas de agente que o editor não usa: mostram custos ou quais modelos de IA o agente usa.
const ADMIN_ONLY_AGENT_PATHS = [/^\/[^/]+\/health$/, /^\/[^/]+\/integration\/cost-report$/];

/**
 * Guarda de /api/agents (montado nesse prefixo). Admin passa sempre. Editor: lista (filtrada na rota),
 * e /:key/... só dos agentes dele; criar e excluir agente, custo e saúde da IA são só do admin.
 */
export async function agentGuard(req: Request, res: Response, next: NextFunction) {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: LOGIN });
    if (isAdminUser(u)) return next();
    const path = req.path.replace(/\/+$/, '') || '/';
    if (path === '/') return req.method === 'GET' ? next() : res.status(403).json({ error: FORBIDDEN });
    const key = decodeURIComponent(path.split('/')[1] ?? '');
    if (!canAccessAgent(u, key)) return res.status(404).json({ error: 'Agente não encontrado.' });
    if (path === `/${path.split('/')[1]}` && req.method === 'DELETE') return res.status(403).json({ error: FORBIDDEN });
    if (ADMIN_ONLY_AGENT_PATHS.some((r) => r.test(path))) return res.status(403).json({ error: FORBIDDEN });
    next();
  } catch (e) {
    next(e);
  }
}

const GENERIC_FAIL = 'E-mail, senha ou código inválido.';

export const authRouter = express.Router();

authRouter.post('/login', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const rawCode = String(req.body?.code ?? '');
  const code = rawCode.replace(/\s+/g, '');
  if (!email || !rawCode) return res.status(400).json({ error: 'Informe e-mail e senha (ou código).' });

  // 6 dígitos = 1 milhão de combinações: limite por IP e por e-mail (Redis)
  const ipOk = await allowHit(`login:ip:${req.ip}`, 20, 15 * 60);
  const emailOk = await allowHit(`login:email:${email}`, 5, 15 * 60);
  if (!ipOk || !emailOk) return res.status(429).json({ error: 'Muitas tentativas. Espere 15 minutos.' });

  const user = await UserModel.findOne({ email, active: true }).select('+totpSecret +totpLastStep +passwordHash');
  if (!user) return res.status(401).json({ error: GENERIC_FAIL });

  if (user.passwordHash) {
    // usuário criado no painel: senha definida pelo admin
    if (!(await verifyPassword(rawCode, user.passwordHash))) return res.status(401).json({ error: GENERIC_FAIL });
    await UserModel.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  } else {
    // app autenticador (TOTP): 6 dígitos, cada código vale uma vez
    const step = user.totpSecret ? verifyTotp(user.totpSecret, code) : null;
    if (step === null || step <= user.totpLastStep) return res.status(401).json({ error: GENERIC_FAIL });
    // grava o passo só se ninguém usou esse código no meio tempo (corrida)
    const upd = await UserModel.updateOne({ _id: user._id, totpLastStep: { $lt: step } }, { $set: { totpLastStep: step, lastLoginAt: new Date() } });
    if (!upd.modifiedCount) return res.status(401).json({ error: GENERIC_FAIL });
  }

  const token = randomBytes(32).toString('base64url');
  await redis.set(sessKey(token), String(user._id), 'EX', SESSION_TTL_SEC);
  setCookie(req, res, token, SESSION_TTL_SEC);
  res.json({ user: toAuthUser(user) });
});

authRouter.post('/logout', async (req, res) => {
  const token = readCookie(req, COOKIE);
  if (token) await redis.del(sessKey(token));
  setCookie(req, res, '', 0);
  res.json({ ok: true });
});

authRouter.get('/me', async (req, res) => {
  const user = await currentUser(req);
  user ? res.json({ user }) : res.status(401).json({ error: 'Não logado.' });
});
