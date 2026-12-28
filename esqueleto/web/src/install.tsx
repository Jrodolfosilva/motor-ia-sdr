// Painel como aplicativo: service worker, botão de instalar e aviso de sem conexão.
import { useEffect, useState } from 'react';
import { Download, WifiOff } from 'lucide-react';
import { confirmDialog } from './ui';

interface InstallPrompt extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let saved: InstallPrompt | null = null;
const CHANGED = 'hub-install-changed';
const changed = () => window.dispatchEvent(new Event(CHANGED));

/** Chamar antes de montar o app: o navegador oferece a instalação uma vez só, logo ao abrir. */
export function setupApp() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); saved = e as InstallPrompt; changed(); });
  window.addEventListener('appinstalled', () => { saved = null; changed(); });
  if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { /* sem HTTPS: segue como site */ });
}

export const isApp = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
/** iPhone e iPad (que se apresenta como Mac) não têm aviso de instalação: a pessoa instala pelo menu. */
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function InstallButton() {
  const [, tick] = useState(0);
  useEffect(() => {
    const on = () => tick((n) => n + 1);
    window.addEventListener(CHANGED, on);
    return () => window.removeEventListener(CHANGED, on);
  }, []);
  if (isApp() || (!saved && !isIos())) return null;
  const install = async () => {
    if (!saved) {
      await confirmDialog({ title: 'Instalar no iPhone ou iPad', body: 'Toque em Compartilhar no navegador e depois em "Adicionar à Tela de Início".', action: 'Entendi' });
      return;
    }
    const p = saved;
    await p.prompt();
    await p.userChoice;
    saved = null; // só pode ser usado uma vez
    changed();
  };
  return <button type="button" className="btn install" onClick={install}><Download size={16} /><span>Instalar aplicativo</span></button>;
}

export function OfflineNote() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);
  if (online) return null;
  return <div className="offline" role="status"><WifiOff size={16} /> Sem conexão. O que você mudar agora não será salvo.</div>;
}
