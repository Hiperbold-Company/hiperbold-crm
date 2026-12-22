/**
 * Os IDs de campanha do Google Ads e o que vale como "veio de anúncio do Google"
 * quando o navegador apagou o identificador do clique.
 *
 * Só as formas canônicas (`google_*`): apelidos como `campaign_id` ou `ad_id`
 * são também os da Meta e não podem virar origem Google.
 */
import { z } from "zod";

const id = z
  .string()
  .trim()
  .regex(/^[0-9]{1,30}$/);
const idDaContaGoogle = z
  .string()
  .trim()
  .regex(/^(?:[0-9]{10}|[0-9]{3}-[0-9]{3}-[0-9]{4})$/)
  .transform((v) => v.replaceAll("-", ""));

const FORMATOS = {
  google_campaign_id: id,
  google_adgroup_id: id,
  google_ad_id: id,
  google_customer_id: idDaContaGoogle,
} as const;

export type MetadadosGoogle = Partial<Record<keyof typeof FORMATOS, string>>;

export function normalizarMetadadosGoogle(carga: Record<string, unknown>): MetadadosGoogle {
  const resultado: MetadadosGoogle = {};
  for (const [chave, formato] of Object.entries(FORMATOS)) {
    const lido = formato.safeParse(carga[chave]);
    if (lido.success) resultado[chave as keyof typeof FORMATOS] = lido.data;
  }
  return resultado;
}

/**
 * Sinal EXPLÍCITO do sufixo da campanha: um ID de campanha, conjunto ou anúncio,
 * ou o par `utm_source=google` + `utm_medium=cpc`. A conta sozinha e o
 * `utm_source` sozinho não bastam (link orgânico usa o mesmo rótulo).
 */
export function ehOrigemGoogleSemClique(metadata: Record<string, unknown>): boolean {
  const ids = normalizarMetadadosGoogle(metadata);
  if (ids.google_campaign_id || ids.google_adgroup_id || ids.google_ad_id) return true;
  const texto = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  return texto(metadata.utm_source) === "google" && texto(metadata.utm_medium) === "cpc";
}
