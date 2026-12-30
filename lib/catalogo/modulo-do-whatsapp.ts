/**
 * O CATÁLOGO DO WHATSAPP está valendo para ESTA empresa? Módulo de TABELA (ADR-0002, migration
 * 1320), com a mesma régua do feed (`lib/catalogo/modulo-do-feed.ts`): instalado e ativo na
 * instância, e a empresa operante. Lê o banco a cada chamada e falha fechado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante } from "@/lib/organizacao/operante";

export async function catalogoDoWhatsAppInstalado(db: SupabaseClient): Promise<boolean> {
  try {
    return await moduloLigado(db, "catalogo_do_whatsapp");
  } catch {
    return false;
  }
}

export async function catalogoDoWhatsAppLigado(db: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    if (!(await catalogoDoWhatsAppInstalado(db))) return false;
    const { data, error } = await db.from("organizations").select("status").eq("id", orgId).maybeSingle();
    return !error && ehOperante(data?.status);
  } catch {
    return false;
  }
}
