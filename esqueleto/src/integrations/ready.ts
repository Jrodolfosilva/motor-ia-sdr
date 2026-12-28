// O que falta para ligar o atendimento real de um agente (botão liga/desliga da lista do painel).
import { integrationOf, type IntegrationSecrets } from './types';

/** Itens que faltam, em português. Vazio = pode ligar. */
export function missingToEnable(raw: Record<string, any>, sec: IntegrationSecrets): string[] {
  const cfg = integrationOf(raw);
  if (!cfg) return ['escolher o canal em Integrações'];
  const missing: string[] = [];
  if (cfg.channel === 'sendgreen') {
    if (!sec.sendgreen_api_url) missing.push('URL da API do Sendgreen');
    if (!sec.sendgreen_api_key) missing.push('chave da API do Sendgreen');
    if (!sec.sendgreen_signing_secret) missing.push('segredo de assinatura do Sendgreen');
    if (!cfg.sendgreen_account_id) missing.push('ID da conta WhatsApp do Sendgreen');
    return missing;
  }
  if (!sec.bitrix_webhook_url) missing.push('webhook do Bitrix');
  if (!sec.falefacil_api_key && cfg.send_via !== 'bitrix') missing.push('API key do Fale Fácil');
  // sem a etapa da IA no mapa, a lead responde o template e a IA fica calada
  const stages: { id: string }[] = raw.agent?.crm?.stages ?? [];
  if (stages.some((s) => s.id === 'ia_atendimento') && !cfg.stage_map.ia_atendimento) missing.push('etapa "Atendimento IA" no mapa do Bitrix');
  return missing;
}
