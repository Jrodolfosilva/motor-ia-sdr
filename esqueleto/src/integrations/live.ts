// Conversa REAL (WhatsApp via Fale Fácil + lead no Bitrix). Reaproveita a Session do simulador como
// registro (estado, histórico, logs, follow-up) e troca só as pontas: cada envio sai pelo Fale Fácil
// e cada marco do CRM vira mudança de etapa / comentário no lead. O motor (engine/) não sabe disso.
import type { Session } from '../adapters/simulator';
import type { Agent, ChannelPort, ConversationStore, MediaItem, PipelinePort, TurnContext, WhatsAppTemplate } from '../engine/types';
import { templateHistoryText, templateParams, windowOpen } from '../engine/templates';
import type { Bitrix, BitrixField } from './bitrix';
import { BitrixError, leadValue, toBitrixValue } from './bitrix';
import type { FaleFacil } from './falefacil';
import type { IntegrationConfig } from './types';

/** O que a Session guarda de uma conversa real. */
export interface LiveInfo {
  kitKey: string;
  leadId: string | null;
  /** https://<portal>.bitrix24.com.br (link do lead no painel). */
  portal: string | null;
  startedAt: string;
  /** Canal da conversa (ausente = Fale Fácil + Bitrix). */
  channel?: 'falefacil' | 'sendgreen';
  /** Sendgreen: provedor do número ('meta' = API oficial, janela de 24h; 'evolution'). */
  provider?: string | null;
  /** Sendgreen: alguém da equipe respondeu. Nada mais sai pela IA, nem o turno que já estava em andamento. */
  humanTookOver?: boolean;
}

export const liveSessionId = (kitKey: string, phone: string) => `live_${kitKey}_${phone}`;

export function lastInboundAt(s: Session): number | null {
  const m = [...s.messages].reverse().find((x) => x.role === 'user');
  return m ? Date.parse(m.createdAt) : null;
}

/** Etapa do kit que corresponde a um STATUS_ID do CRM (para o card só andar para a frente). */
export function kitStageFor(cfg: IntegrationConfig, crmStage: string | null | undefined): string | null {
  if (!crmStage) return null;
  return Object.entries(cfg.stage_map).find(([, v]) => v === crmStage)?.[0] ?? null;
}

/** Dados do lead → dados conhecidos do atendimento (o que veio do formulário). */
export function leadKnownFields(lead: Record<string, any>, cfg: IntegrationConfig, fields: BitrixField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const name = [lead.NAME, lead.LAST_NAME].filter((x) => x && String(x).trim()).join(' ').trim();
  if (name) out.nome = name;
  for (const m of cfg.field_map) {
    if (!m.crm_field || !m.key) continue;
    const v = leadValue(lead, m.crm_field, fields.find((f) => f.code === m.crm_field));
    if (v) out[m.key] = v;
  }
  return out;
}

/** `ff` null = agente sem API key do Fale Fácil (só com envio pelo chat do Bitrix). */
export interface LiveClients { ff: FaleFacil | null; bx: Bitrix }

export interface LiveContextDeps {
  /** Espera antes de repetir um envio recusado (testes usam 0). */
  retryMs?: number;
  /** URL pública e temporária de um arquivo ("media/..." do kit, "live/..." da conversa). */
  publicUrl(path: string): string;
  /** Conteúdo do arquivo, para anexar no chat do Bitrix. null = não encontrado. */
  readFile?(path: string): Promise<{ data: Buffer; mime: string } | null>;
}

const MIRROR_FLUSH_MS = 5000;
const mirrors = new Map<string, { lines: string[]; timer: NodeJS.Timeout | null }>();

function mirror(s: Session, bx: Bitrix, line: string) {
  const leadId = s.live?.leadId;
  if (!leadId) return;
  const m = mirrors.get(s.id) ?? { lines: [], timer: null };
  mirrors.set(s.id, m);
  m.lines.push(line);
  if (m.timer) clearTimeout(m.timer);
  m.timer = setTimeout(() => {
    const text = `💬 IA no WhatsApp:\n\n${m.lines.join('\n\n')}`;
    mirrors.delete(s.id);
    bx.comment(leadId, text).catch((e) => console.error(`timeline do lead ${leadId}`, e.message));
  }, MIRROR_FLUSH_MS);
}

const FF_TYPE: Record<MediaItem['type'], 'image' | 'video' | 'audio' | 'document'> = { image: 'image', video: 'video', audio: 'audio', document: 'document' };

/** Contexto do turno para a conversa real: base (registro na Session) + envio/CRM de verdade. */
export function buildLiveContext(
  s: Session, agent: Agent, base: TurnContext, cfg: IntegrationConfig, { ff, bx }: LiveClients, deps: LiveContextDeps,
): TurnContext {
  const to = s.phone;
  const leadId = s.live?.leadId ?? null;
  const say = (line: string) => { if (cfg.mirror_to_timeline) mirror(s, bx, line); };
  const crmSafe = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) {
      await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Bitrix (${what}): ${(e as Error).message.slice(0, 200)}` });
    }
  };

  const notify = async (text: string) => {
    if (leadId && cfg.notify_responsible) await crmSafe('avisar responsável', () => bx.notifyResponsible(leadId, text));
  };
  // passou para a equipe: um aviso só (a mudança de etapa que vem junto não avisa de novo)
  let handedOff = false;

  /**
   * send_via 'bitrix': envia pelo chat do Canal Aberto (fica no "Abrir conversa"). true = saiu pelo chat;
   * false = quem chama manda pela API. Sem API key não há reserva: tenta mais uma vez e lança (a IA sai e a equipe assume).
   */
  const viaChat = async (send: (id: string) => Promise<boolean>): Promise<boolean> => {
    if (cfg.send_via !== 'bitrix' || !leadId) {
      if (!ff) throw new Error('Sem API key do Fale Fácil: envie pelo chat do Bitrix ou salve a chave.');
      return false;
    }
    for (let attempt = 0; ; attempt++) {
      let why = 'Lead sem chat ativo no Bitrix';
      let retry = true;
      try {
        if (await send(leadId)) return true;
      } catch (e) {
        why = `Bitrix (enviar no chat): ${(e as Error).message.slice(0, 200)}`;
        retry = e instanceof BitrixError; // recusada pelo Bitrix = não saiu; queda de rede pode ter saído (não repete)
      }
      if (ff) {
        await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ ${why}. Enviada pela API do Fale Fácil.` });
        return false;
      }
      if (!retry || attempt > 0) throw new Error(`${why}. Mensagem não enviada (sem API key do Fale Fácil de reserva).`);
      await new Promise((r) => setTimeout(r, deps.retryMs ?? 3000));
    }
  };

  const channel: ChannelPort = {
    async sendText(text) {
      const inChat = await viaChat((id) => bx.sendToChat(id, text));
      if (!inChat) await ff!.sendText(to, text);
      await base.channel.sendText(text);
      if (!inChat) say(text);
    },
    async sendMedia(item) {
      const kind = item.video_note ? 'video' : FF_TYPE[item.type];
      const caption = item.video_note ? null : item.caption ?? null;
      const inChat = await viaChat(async (id) => {
        const f = await deps.readFile?.(item.path);
        if (!f) throw new Error(`arquivo não encontrado: ${item.path}`);
        return bx.sendFileToChat(id, { name: item.path.split('?')[0].split('/').pop() || 'arquivo', data: f.data }, caption);
      });
      if (!inChat) await ff!.sendMedia(to, kind, deps.publicUrl(item.path), caption);
      await base.channel.sendMedia(item);
      if (!inChat) say(`[${item.type === 'audio' ? 'Áudio' : item.type === 'video' ? 'Vídeo' : 'Arquivo'}${item.transcript ? `: "${item.transcript}"` : ''}]`);
    },
    // a API do Fale Fácil não tem reação: só registra
    async sendReaction(toMsg, emoji) { await base.channel.sendReaction(toMsg, emoji); },
    async postInternalNote(text) {
      await base.channel.postInternalNote(text);
      if (leadId) await crmSafe('nota', () => bx.comment(leadId, text));
    },
    async setTyping(on, mode) { await base.channel.setTyping?.(on, mode); },
    // template só sai pela API: sem chave, quem chama vê que o canal não tem template
    sendTemplate: ff ? async (tpl: WhatsAppTemplate, known) => {
      const header = tpl.header ? { type: tpl.header.type, url: tpl.header.url || (tpl.header.path ? deps.publicUrl(tpl.header.path) : '') } : null;
      await ff.sendTemplate(to, tpl.name, tpl.lang || 'pt_BR', templateParams(tpl, known), header?.url ? header : null);
      const text = templateHistoryText(tpl, known);
      await base.channel.sendText(text);
      say(`📨 Template "${tpl.name}":\n${text}`);
    } : undefined,
    async canSendFreeText() { return windowOpen(lastInboundAt(s)); },
  };

  const stageName = (id: string) => agent.crm?.stages.find((x) => x.id === id)?.name ?? id;
  const labelNames = (ids: string[]) => ids.map((id) => agent.crm?.labels.find((l) => l.id === id)?.name ?? id).join(', ');

  /** Equipe já falou com o lead no chat do Bitrix: a IA sai da conversa (não disputa com o SDR). */
  const humanTookOver = async (lead: Record<string, any>): Promise<boolean> => {
    // IA escreve no chat do Bitrix como usuário do webhook: não dá para separar IA de humano. Trava só pela etapa.
    if (cfg.send_via === 'bitrix') return false;
    let who: string | null = null;
    try {
      who = await bx.humanInChat(leadId!, new Date(Date.parse(lead.DATE_CREATE) || 0));
    } catch (e) {
      // sem permissão de chat no webhook: não trava a IA, só avisa
      await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Bitrix (ler chat do Canal Aberto): ${(e as Error).message.slice(0, 200)}` });
      return false;
    }
    if (!who) return false;
    await base.store.saveState({ status: 'handed_off', handoffReason: 'human_takeover' });
    await base.pipeline.emitEvent({ kind: 'info', message: `⏸️ IA pausada: ${who} já está conversando com o lead.` });
    await crmSafe('nota', () => bx.comment(leadId!, `⏸️ IA pausada: ${who} já mandou mensagem para este lead no WhatsApp. A IA não responde mais nesta conversa.`));
    return true;
  };

  const pipeline: PipelinePort = {
    async isInOnboarding() {
      if (!cfg.enabled || s.state.status !== 'active') return false;
      if (!cfg.active_stages.length || !leadId) return !!leadId;
      try {
        const lead = await bx.getLead(leadId);
        if (!lead || !cfg.active_stages.includes(String(lead.STATUS_ID))) return false;
        return !(await humanTookOver(lead));
      } catch (e) {
        await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Bitrix (etapa do lead): ${(e as Error).message.slice(0, 200)}` });
        return false; // na dúvida não responde
      }
    },
    async moveToHandoff(note) {
      await base.pipeline.moveToHandoff(note);
      const h = cfg.handoff;
      if (leadId && h.assign_user_id) await crmSafe('responsável', () => bx.updateLead(leadId, { ASSIGNED_BY_ID: h.assign_user_id }));
      handedOff = true;
      await notify(`🔔 A IA passou este lead para você. Continue o atendimento.${note ? `\n${note.slice(0, 500)}` : ''}`);
      if (h.transfer_id && ff) {
        try { await ff.transferChat(to, h.transfer_id, h.transfer_type); } catch (e) {
          await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Fale Fácil (transferir chat): ${(e as Error).message.slice(0, 200)}` });
        }
      }
    },
    async moveToLost(note, lostReasonId) { await base.pipeline.moveToLost(note, lostReasonId); },
    async attachLabel(id) { await base.pipeline.attachLabel(id); },
    async emitEvent(event) { await base.pipeline.emitEvent(event); },
    async moveToStage(stageId, note) {
      const crmStage = cfg.stage_map[stageId];
      await base.pipeline.moveToStage?.(stageId, note);
      if (!leadId) return;
      if (!crmStage) {
        await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Etapa "${stageName(stageId)}" sem etapa do Bitrix no mapa (aba Fale Fácil + Bitrix).` });
        return;
      }
      await bx.updateLead(leadId, { STATUS_ID: crmStage });
      await crmSafe('nota', () => bx.comment(leadId, `📌 IA moveu o card para "${stageName(stageId)}"${note ? `\n${note}` : ''}`));
      if (!handedOff) await notify(`📌 A IA moveu o card para "${stageName(stageId)}".`);
    },
    async addLabels(ids) {
      await base.pipeline.addLabels?.(ids);
      if (leadId && ids.length) await crmSafe('etiquetas', () => bx.comment(leadId, `🏷️ IA: ${labelNames(ids)}`));
    },
    async removeLabels(ids) { await base.pipeline.removeLabels?.(ids); },
  };

  // dado coletado/corrigido na conversa → campo do lead (só os marcados "gravar no CRM")
  const back = cfg.field_map.filter((m) => m.write_back && m.crm_field && m.key);
  const store: ConversationStore = !back.length || !leadId ? base.store : {
    ...base.store,
    async saveKnownFields(next) {
      const prev = await base.store.getKnownFields();
      await base.store.saveKnownFields(next);
      const changed = back.filter((m) => next[m.key] != null && String(next[m.key]) !== String(prev[m.key] ?? ''));
      if (!changed.length) return;
      await crmSafe('campos', async () => {
        const fields = await bx.fields();
        const patch: Record<string, unknown> = {};
        for (const m of changed) {
          const v = toBitrixValue(next[m.key], fields.find((f) => f.code === m.crm_field));
          if (v != null) patch[m.crm_field] = v;
        }
        if (Object.keys(patch).length) await bx.updateLead(leadId, patch);
      });
    },
  };

  return { ...base, store, channel, pipeline };
}
