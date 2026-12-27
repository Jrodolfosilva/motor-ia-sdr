// Relatório: desempenho da IA (funil, follow-up, leads entregues) e gastos. A aba fica no endereço (#relatorio/gastos).
import { useEffect, useState } from 'react';
import CostReport from './CostReport';
import PerformanceReport from './PerformanceReport';
import { PageHead } from './ui';

type View = 'performance' | 'cost';
const fromHash = (): View => (location.hash === '#relatorio/gastos' ? 'cost' : 'performance');

export default function Reports({ agentKey }: { agentKey: string }) {
  const [view, setView] = useState<View>(fromHash);
  useEffect(() => {
    const onHash = () => setView(fromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const tab = (v: View, href: string, label: string) => (
    <a href={href} className={view === v ? 'on' : ''} aria-current={view === v ? 'page' : undefined}>{label}</a>
  );
  return (
    <>
      <PageHead title="Relatório" sub="Conversas reais do WhatsApp deste agente." />
      <nav className="tabs no-print" aria-label="Relatórios">
        {tab('performance', '#relatorio', 'Desempenho')}
        {tab('cost', '#relatorio/gastos', 'Gastos')}
      </nav>
      {view === 'performance' ? <PerformanceReport agentKey={agentKey} /> : <CostReport agentKey={agentKey} />}
    </>
  );
}
