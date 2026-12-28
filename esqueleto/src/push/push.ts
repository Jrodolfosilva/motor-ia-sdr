// Notificação no celular quando a IA dá erro. Cada pessoa liga no próprio aparelho (menu do painel);
// recebe quem está ativo e pode abrir o agente: admin de todos, editor só dos dele.
import { createHash } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import webpush from 'web-push';
import { Types } from 'mongoose';
import { allowHit } from '../adapters/rateLimit';
import { canAccessAgent, currentUser, isAdminUser, requireLogin, toAuthUser, type AuthUser } from '../auth/auth';
import { PushSubModel, SettingModel, type PushSubDoc } from '../db/models/Push';
import { UserModel } from '../db/models/User';

export interface PushMessage { title: string; body: string; url: string; tag: string }

/** Serviços de push dos navegadores: o servidor só envia para eles, nunca para um endereço qualquer. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
export function validEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}

export interface AgentError { kitKey: string; agentName: string; phone: string; reason: string; status?: string }

/** Texto do aviso. O motivo técnico pode citar o modelo de IA, que só admin vê. */
export function errorMessage(e: AgentError, user: AuthUser): PushMessage {
  const admin = isAdminUser(user);
  const key = encodeURIComponent(e.kitKey);
  return {
    title: `Erro na IA: ${e.agentName}`,
    body: [`Conversa com ${e.phone}.`, e.status, admin && e.reason].filter(Boolean).join(' ').slice(0, 400),
    url: admin ? `/agentes/${key}/relatorio` : `/agentes/${key}`,
    tag: `erro-${e.kitKey}-${e.phone}`,
  };
}

const idOf = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');

let vapid: Promise<{ publicKey: string; privateKey: string }> | null = null;
/** Par de chaves do servidor; $setOnInsert garante um só, mesmo com duas instâncias subindo juntas. */
function vapidKeys() {
  vapid ??= SettingModel.findOneAndUpdate(
    { _id: 'vapid' }, { $setOnInsert: { value: webpush.generateVAPIDKeys() } }, { upsert: true, returnDocument: 'after' },
  ).lean().then((d) => d!.value as { publicKey: string; privateKey: string });
  vapid.catch(() => { vapid = null; });
  return vapid;
}

/** Aparelho recém-ligado: o serviço de push pode levar alguns segundos para reconhecer e responde 410 até lá. */
const NEW_MS = 60_000;
const RETRY_MS = 3000;

async function send(sub: PushSubDoc, msg: PushMessage, retries = 3): Promise<void> {
  const keys = await vapidKeys();
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, JSON.stringify(msg), {
      vapidDetails: { subject: /^https:/.test(sub.origin) ? sub.origin : 'https://localhost', ...keys },
      TTL: 6 * 60 * 60, urgency: 'high', timeout: 15_000,
    });
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) {
      if (Date.now() - sub.createdAt.getTime() < NEW_MS) {
        if (retries <= 0) throw e;
        await new Promise((r) => setTimeout(r, RETRY_MS));
        return send(sub, msg, retries - 1);
      }
      // aparelho desinstalou o app ou bloqueou os avisos: esquece
      await PushSubModel.deleteOne({ _id: sub._id });
    }
    throw e;
  }
}

/** Avisa os aparelhos de quem cuida do agente. Mesma conversa: no máximo 1 a cada 10 min. Nunca lança. */
export async function pushAgentError(e: AgentError): Promise<void> {
  try {
    const subs = await PushSubModel.find().lean();
    if (!subs.length) return;
    if (!(await allowHit(`push:${e.kitKey}:${e.phone}`, 1, 10 * 60))) return;
    if (!(await allowHit(`push:${e.kitKey}`, 5, 10 * 60))) return; // provedor fora do ar: não dispara dezenas de avisos
    const users = new Map((await UserModel.find({ _id: { $in: subs.map((s) => s.userId).filter((id) => Types.ObjectId.isValid(id)) }, active: true }).lean())
      .map((u) => [String(u._id), toAuthUser(u)]));
    await Promise.all(subs.map(async (s) => {
      const u = users.get(s.userId);
      if (!u || !canAccessAgent(u, e.kitKey)) return;
      await send(s, errorMessage(e, u)).catch((err) => console.error(`[push] ${s._id.slice(0, 8)}`, (err as Error).message));
    }));
  } catch (err) {
    console.error('[push]', err);
  }
}

export const pushRouter = express.Router();
pushRouter.use(requireLogin);
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: express.NextFunction) => { fn(req, res).catch(next); };

pushRouter.get('/key', wrap(async (_req, res) => { res.json({ key: (await vapidKeys()).publicKey }); }));

/** Liga neste aparelho (ou confirma: o app repete ao abrir, para o aparelho ficar com quem está logado). */
pushRouter.post('/subscribe', wrap(async (req, res) => {
  const { endpoint, keys } = req.body?.subscription ?? {};
  if (!validEndpoint(endpoint) || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') {
    return res.status(400).json({ error: 'Este navegador não é compatível com os avisos.' });
  }
  const user = (await currentUser(req))!;
  await PushSubModel.updateOne({ _id: idOf(endpoint) }, {
    $set: { userId: user.id, endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, origin: `${req.protocol}://${req.get('host')}` },
  }, { upsert: true });
  res.json({ ok: true });
}));

pushRouter.post('/unsubscribe', wrap(async (req, res) => {
  const user = (await currentUser(req))!;
  await PushSubModel.deleteOne({ _id: idOf(String(req.body?.endpoint ?? '')), userId: user.id });
  res.json({ ok: true });
}));

/** Aviso de teste só para este aparelho. */
pushRouter.post('/test', wrap(async (req, res) => {
  const user = (await currentUser(req))!;
  const sub = await PushSubModel.findOne({ _id: idOf(String(req.body?.endpoint ?? '')), userId: user.id }).lean();
  if (!sub) return res.status(404).json({ error: 'Os avisos não estão ligados neste aparelho.' });
  try {
    await send(sub, { title: 'Avisos ligados', body: 'Você vai receber uma notificação aqui quando a IA der erro com um cliente.', url: '/agentes', tag: 'teste' });
  } catch (e) {
    console.error('[push] teste', (e as Error).message);
    return res.status(502).json({ error: 'O serviço de notificações recusou o aviso de teste. Desligue e ligue de novo.' });
  }
  res.json({ ok: true });
}));
