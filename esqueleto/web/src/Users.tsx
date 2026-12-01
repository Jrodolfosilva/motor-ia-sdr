// Usuários do painel (só admin). Editor: configura só os agentes marcados, sem ver custos nem modelos de IA.
// Ao criar (ou gerar código novo) aparece o QR do autenticador uma única vez.
import { useEffect, useState } from 'react';
import { KeyRound, Plus, Trash2, UserCheck, UserX } from 'lucide-react';
import { api, type AgentSummary, type Enrollment, type PanelUser, type UserRole } from './api';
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

function QrBox({ who, enrollment, onClose }: { who: string; enrollment: Enrollment; onClose: () => void }) {
  return (
    <section className="card user-qr">
      <h2>Código de acesso de {who}</h2>
      <p className="muted">
        Mostre este QR para a pessoa escanear no app autenticador (Google Authenticator, Microsoft Authenticator, Authy…).
        Ele aparece só agora: depois de fechar, para ver de novo é preciso gerar um código novo.
      </p>
      <img src={enrollment.qr} alt="QR code do autenticador" width={240} height={240} />
      <p>Sem câmera? Chave para digitar no app: <code>{enrollment.secret}</code></p>
      <p className="muted">Para entrar: e-mail + o código de 6 dígitos que aparece no app.</p>
      <button className="btn primary" onClick={onClose}>Pronto, já escaneou</button>
    </section>
  );
}

export default function Users() {
  const me = useUser();
  const [users, setUsers] = useState<PanelUser[] | null>(null);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<{ name: string; email: string; role: UserRole; agents: string[] }>({ name: '', email: '', role: 'editor', agents: [] });
  const [qr, setQr] = useState<{ who: string; enrollment: Enrollment } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => Promise.all([api.listUsers(), api.listAgents()])
    .then(([u, a]) => { setUsers(u); setAgents(a.agents); })
    .catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const create = () => run(async () => {
    const r = await api.createUser(form);
    setQr({ who: r.user.name, enrollment: r.enrollment });
    setCreating(false);
    setForm({ name: '', email: '', role: 'editor', agents: [] });
    await load();
  });

  const update = (u: PanelUser, body: Parameters<typeof api.updateUser>[1]) => run(async () => {
    const nu = await api.updateUser(u.id, body);
    setUsers((list) => list && list.map((x) => (x.id === u.id ? nu : x)));
  });

  const resetCode = (u: PanelUser) => {
    if (!window.confirm(`Gerar um código novo para ${u.name}? O app autenticador atual dele para de funcionar.`)) return;
    run(async () => { const r = await api.resetUserCode(u.id); setQr({ who: u.name, enrollment: r.enrollment }); });
  };

  const remove = (u: PanelUser) => {
    if (!window.confirm(`Excluir o usuário ${u.name} (${u.email})? Ele perde o acesso na hora. Não dá para desfazer.`)) return;
    run(async () => { await api.deleteUser(u.id); await load(); });
  };

  if (!users) return <div className="editor-loading">{error ? `Erro: ${error}` : 'Carregando usuários…'}</div>;

  return (
    <div className="users">
      {qr && <QrBox who={qr.who} enrollment={qr.enrollment} onClose={() => setQr(null)} />}

      <div className="agents-bar">
        <span className="muted">{users.length} {users.length === 1 ? 'usuário' : 'usuários'}</span>
        <div className="spacer" />
        <button className="btn primary" onClick={() => setCreating((v) => !v)}><Plus size={16} /> Novo usuário</button>
      </div>
      {error && <div className="alert danger">{error}</div>}

      {creating && (
        <section className="card">
          <h2>Novo usuário</h2>
          <div className="grid2">
            <label className="f"><span>Nome</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="f"><span>E-mail (login)</span>
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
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
            <button className="btn primary" disabled={busy || !form.name.trim() || !form.email.trim() || (form.role === 'editor' && !form.agents.length)} onClick={create}>
              Criar e mostrar QR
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
              <small className="muted">Último acesso: {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('pt-BR') : 'nunca'}</small>
              <div className="row">
                <button className="btn small" disabled={busy} onClick={() => resetCode(u)} title="Celular perdido ou trocado"><KeyRound size={14} /> Código novo</button>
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
