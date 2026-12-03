/**
 * A TAG DE CONTATO NOVO NA FICHA QUE NASCE FORA DO BANCO (porte da 1.132.0 do
 * oficial, #5558).
 *
 * Quase toda ficha nasce em `fn_upsert_wa_contact`, que lê
 * `organizations.settings.crm.tag_de_contato_novo` no próprio INSERT (migration
 * 1086). O Instagram e o Messenger do fork não passam por ela: a ficha nasce em
 * `upsertSocialContact` (lib/channels/zernio/ingest.ts), por INSERT direto. Este
 * leitor dá a esse caminho a MESMA resposta do banco (`tagDeContatoNovoDaOrg`,
 * a régua de `normalizarTag`).
 *
 * FALHA ABERTA: erro de leitura vira "sem tag". A tag é marcação de triagem; não
 * pode custar a mensagem do cliente.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { tagDeContatoNovoDaOrg } from "@/lib/schemas/settings";

export async function lerTagDeContatoNovo(
  db: SupabaseClient,
  organizationId: string,
): Promise<string | null> {
  const { data, error } = await db
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  if (error) {
    logger.warn("[tag-de-contato-novo] leitura da opção falhou; a ficha nasce sem tag", {
      organization_id: organizationId,
      code: error.code,
    });
    return null;
  }
  return tagDeContatoNovoDaOrg((data as { settings?: unknown } | null)?.settings);
}
