// Peças comuns do painel: cabeçalho da tela, confirmação e aviso de alteração não salva.
import { useEffect, useRef, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { createRoot } from 'react-dom/client';

export function PageHead({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </div>
  );
}

/** Número com ícone. `mint` destaca o principal da tela (um por tela). */
export function Stat({ icon: Icon, label, value, note, mint, alerting }: { icon: LucideIcon; label: string; value: ReactNode; note?: ReactNode; mint?: boolean; alerting?: boolean }) {
  return (
    <div className={`stat${mint ? ' mint' : ''}${alerting ? ' alerting' : ''}`}>
      <span className="stat-label"><i><Icon size={17} strokeWidth={1.8} /></i>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}

interface ConfirmOptions { title: string; body: string; action: string; danger?: boolean }

function ConfirmDialog({ title, body, action, danger, onDone }: ConfirmOptions & { onDone: (ok: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-body" onClose={() => onDone(ref.current?.returnValue === 'ok')}>
      <h2 id="confirm-title">{title}</h2>
      <p id="confirm-body">{body}</p>
      <div className="confirm-actions">
        <button type="button" className="btn" autoFocus onClick={() => ref.current?.close('')}>Cancelar</button>
        <button type="button" className={`btn ${danger ? 'danger-solid' : 'primary'}`} onClick={() => ref.current?.close('ok')}>{action}</button>
      </div>
    </dialog>
  );
}

/** Pergunta antes de uma ação sem volta. Esc ou Cancelar = false. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    root.render(<ConfirmDialog {...opts} onDone={(ok) => {
      resolve(ok);
      setTimeout(() => { root.unmount(); host.remove(); });
    }} />);
  });
}

/** Ligado pelo editor enquanto há alteração não salva; o menu consulta antes de sair da tela. */
export const unsaved = { current: false };
export const confirmLeave = () => (unsaved.current
  ? confirmDialog({ title: 'Sair sem salvar?', body: 'As alterações na configuração deste agente ainda não foram salvas.', action: 'Sair sem salvar', danger: true })
  : Promise.resolve(true));
