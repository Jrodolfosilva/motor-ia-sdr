// Etapas do kanban do Sendgreen → etapas do agente (sem React: testado pelo vitest do motor).
import type { CrmStage, SendgreenCatalog } from './api';

const slug = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'etapa';

/**
 * Etapas do Sendgreen → etapas do agente + mapa. Mantém as etapas do agente que já existem (as ações do CRM
 * apontam para elas): casa pelo mapa já salvo ou pelo nome; o que sobra do Sendgreen vira etapa nova.
 */
export function importSendgreenStages(current: CrmStage[], map: Record<string, string>, catalog: SendgreenCatalog['stages']) {
  const stages = [...current];
  const stage_map = { ...map };
  for (const sg of [...catalog].sort((a, b) => a.position - b.position)) {
    const sid = String(sg.id);
    const hit = stages.find((s) => stage_map[s.id] === sid) ?? stages.find((s) => slug(s.name) === slug(sg.name) && !stage_map[s.id]);
    if (hit) { stage_map[hit.id] = sid; continue; }
    let id = slug(sg.name);
    for (let n = 2; stages.some((s) => s.id === id); n++) id = `${slug(sg.name)}_${n}`;
    stages.push({ id, name: sg.name });
    stage_map[id] = sid;
  }
  return { stages, stage_map };
}
