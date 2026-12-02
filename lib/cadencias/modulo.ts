/**
 * Duas decisões: a instalação TER o módulo e ESTA empresa tê-lo ligado.
 *
 * `cadencias` é módulo de TABELA (ADR-0002): a instalação o instala em
 * `/admin/modulos` (`fn_modulo_instalar` → `fn_cadencias_provisionar`, migration
 * 1063) e pode desligá-lo sem perder dados (migration 1016, estado `desligado`).
 * `moduloLigado` só responde `true` com `modulos_instalados.estado = 'ativo'`, e
 * lê o banco a cada chamada (módulo de tabela não tem memo).
 *
 * O que a EMPRESA decide é a capacidade dela: `settings.cadencias.enabled`
 * (`fn_cadencias_configurar`), numa empresa operante. Nasce desligada; só o
 * booleano `true` liga. Desligada ali, o worker não envia e o pixel não conta
 * (as funções do banco conferem a mesma chave).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante } from "@/lib/organizacao/operante";

export function cadenciasHabilitadas(settings: unknown): boolean {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  const value = (settings as { cadencias?: unknown }).cadencias;
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { enabled?: unknown }).enabled === true
  );
}

/** Sem memo: desligar precisa impedir o próximo efeito do worker/pixel. Nunca lança. */
export async function cadenciasLigadas(db: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    if (!(await moduloLigado(db, "cadencias"))) return false;
    const { data, error } = await db
      .from("organizations")
      .select("settings, status")
      .eq("id", orgId)
      .maybeSingle();
    return !error && ehOperante(data?.status) && cadenciasHabilitadas(data?.settings);
  } catch {
    return false;
  }
}
