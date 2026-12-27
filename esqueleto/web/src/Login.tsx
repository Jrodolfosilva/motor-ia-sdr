// Tela de login do painel: e-mail + senha (usuários criados no painel) ou código de 6 dígitos do app autenticador.
import { FormEvent, useState } from 'react';
import { BarChart3, MessageCircle, Settings, Users } from 'lucide-react';
import { Logo } from './Logo';
import { api, type AuthUser } from './api';

export default function Login({ onLogin }: { onLogin: (u: AuthUser) => void }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogin(await api.login(email.trim(), code));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-side">
      <span className="logo"><Logo /></span>
      <form className="login-card" onSubmit={submit}>
        <h1>Entrar</h1>
        <p>Use o e-mail cadastrado no painel.</p>

        <label className="login-field">
          <span>E-mail</span>
          <input type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="login-field">
          <span>Senha ou código do autenticador</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>

        {error && <div className="alert danger" role="alert">{error}</div>}
        <button className="btn primary login-btn" disabled={busy || !code || !email}>
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
      </div>
      <aside className="login-about">
        <h2>Seus agentes de WhatsApp num painel só.</h2>
        <ul>
          <li><MessageCircle size={20} /> Teste a conversa antes de ir ao ar</li>
          <li><Settings size={20} /> Ajuste o que o agente fala e pergunta</li>
          <li><BarChart3 size={20} /> Veja quantos leads foram qualificados</li>
          <li><Users size={20} /> Libere cada agente para a pessoa certa</li>
        </ul>
      </aside>
    </div>
  );
}
