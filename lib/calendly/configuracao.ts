/**
 * A configuração da integração com o Calendly — o que mora em
 * `tenant_integrations.store_metadata` da linha `provider = 'calendly'`.
 *
 * O token e a chave de assinatura NÃO moram aqui: ficam cifrados em
 * `oauth_access_token_encrypted` e `webhook_secret_encrypted`.
 */
import { z } from "zod";

export const PROVEDOR_CALENDLY = "calendly";

export const configuracaoDoCalendlySchema = z.object({
  calendly_user_uri: z.string().min(1),
  calendly_org_uri: z.string().min(1),
  calendly_email: z.string().nullable().default(null),
  webhook_uri: z.string().nullable().default(null),
  /** O tipo de reunião do CRM que as reuniões do Calendly usam. */
  event_type_id: z.string().uuid(),
  /** Quem atende quando o anfitrião do Calendly não é alguém da empresa. */
  owner_user_id: z.string().uuid(),
  etapa_ao_agendar_id: z.string().uuid().nullable().default(null),
  etapa_ao_cancelar_id: z.string().uuid().nullable().default(null),
  /** Quantas reuniões futuras a importação trouxe na conexão. */
  importadas: z.number().int().nonnegative().default(0),
});

export type ConfiguracaoDoCalendly = z.infer<typeof configuracaoDoCalendlySchema>;

export function lerConfiguracaoDoCalendly(v: unknown): ConfiguracaoDoCalendly | null {
  const r = configuracaoDoCalendlySchema.safeParse(v);
  return r.success ? r.data : null;
}

/**
 * O RECURSO OPCIONAL DA EMPRESA: `organizations.settings.calendly.enabled`.
 * Desligado por padrão. Só o booleano `true` liga.
 */
export function calendlyLigadoNaEmpresa(settings: unknown): boolean {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  const c = (settings as Record<string, unknown>).calendly;
  if (!c || typeof c !== "object" || Array.isArray(c)) return false;
  return (c as Record<string, unknown>).enabled === true;
}
