// "Avisos de erro": notificação neste aparelho quando a IA dá erro com um cliente (Web Push).
import { useEffect, useState } from 'react';
import { Bell, BellRing } from 'lucide-react';
import { api } from './api';
import { isApp, isIos } from './install';
import { goTo } from './route';
import { confirmDialog } from './ui';

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const tell = (title: string, body: string) => confirmDialog({ title, body, action: 'Entendi' });

/** Chave do servidor (base64url) no formato que o navegador pede. */
function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function currentSub(): Promise<PushSubscription | null> {
  if (!supported()) return null;
  return (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null;
}

async function turnOff(): Promise<void> {
  const sub = await currentSub();
  if (!sub) return;
  await api.pushUnsubscribe(sub.endpoint).catch(() => {});
  await sub.unsubscribe();
}

/** Ao sair da conta: este aparelho para de receber avisos. Nunca impede a saída. */
export const forgetDevice = (): Promise<void> => turnOff().catch(() => {});

async function turnOn(): Promise<void> {
  // primeiro a permissão: o iPhone só pergunta logo depois do toque
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new Error('As notificações do Hub IA estão bloqueadas neste aparelho. Libere nas configurações do aparelho ou do navegador e tente de novo.');
  }
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) throw new Error('O painel ainda está carregando. Feche, abra de novo e tente outra vez.');
  await (await reg.pushManager.getSubscription())?.unsubscribe(); // começa limpo: pode ser de outra chave
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(await api.pushKey()) });
  try {
    await api.pushSubscribe(sub.toJSON());
    await api.pushTest(sub.endpoint);
  } catch (e) {
    await turnOff().catch(() => {});
    throw e;
  }
}

export function NotifyButton() {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // reenvia ao abrir: o aparelho fica com quem está logado, mesmo se o servidor tiver esquecido
    currentSub().then(async (sub) => { if (sub) { await api.pushSubscribe(sub.toJSON()); setOn(true); } }).catch(() => {});
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => { if (typeof e.data?.goTo === 'string') void goTo(e.data.goTo); };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  const needsInstall = isIos() && !isApp();
  if (!supported() && !needsInstall) return null;

  const click = async () => {
    if (needsInstall) {
      await tell('Instale o aplicativo primeiro', 'No iPhone e no iPad, os avisos só funcionam com o app instalado. Toque em Compartilhar, depois em "Adicionar à Tela de Início", abra o Hub IA pelo ícone e ligue os avisos.');
      return;
    }
    if (on && !(await confirmDialog({ title: 'Desligar avisos de erro?', body: 'Este aparelho deixa de receber notificação quando a IA der erro.', action: 'Desligar avisos' }))) return;
    setBusy(true);
    try {
      await (on ? turnOff() : turnOn());
      setOn(!on);
    } catch (e) {
      await tell(on ? 'Não consegui desligar' : 'Não consegui ligar os avisos', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const label = busy ? 'Aguarde…' : on ? 'Avisos de erro ligados' : 'Avisar erros da IA';
  return <button type="button" className={`btn install${on ? ' on' : ''}`} aria-pressed={on} title={label} disabled={busy} onClick={click}>{on ? <BellRing size={16} /> : <Bell size={16} />}<span>{label}</span></button>;
}
