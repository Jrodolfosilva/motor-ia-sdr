// Usuários do painel (só admin). Editor: configura só os agentes marcados, sem ver custos nem modelos de IA.
// O admin define nome, e-mail e senha; a pessoa entra com e-mail + senha.
import { useEffect, useState } from 'react';
import { KeyRound, Plus, Trash2, UserCheck, UserX } from 'lucide-react';
import { api, type AgentSummary, type PanelUser, type UserRole } from './api';
import { useUser } from './user';

const ROLE_LABEL: Record<UserRole, string> = { admin: 'Admin', editor: 'Editor' };
const ROLE_HINT: Record<UserRole, string> = {
  admin: 'Acesso total: todos os agentes, custos, modelos de IA e usuários.',
  editor: 'Configura e testa só os agentes marcados. Não vê custos, relatório de gastos nem quais IAs são usadas.',
};

function AgentPicker({ agents, value, onChange }: { agents: AgentSummary[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="user-agents">
      {agents.map((a) => (
        <label key={a.key} className="f-check">
          <input
            type="checkbox"
            checked={value.includes(a.key)}
            onChange={(e) => onChange(e.target.checked ? [...value, a.key] : value.filter((k) => k !== a.key))}
          />
          {a.name} <small className="muted"><code>{a.key}</code></small>
        </label>
      ))}
    </div>
  );
}

const PASSWORD_MIN = 8;

function PasswordBox({ user, busy, onSave, onClose }: { user: PanelUser; busy: boolean; onSave: (pw: string) => void; onClose: () => void }) {
  const [pw, setPw] = useState('');
  return (
    <div className="f">
      <span>Nova senha de {user.name}</span>
      <div className="row">
        <input type="text" autoComplete="new-password" value={pw} placeholder={`mínimo ${PASSWORD_MIN} caracteres`} onChange={(e) => setPw(e.target.value)} />
        <button className="btn small primary" disabled={busy || pw.length < PASSWORD_MIN} onClick={() => onSave(pw)}>Salvar</button>
        <button className="btn small" onClick={onClose}>Cancelar</button>
      </div>
    </div>
  );
}

export default function Users() {
  const me = useUser();
  const [users, setUsers] = useState<PanelUser[] | null>(null);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const empty = { name: '', email: '', password: '', role: 'editor' as UserRole, agents: [] as string[] };
  const [form, setForm] = useState(empty);
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => Promise.all([api.listUsers(), api.listAgents()])
    .then(([u, a]) => { setUsers(u); setAgents(a.agents); })
    .catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const create = () => run(async () => {
    const u = await api.createUser({ ...form, email: form.email.trim() });
    setCreating(false);
    setForm(empty);
    await load();
    setNotice(`Usuário ${u.name} criado. Ele entra com o e-mail ${u.email} e a senha que você definiu.`);
  });

  const update = (u: PanelUser, body: Parameters<typeof api.updateUser>[1]) => run(async () => {
    const nu = await api.updateUser(u.id, body);
    setUsers((list) => list && list.map((x) => (x.id === u.id ? nu : x)));
  });

  const savePassword = (u: PanelUser, pw: string) => run(async () => {
    const nu = await api.setUserPassword(u.id, pw);
    setUsers((list) => list && list.map((x) => (x.id === u.id ? nu : x)));
    setPwFor(null);
    setNotice(`Senha de ${u.name} alterada.`);
  });

  const remove = (u: PanelUser) => {
    if (!window.confirm(`Excluir o usuário ${u.name} (${u.email})? Ele perde o acesso na hora. Não dá para desfazer.`)) return;
    run(async () => { await api.deleteUser(u.id); await load(); });
  };

  if (!users) return <div className="editor-loading">{error ? `Erro: ${error}` : 'Carregando usuários…'}</div>;

  return (
    <div className="users">
      <div className="agents-bar">
        <span className="muted">{users.length} {users.length === 1 ? 'usuário' : 'usuários'}</span>
        <div className="spacer" />
        <button className="btn primary" onClick={() => setCreating((v) => !v)}><Plus size={16} /> Novo usuário</button>
      </div>
      {error && <div className="alert danger">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      {creating && (
        <section className="card">
          <h2>Novo usuário</h2>
          <div className="grid2">
            <label className="f"><span>Nome</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="f"><span>E-mail (login)</span>
              <input type="email" autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="f"><span>Senha</span>
              <input type="text" autoComplete="new-password" value={form.password} placeholder={`mínimo ${PASSWORD_MIN} caracteres`} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              <small>Passe a senha para a pessoa. Depois você pode trocar aqui.</small>
            </label>
          </div>
          <label className="f"><span>Perfil</span>
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}>
              <option value="editor">Editor</option>
              <option value="admin">Admin</option>
            </select>
            <small>{ROLE_HINT[form.role]}</small>
          </label>
          {form.role === 'editor' && (
            <div className="f"><span>Agentes que ele pode configurar</span>
              <AgentPicker agents={agents} value={form.agents} onChange={(v) => setForm({ ...form, agents: v })} />
            </div>
          )}
          <div className="row">
            <button className="btn primary" disabled={busy || !form.name.trim() || !form.email.trim() || form.password.length < PASSWORD_MIN || (form.role === 'editor' && !form.agents.length)} onClick={create}>
              Criar usuário
            </button>
            <button className="btn" onClick={() => setCreating(false)}>Cancelar</button>
          </div>
        </section>
      )}

      <div className="agent-grid">
        {users.map((u) => {
          const self = u.id === me?.id;
          return (
            <section key={u.id} className={`card agent-card${u.active ? '' : ' inactive'}`}>
              <div className="agent-head">
                <div className="agent-name">
                  <strong>{u.name}{self ? ' (você)' : ''}</strong>
                  <small>{u.email}</small>
                </div>
                <span className={`badge ${u.role === 'admin' ? 'warning' : 'success'}`}>{ROLE_LABEL[u.role]}</span>
                {!u.active && <span className="badge">desativado</span>}
              </div>
              <label className="f"><span>Perfil</span>
                <select value={u.role} disabled={self || busy} onChange={(e) => {
                  const role = e.target.value as UserRole;
                  if (role === 'editor' && !agents.length) return;
                  update(u, role === 'editor' ? { role, agents: u.agents.length ? u.agents : [agents[0].key] } : { role });
                }}>
                  <option value="editor">Editor</option>
                  <option value="admin">Admin</option>
                </select>
              </label>
              {u.role === 'editor' && (
                <div className="f"><span>Agentes</span>
                  <AgentPicker agents={agents} value={u.agents} onChange={(v) => { if (v.length) update(u, { agents: v }); }} />
                </div>
              )}
              <small className="muted">
                Entra com {u.login === 'senha' ? 'e-mail + senha' : 'app autenticador'} · Último acesso: {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('pt-BR') : 'nunca'}
              </small>
              {pwFor === u.id && <PasswordBox user={u} busy={busy} onSave={(pw) => savePassword(u, pw)} onClose={() => setPwFor(null)} />}
              <div className="row">
                <button className="btn small" disabled={busy} onClick={() => setPwFor(pwFor === u.id ? null : u.id)}><KeyRound size={14} /> {u.login === 'senha' ? 'Trocar senha' : 'Definir senha'}</button>
                {!self && (
                  <button className="btn small" disabled={busy} onClick={() => update(u, { active: !u.active })}>
                    {u.active ? <><UserX size={14} /> Desativar</> : <><UserCheck size={14} /> Reativar</>}
                  </button>
                )}
                <div className="spacer" />
                {!self && <button className="btn small danger-btn" disabled={busy} onClick={() => remove(u)} title="Excluir"><Trash2 size={14} /></button>}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
