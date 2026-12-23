// Aba Relatório: desempenho da IA (funil, follow-up, leads entregues) e custos.
import { useState } from 'react';
import CostReport from './CostReport';
import PerformanceReport from './PerformanceReport';

export default function Reports({ agentKey }: { agentKey: string }) {
  const [view, setView] = useState<'performance' | 'cost'>('performance');
  return (
    <>
      <div className="seg rep-tabs no-print">
        <button type="button" className={view === 'performance' ? 'on' : ''} onClick={() => setView('performance')}>Desempenho</button>
        <button type="button" className={view === 'cost' ? 'on' : ''} onClick={() => setView('cost')}>Custos</button>
      </div>
      {view === 'performance' ? <PerformanceReport agentKey={agentKey} /> : <CostReport agentKey={agentKey} />}
    </>
  );
}
