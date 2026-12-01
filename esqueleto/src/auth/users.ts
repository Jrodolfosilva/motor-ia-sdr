// Usuários do painel (só admin): listar, criar editor/admin, escolher os agentes do editor, desativar,
// gerar QR novo do autenticador e excluir. O segredo TOTP só aparece uma vez (no QR da criação/reset).
import express, { type Request, type Response } from 'express';
import { Types } from 'mongoose';
import QRCode from 'qrcode';
import { UserModel, type UserRole } from '../db/models/User';
import { listKits } from '../adapters/kitRepo';
import { currentUser, toAuthUser } from './auth';
import { newTotpSecret, otpauthUri } from './totp';

export const usersRouter = express.Router();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES: UserRole[] = ['admin', 'editor'];

const row = (u: any) => ({
  ...toAuthUser(u),
  agents: u.agents ?? [],
  active: !!u.active,
  lastLoginAt: u.lastLoginAt ?? null,
  createdAt: u.createdAt ?? null,
});

/** QR para o app autenticador (mostrado uma vez). */
async function enrollment(secret: string, email: string) {
  const uri = otpauthUri(secret, email);
  return { qr: await QRCode.toDataURL(uri, { width: 280, margin: 2 }), secret: secret.replace(/(.{4})/g, '$1 ').trim() };
}

/** Só chaves de agentes que existem, sem repetir. */
async function cleanAgents(v: unknown): Promise<string[]> {
  if (!Array.isArray(v)) return [];
  const known = new Set((await listKits()).map((a) => a.key));
  return [...new Set(v.map(String))].filter((k) => known.has(k));
}

const validId = (id: string) => Types.ObjectId.isValid(id);
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: express.NextFunction) => { fn(req, res).catch(next); };

usersRouter.get('/', wrap(async (_req, res) => {
  const users = await UserModel.find().sort({ role: 1, name: 1 }).lean();
  res.json({ users: users.map(row) });
}));

usersRouter.post('/', wrap(async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const role = req.body?.role as UserRole;
  if (!name) return res.status(400).json({ error: 'Informe o nome.' });
  if (!EMAIL.test(email)) return res.status(400).json({ error: 'E-mail inválido.' });
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'Perfil inválido.' });
  const agents = role === 'editor' ? await cleanAgents(req.body?.agents) : [];
  if (role === 'editor' && !agents.length) return res.status(400).json({ error: 'Escolha pelo menos um agente para o editor.' });
  if (await UserModel.exists({ email })) return res.status(409).json({ error: 'Já existe um usuário com esse e-mail.' });
  const secret = newTotpSecret();
  const u = await UserModel.create({ name, email, role, agents, totpSecret: secret });
  res.status(201).json({ user: row(u.toObject()), enrollment: await enrollment(secret, email) });
}));

usersRouter.put('/:id', wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!validId(id)) return res.sendStatus(404);
  const u = await UserModel.findById(id);
  if (!u) return res.sendStatus(404);
  const me = await currentUser(req);
  const set: Record<string, unknown> = {};
  if (typeof req.body?.name === 'string' && req.body.name.trim()) set.name = req.body.name.trim();
  if (req.body?.role !== undefined) {
    if (!ROLES.includes(req.body.role)) return res.status(400).json({ error: 'Perfil inválido.' });
    set.role = req.body.role;
  }
  if (typeof req.body?.active === 'boolean') set.active = req.body.active;
  if (me?.id === id && (set.role === 'editor' || set.active === false)) {
    return res.status(400).json({ error: 'Você não pode tirar o próprio acesso de admin nem se desativar.' });
  }
  const role = (set.role as UserRole | undefined) ?? u.role;
  if (req.body?.agents !== undefined || set.role !== undefined) {
    set.agents = role === 'editor' ? await cleanAgents(req.body?.agents ?? u.agents) : [];
    if (role === 'editor' && !(set.agents as string[]).length) return res.status(400).json({ error: 'Escolha pelo menos um agente para o editor.' });
  }
  await UserModel.updateOne({ _id: u._id }, { $set: set });
  res.json({ user: row(await UserModel.findById(id).lean()) });
}));

/** Celular perdido/trocado: QR novo (o antigo para de funcionar). */
usersRouter.post('/:id/reset-code', wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!validId(id)) return res.sendStatus(404);
  const u = await UserModel.findById(id).lean();
  if (!u) return res.sendStatus(404);
  const secret = newTotpSecret();
  await UserModel.updateOne({ _id: u._id }, { $set: { totpSecret: secret, totpLastStep: 0 } });
  res.json({ user: row(u), enrollment: await enrollment(secret, u.email) });
}));

usersRouter.delete('/:id', wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!validId(id)) return res.sendStatus(404);
  if ((await currentUser(req))?.id === id) return res.status(400).json({ error: 'Você não pode excluir o próprio usuário.' });
  const r = await UserModel.deleteOne({ _id: id });
  if (!r.deletedCount) return res.sendStatus(404);
  res.json({ ok: true });
}));
