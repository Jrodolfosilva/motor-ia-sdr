// Conversa REAL pelo Sendgreen (WhatsApp oficial ou Evolution, inbox e kanban ficam lá). Mesmo papel de
// live.ts (Fale Fácil + Bitrix): reaproveita a Session como registro e troca só as pontas. O motor (engine/)
// não sabe disso. A etapa do card e a pausa da automação vêm do contato no Sendgreen.
import type { Session } from '../adapters/simulator';
import type { Agent, ChannelPort, ConversationStore, MediaItem, PipelinePort, TurnContext } from '../engine/types';
import { windowOpen } from '../engine/templates';
import { lastInboundAt, type LiveContextDeps } from './live';
import type { Sendgreen, SendgreenContact, SendgreenMediaType } from './sendgreen';
import type { IntegrationConfig } from './types';

/** Contato do Sendgreen → dados conhecidos do atendimento (nome + campos personalizados mapeados). */
export function sendgreenKnownFields(contact: SendgreenContact | null | undefined, cfg: IntegrationConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!contact) return out;
  if (contact.name && contact.name.replace(/\D/g, '') !== contact.phone.replace(/\D/g, '')) out.nome = contact.name;
  const custom = contact.custom_fields ?? {};
  for (const m of cfg.field_map) {
    if (!m.crm_field || !m.key) continue;
    const v = custom[m.crm_field];
    if (v != null && String(v).trim() !== '') out[m.key] = String(v).trim();
  }
  return out;
}

/** O card está numa etapa em que a IA atende? (etapa ativa, ou contato novo na etapa de entrada) */
export function inAiStage(contact: SendgreenContact | null | undefined, cfg: IntegrationConfig): boolean {
  if (!contact) return false;
  if (!cfg.active_stages.length && !cfg.entry_stages.length) return true;
  const stage = contact.kanban_stage ? String(contact.kanban_stage.id) : null;
  if (!stage) return false;
  if (cfg.active_stages.includes(stage)) return true;
  return cfg.entry_stages.includes(stage) && cfg.entry_min_contact_id != null && contact.id != null && contact.id > cfg.entry_min_contact_id;
}

const SG_TYPE: Record<MediaItem['type'], SendgreenMediaType> = { image: 'image', video: 'video', audio: 'audio', document: 'document' };

/** Contexto do turno para a conversa real pelo Sendgreen. */
export function buildSendgreenContext(
  s: Session, agent: Agent, base: TurnContext, cfg: IntegrationConfig, sg: Sendgreen, deps: LiveContextDeps,
): TurnContext {
  const to = s.phone;
  const safe = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) {
      await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Sendgreen (${what}): ${(e as Error).message.slice(0, 200)}` });
    }
  };
  // a etapa é lida várias vezes por mensagem (runtime, intake, turno): uma consulta por contexto
  let contact: Promise<SendgreenContact | null> | null = null;
  const lookup = () => (contact ??= sg.lookup(to));

  const channel: ChannelPort = {
    async sendText(text) {
      if (s.live?.humanTookOver) return; // a equipe assumiu no meio do turno
      await sg.sendText(to, text);
      await base.channel.sendText(text);
    },
    async sendMedia(item) {
      if (s.live?.humanTookOver) return;
      await sg.sendMedia(to, item.video_note ? 'video' : SG_TYPE[item.type], deps.publicUrl(item.path), { caption: item.video_note ? null : item.caption ?? null });
      await base.channel.sendMedia(item);
    },
    // a API v1 ainda não tem reação: só registra
    async sendReaction(toMsg, emoji) { await base.channel.sendReaction(toMsg, emoji); },
    async postInternalNote(text) {
      await base.channel.postInternalNote(text);
      await safe('nota', () => sg.note(to, text));
    },
    async setTyping(on, mode) {
      await base.channel.setTyping?.(on, mode);
      if (on && !s.live?.humanTookOver) await sg.presence(to, mode === 'recording' ? 'recording' : 'composing', 6).catch(() => {});
    },
    async sendTemplate(tpl) {
      // a API v1 do Sendgreen ainda não envia template por este canal: fica registrado e a equipe decide
      await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Template "${tpl.name}" não enviado: o canal Sendgreen ainda não envia template pelo motor.` });
    },
    async canSendFreeText() {
      // API oficial: só texto livre na janela de 24h. Evolution: sempre.
      return s.live?.provider === 'meta' ? windowOpen(lastInboundAt(s)) : true;
    },
  };

  const pipeline: PipelinePort = {
    async isInOnboarding() {
      if (!cfg.enabled || s.state.status !== 'active' || s.live?.humanTookOver) return false;
      let c: SendgreenContact | null;
      try {
        c = await lookup();
      } catch (e) {
        await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Sendgreen (etapa do contato): ${(e as Error).message.slice(0, 200)}` });
        return false; // na dúvida não responde
      }
      if (!c || s.live?.humanTookOver) return false;
      // automação pausada no Sendgreen = alguém da equipe assumiu
      if (c.automation_paused) return false;
      return inAiStage(c, cfg);
    },
    async moveToHandoff(note) { await base.pipeline.moveToHandoff(note); },
    async moveToLost(note, lostReasonId) { await base.pipeline.moveToLost(note, lostReasonId); },
    async attachLabel(id) {
      await base.pipeline.attachLabel(id);
      await safe('etiqueta', () => sg.labels(to, [id], []));
    },
    async emitEvent(event) { await base.pipeline.emitEvent(event); },
    async moveToStage(stageId, note) {
      await base.pipeline.moveToStage?.(stageId, note);
      const target = Number(cfg.stage_map[stageId]);
      if (!target) {
        const name = agent.crm?.stages.find((x) => x.id === stageId)?.name ?? stageId;
        await base.pipeline.emitEvent({ kind: 'info', message: `⚠️ Etapa "${name}" sem etapa do Sendgreen no mapa (aba de integração).` });
        return;
      }
      await safe('mover card', () => sg.moveStage(to, target, note || null));
    },
    async addLabels(ids) {
      await base.pipeline.addLabels?.(ids);
      const mapped = ids.map((id) => Number(cfg.label_map[id])).filter(Boolean);
      if (mapped.length) await safe('etiquetas', () => sg.labels(to, mapped, []));
    },
    async removeLabels(ids) {
      await base.pipeline.removeLabels?.(ids);
      const mapped = ids.map((id) => Number(cfg.label_map[id])).filter(Boolean);
      if (mapped.length) await safe('etiquetas', () => sg.labels(to, [], mapped));
    },
  };

  const store: ConversationStore = base.store;
  return { ...base, store, channel, pipeline };
}
