// Logo da empresa no lugar das iniciais (Configuração > Geral). A imagem vira um quadrado pequeno
// no próprio navegador antes de subir: serve PNG, JPG, WEBP ou SVG de qualquer tamanho.
import { useRef, useState } from 'react';
import { ImageUp } from 'lucide-react';
import { api } from './api';
import { AgentAvatar, agentLogoUrl } from './agentLook';

const SIZE = 256;
const MAX_MB = 10;

async function toSquare(file: File): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error('Não consegui abrir essa imagem. Use PNG, JPG, WEBP ou SVG.'); });
    const w = img.naturalWidth || SIZE; // SVG sem tamanho definido
    const h = img.naturalHeight || SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; // logo transparente
    ctx.fillRect(0, 0, SIZE, SIZE);
    // quadrada ocupa tudo; comprida ou alta entra inteira, com folga para o corte redondo
    const ratio = Math.max(w, h) / Math.min(w, h);
    const scale = ratio < 1.1 ? SIZE / Math.min(w, h) : (SIZE * 0.86) / Math.max(w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (SIZE - w * scale) / 2, (SIZE - h * scale) / 2, w * scale, h * scale);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/png'));
    if (!blob) throw new Error('Não consegui preparar a imagem.');
    return new File([blob], 'logo.png', { type: 'image/png' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function LogoField({ agentKey, name, logo, onChange }: {
  agentKey: string; name?: string; logo?: string | null; onChange: (path: string | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (file?: File) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_MB * 1024 * 1024) return setError(`Imagem acima de ${MAX_MB} MB.`);
    setBusy(true);
    try { onChange((await api.uploadMedia(await toSquare(file))).path); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="logo-field">
      <AgentAvatar name={name} logo={agentLogoUrl(agentKey, logo)} size={64} />
      <div>
        <strong>Logo da empresa</strong>
        <small>Aparece no lugar das iniciais no painel, no simulador e no link de teste. Não muda a foto do WhatsApp.</small>
        <div className="row">
          <button type="button" className="btn small" disabled={busy} onClick={() => input.current?.click()}><ImageUp size={15} /> {busy ? 'Enviando…' : logo ? 'Trocar logo' : 'Enviar logo'}</button>
          {logo && <button type="button" className="btn small" disabled={busy} onClick={() => { setError(null); onChange(null); }}>Remover</button>}
        </div>
        {error && <small className="err" role="alert">{error}</small>}
      </div>
      <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp,image/svg+xml" aria-label="Arquivo da logo" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}
