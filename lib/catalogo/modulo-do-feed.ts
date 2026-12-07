/**
 * O CATÁLOGO POR FEED está valendo para ESTA empresa?
 *
 * `catalogo_por_feed` é módulo de TABELA (ADR-0002, migration 1140): a instância o instala em
 * `/admin/modulos` (`fn_modulo_instalar` → `fn_catalogo_por_feed_provisionar`) e pode desligá-lo
 * sem perder dados (estado `desligado`, migration 1016). `moduloLigado` só responde `true` com
 * `modulos_instalados.estado = 'ativo'` e lê o banco a cada chamada.
 *
 * Por EMPRESA, o fork não tem a camada `organization_modules` do oficial (#3868/#4871). O que a
 * empresa decide aqui é a própria fonte (`catalog_feed_sources.ativo`); o que a plataforma decide
 * é se a empresa está OPERANTE — suspensa, arquivada ou redigida não publica pela tela nem é
 * buscada pelo cron (a régua de `lib/organizacao/operante.ts`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante } from "@/lib/organizacao/operante";

/** A instância tem o módulo instalado e ativo. Nunca lança: falha fecha. */
export async function catalogoPorFeedInstalado(db: SupabaseClient): Promise<boolean> {
  try {
    return await moduloLigado(db, "catalogo_por_feed");
  } catch {
    return false;
  }
}

/** Instalado na instância E a empresa operante. Sem memo; nunca lança: falha fecha. */
export async function catalogoPorFeedLigado(db: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    if (!(await catalogoPorFeedInstalado(db))) return false;
    const { data, error } = await db.from("organizations").select("status").eq("id", orgId).maybeSingle();
    return !error && ehOperante(data?.status);
  } catch {
    return false;
  }
}
