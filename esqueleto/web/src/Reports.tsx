// Relatório: desempenho da IA (funil, follow-up, leads entregues) e gastos. A aba fica no endereço (…/relatorio/gastos).
import CostReport from './CostReport';
import PerformanceReport from './PerformanceReport';
import { Link, pathTo } from './route';
import { PageHead } from './ui';

export default function Reports({ agentKey, sub }: { agentKey: string; sub: string }) {
  const cost = sub === 'gastos';
  const tab = (on: boolean, to: string, label: string) => (
    <Link to={to} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>{label}</Link>
  );
  return (
    <>
      <PageHead title="Relatório" sub="Conversas reais do WhatsApp deste agente." />
      <nav className="tabs no-print" aria-label="Relatórios">
        {tab(!cost, pathTo('report', agentKey), 'Desempenho')}
        {tab(cost, pathTo('report', agentKey, 'gastos'), 'Gastos')}
      </nav>
      {cost ? <CostReport agentKey={agentKey} /> : <PerformanceReport agentKey={agentKey} />}
    </>
  );
}
