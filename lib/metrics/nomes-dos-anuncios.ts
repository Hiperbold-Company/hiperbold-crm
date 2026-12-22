/**
 * O NOME DO ANÚNCIO na tabela "vendas por anúncio" (Métricas, aba Origens).
 *
 * A mensagem que abriu o negócio traz o id do anúncio e o TÍTULO da peça ("Fale conosco"),
 * que se repete entre anúncios. O nome que a pessoa deu na plataforma está em
 * `ad_hierarchy_cache`, preenchido quando alguém abre a ficha. Aqui só se LÊ esse cache:
 * perguntar à plataforma por até 50 anúncios a cada abertura de Métricas gastaria a cota.
 *
 * O cache é server-only (sem policy), então a leitura é do admin client e o filtro de
 * organização é obrigatório: a org vem da sessão, nunca do pedido. Leitura auxiliar: falhou,
 * a tabela sai com o título e o id que o banco já trouxe.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { LinhaDeAnuncio } from "@/hooks/metrics/useDesempenho";
import { logger } from "@/lib/logger";

/** O id do anúncio na Meta: só dígitos. É também o que `utm_content={{ad.id}}` grava. */
const PARECE_ID = /^\d{8,30}$/;

function idDaLinha(l: LinhaDeAnuncio): string | null {
  return l.anuncio_id ?? (l.chave && PARECE_ID.test(l.chave) ? l.chave : null);
}

export async function comNomesDosAnuncios(
  admin: SupabaseClient,
  organizationId: string,
  linhas: LinhaDeAnuncio[],
): Promise<LinhaDeAnuncio[]> {
  const ids = [...new Set(linhas.map(idDaLinha).filter((x): x is string => x !== null))];
  if (ids.length === 0) return linhas;
  const { data, error } = await admin
    .from("ad_hierarchy_cache")
    .select("ad_id, ad_name, campaign_name")
    .eq("organization_id", organizationId)
    .eq("platform", "meta_ads")
    .in("ad_id", ids);
  if (error) {
    logger.warn("[metrics.origens] nomes dos anúncios não lidos", { detail: error.message.slice(0, 120) });
    return linhas;
  }
  const porId = new Map(
    ((data ?? []) as Array<{ ad_id: string; ad_name: string | null; campaign_name: string | null }>).map((x) => [
      x.ad_id,
      x,
    ]),
  );
  return linhas.map((l) => {
    const achado = porId.get(idDaLinha(l) ?? "");
    if (!achado) return l;
    return { ...l, nome: achado.ad_name ?? l.nome, campanha: achado.campaign_name ?? l.campanha };
  });
}
