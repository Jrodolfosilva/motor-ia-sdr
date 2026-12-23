// Desempenho da IA no período: quantas atendeu, quantas passou para a equipe e onde cada lead está hoje no CRM.
// "Salvar PDF" usa a impressão do navegador (o CSS de impressão esconde menu e filtros).
import { useEffect, useMemo, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import { api, type PerformanceLead, type PerformanceOutcome, type PerformanceReport as Report } from './api';
import { dmy, fmt, nf, pct, preset } from './CostReport';

const OUTCOME: Record<PerformanceOutcome, { label: string; cls: string }> = {
  delivered: { label: 'Pré-qualificada', cls: 'ok' },
  disqualified: { label: 'Sem direito', cls: 'bad' },
  team: { label: 'Equipe assumiu', cls: 'warn' },
  error: { label: 'Erro da IA', cls: 'bad' },
  stopped: { label: 'Parou de responder', cls: '' },
  open: { label: 'Em andamento', cls: '' },
  before: { label: 'Já estava com a equipe', cls: '' },
};
const NONE = '(sem responsável)';
const who = (l: PerformanceLead) => l.responsible ?? NONE;
const sum = (ls: PerformanceLead[], f: (l: PerformanceLead) => number) => ls.reduce((n, l) => n + f(l), 0);
const uniq = (xs: string[]) => [...new Set(xs)].sort((a, b) => a.localeCompare(b, 'pt-BR'));

export default function PerformanceReport({ agentKey }: { agentKey: string }) {
  const [[from, to], setPeriod] = useState<[string, string]>(() => preset('7'));
  const [presetKey, setPresetKey] = useState('7');
  const [rep, setRep] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [person, setPerson] = useState('');
  const [stage, setStage] = useState('');
  const [outcome, setOutcome] = useState<PerformanceOutcome | ''>('delivered');

  const load = (f = from, t = to) => {
    setBusy(true); setErr(null);
    api.performance(agentKey, f, t)
      .then((r) => {
        setRep(r);
        // filtro que não existe mais no período novo não pode esconder tudo em silêncio
        setPerson((p) => (r.leads.some((l) => who(l) === p) ? p : ''));
        setStage((s) => (r.leads.some((l) => l.stage === s) ? s : ''));
      })
      .catch((e) => setErr(e.message)).finally(() => setBusy(false));
  };
  useEffect(() => { load(); }, [agentKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = useMemo(() => (rep?.leads ?? []).filter((l) => !person || who(l) === person), [rep, person]);
  const list = all.filter((l) => (!outcome || l.outcome === outcome) && (!stage || l.stage === stage));
  const attended = all.filter((l) => l.aiActed);
  const delivered = all.filter((l) => l.outcome === 'delivered');
  const converted = delivered.filter((l) => l.converted);
  const askedDocs = all.filter((l) => l.askedDocs).length;
  const withFu = all.filter((l) => l.followups > 0);
  const recovered = withFu.filter((l) => l.followupsReplied > 0);
  const fu = sum(all, (l) => l.followups);
  const fuReplied = sum(all, (l) => l.followupsReplied);
  const count = (o: PerformanceOutcome) => all.filter((l) => l.outcome === o).length;

  const people = uniq(delivered.map(who));
  const stages = uniq(delivered.map((l) => l.stage ?? '—'));

  const print = () => {
    const title = document.title;
    document.title = `Relatorio-IA-${agentKey}-${rep?.from}_${rep?.to}`; // nome sugerido do PDF
    window.print();
    document.title = title;
  };

  return (
    <div className="perf">
      <section className="card">
        <div className="card-head no-print">
          <div>
            <h2>Desempenho da IA</h2>
            <p>O que aconteceu nas conversas dentro do período. Etapa e responsável são os de agora no CRM.</p>
          </div>
        </div>
        <div className="int-actions rep-period no-print">
          <select aria-label="Período" value={presetKey} onChange={(e) => {
            setPresetKey(e.target.value);
            if (e.target.value) { const p = preset(e.target.value); setPeriod(p); load(...p); }
          }}>
            <option value="today">Hoje</option>
            <option value="7">Últimos 7 dias</option>
            <option value="30">Últimos 30 dias</option>
            <option value="month">Este mês</option>
            <option value="last_month">Mês passado</option>
            <option value="">Personalizado</option>
          </select>
          <input type="date" aria-label="De" value={from} max={to} onChange={(e) => { setPresetKey(''); setPeriod([e.target.value, to]); }} />
          <span className="muted">até</span>
          <input type="date" aria-label="Até" value={to} min={from} onChange={(e) => { setPresetKey(''); setPeriod([from, e.target.value]); }} />
          <button type="button" className="btn small" disabled={busy || !from || !to} onClick={() => load()}><RefreshCw size={13} /> {busy ? 'Carregando…' : 'Gerar'}</button>
          <select aria-label="Responsável" value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Todos os responsáveis</option>
            {uniq((rep?.leads ?? []).map(who)).map((p) => <option key={p}>{p}</option>)}
          </select>
          <button type="button" className="btn small" disabled={busy || !rep?.leads.length} onClick={print}><Printer size={13} /> Salvar PDF</button>
        </div>
        {err && <p className="error">{err}</p>}
        {rep?.crmError && <p className="error">Não consegui ler o Bitrix: {rep.crmError}. Etapa e responsável podem faltar.</p>}

        {rep && (
          <>
            <h2 className="print-only">Relatório de atendimento da IA</h2>
            <p className="muted rep-sub">{dmy(rep.from)} a {dmy(rep.to)}{person && ` · ${person}`}</p>
            <div className="log-totals">
              <div><strong>{nf(all.length)}</strong><small>conversas com atividade</small></div>
              <div><strong>{nf(attended.length)}</strong><small>IA atendeu · {pct(attended.length, all.length)}</small></div>
              <div><strong>{nf(delivered.length)}</strong><small>pré-qualificadas · {pct(delivered.length, attended.length)} das atendidas</small></div>
              <div><strong>{nf(converted.length)}</strong><small>convertidas · {pct(converted.length, delivered.length)} das pré-qualificadas</small></div>
              <div><strong>{nf(fu)}</strong><small>follow-ups enviados · {nf(withFu.length)} conversas</small></div>
              <div><strong>{nf(fuReplied)}</strong><small>follow-ups com resposta · {pct(fuReplied, fu)}</small></div>
              <div><strong>{nf(recovered.length)}</strong><small>conversas recuperadas · {pct(recovered.length, withFu.length)}</small></div>
              {askedDocs > 0
                ? <div><strong>{nf(askedDocs)}</strong><small>IA pediu documentos · {pct(askedDocs, attended.length)}</small></div>
                : <div><strong>{nf(count('disqualified'))}</strong><small>sem direito</small></div>}
            </div>

            <h3>Desfecho das conversas</h3>
            <table className="cost-table">
              <tbody>
                {(Object.keys(OUTCOME) as PerformanceOutcome[]).filter((o) => count(o) > 0).map((o) => (
                  <tr key={o}><td>{OUTCOME[o].label}</td><td className="num">{nf(count(o))}</td><td className="num">{pct(count(o), all.length)}</td></tr>
                ))}
              </tbody>
            </table>

            {delivered.length > 0 && (
              <>
                <h3>Pré-qualificadas: onde estão hoje</h3>
                <div className="rep-scroll">
                  <table className="cost-table">
                    <thead><tr><th>Responsável</th>{stages.map((s) => <th key={s} className="num">{s}</th>)}<th className="num">Total</th></tr></thead>
                    <tbody>
                      {people.map((p) => (
                        <tr key={p}>
                          <td>{p}</td>
                          {stages.map((s) => <td key={s} className="num">{delivered.filter((l) => who(l) === p && (l.stage ?? '—') === s).length}</td>)}
                          <td className="num">{delivered.filter((l) => who(l) === p).length}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr><td>Total</td>{stages.map((s) => <td key={s} className="num">{delivered.filter((l) => (l.stage ?? '—') === s).length}</td>)}<td className="num">{delivered.length}</td></tr>
                    </tfoot>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </section>

      {rep && (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>{outcome ? OUTCOME[outcome].label : 'Todas as conversas'}{stage && ` · ${stage}`} ({nf(list.length)})</h2>
              <p className="no-print">Clique no lead para abrir o card. O PDF sai com esta lista filtrada.</p>
            </div>
            <div className="int-actions no-print">
              <select aria-label="Desfecho" value={outcome} onChange={(e) => setOutcome(e.target.value as PerformanceOutcome | '')}>
                <option value="">Todos os desfechos</option>
                {(Object.keys(OUTCOME) as PerformanceOutcome[]).map((o) => <option key={o} value={o}>{OUTCOME[o].label}</option>)}
              </select>
              <select aria-label="Etapa atual" value={stage} onChange={(e) => setStage(e.target.value)}>
                <option value="">Todas as etapas</option>
                {uniq((rep.leads).map((l) => l.stage ?? '').filter(Boolean)).map((s) => <option key={s}>{s}</option>)}
              </select>
            </div>
          </div>
          {list.length ? (
            <div className="rep-scroll">
              <table className="cost-table perf-table">
                <thead><tr><th>Lead</th><th>Responsável</th><th>Etapa atual</th><th>Desfecho na IA</th><th>Quando</th></tr></thead>
                <tbody>
                  {list.map((l) => (
                    <tr key={l.id}>
                      <td>{l.leadUrl ? <a href={l.leadUrl} target="_blank" rel="noreferrer">#{l.leadId}</a> : l.leadId ? `#${l.leadId}` : l.phone}</td>
                      <td>{l.responsible ?? '—'}</td>
                      <td>{l.stage ?? '—'}</td>
                      <td>
                        <span className={`log-badge ${OUTCOME[l.outcome].cls}`}>{OUTCOME[l.outcome].label}</span>
                        {(l.stoppedAt || l.classification) && <span className="cost-model">{l.stoppedAt ?? l.classification}</span>}
                      </td>
                      <td>{fmt(l.endedAt ?? l.lastAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="empty">Nenhuma conversa com esse filtro.</p>}
        </section>
      )}
    </div>
  );
}
