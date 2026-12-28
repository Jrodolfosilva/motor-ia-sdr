// Notificações no celular (Web Push). `push_subs`: um documento por aparelho que ligou os avisos.
// `settings` guarda o par de chaves do servidor (VAPID), criado sozinho na primeira vez: trocar as
// chaves desliga os avisos de todos os aparelhos.
import { Schema, model } from 'mongoose';

export interface PushSubDoc {
  _id: string; // hash do endpoint
  userId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** Endereço do painel nesse aparelho (identifica o servidor para o serviço de push). */
  origin: string;
  createdAt: Date;
  updatedAt: Date;
}
const PushSubSchema = new Schema<PushSubDoc>({
  _id: { type: String, required: true },
  userId: { type: String, required: true, index: true },
  endpoint: { type: String, required: true },
  keys: { p256dh: { type: String, required: true }, auth: { type: String, required: true } },
  origin: { type: String, default: '' },
}, { timestamps: true, versionKey: false });
export const PushSubModel = model<PushSubDoc>('PushSub', PushSubSchema, 'push_subs');

export interface SettingDoc { _id: string; value: Record<string, any> }
const SettingSchema = new Schema<SettingDoc>({ _id: { type: String, required: true }, value: { type: Schema.Types.Mixed, required: true } }, { versionKey: false });
export const SettingModel = model<SettingDoc>('Setting', SettingSchema, 'settings');
