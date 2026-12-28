// Marca do painel (topo do celular e login).
import { MessageCircle } from 'lucide-react';

export function Logo() {
  return <><span className="logo-mark" aria-hidden="true"><MessageCircle size={17} strokeWidth={2.4} /></span><span className="logo-text">Hub IA</span></>;
}
