/**
 * PESQUISAR A EMPRESA PELO NOME — o provedor da Prospecção que a organização
 * configurou (Apify, Scavio ou o engine local), com a CHAVE DELA (`prospecting_settings`,
 * cifrada). Quem paga a busca é a empresa, na conta dela.
 *
 * O contrato do provedor é assíncrono (iniciar → consultar → ler). Aqui a busca
 * é de UM resultado e tem prazo: consulta em laço até `prazo` e nunca reinicia
 * (`startSearch` é pago). Prazo estourado = sem resultado, e quem chama decide.
 */
import type pg from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";

import { idiomaDaOrganizacao } from "@/lib/prospecting/idioma";
import { provedorDaOrganizacao, provedorExigeCredencialDaOrganizacao } from "@/lib/prospecting/provedor";
import { normalizeProspect, type Prospect } from "@/lib/prospecting/schema";
import { credential } from "@/lib/prospecting/store";

import { nomeCasa } from "./regras";

export interface EmpresaAchada {
  prospect: Prospect;
  provedor: string;
}

export interface BuscadorDeEmpresa {
  temChave: boolean;
  buscar: (empresa: string, local: string, prazo: number) => Promise<EmpresaAchada | null>;
}

/** Fonte mínima de settings para o despacho do provedor, sem consulta a mais. */
function fonteDeSettings(settings: unknown) {
  return { query: async () => ({ rows: [{ settings }] }) };
}

function nomeDoProvedor(settings: unknown): string {
  const p = (settings as { prospecting?: { provider?: unknown } } | null)?.prospecting?.provider;
  return typeof p === "string" && p.trim() ? p.trim().slice(0, 40) : "apify";
}

/**
 * A organização tem como pesquisar? `local-http` não precisa de chave da
 * organização; os outros, de uma linha em `prospecting_settings`. Provedor
 * desconhecido nas settings = não tem (falha fechada, sem exceção).
 */
export async function temChaveDoProvedor(
  admin: SupabaseClient,
  org: string,
  settings: unknown,
): Promise<boolean> {
  try {
    const exige = await provedorExigeCredencialDaOrganizacao(fonteDeSettings(settings), org);
    if (!exige) return true;
    const { data, error } = await admin
      .from("prospecting_settings")
      .select("organization_id")
      .eq("organization_id", org)
      .not("credential_encrypted", "is", null)
      .maybeSingle();
    return !error && !!data;
  } catch {
    return false;
  }
}

const ESPERA_ENTRE_CONSULTAS_MS = 2_000;

export async function buscadorDaProspeccao(
  pool: pg.Pool,
  admin: SupabaseClient,
  org: string,
  settings: unknown,
  deps: { dormir?: (ms: number) => Promise<void> } = {},
): Promise<BuscadorDeEmpresa> {
  const temChave = await temChaveDoProvedor(admin, org, settings);
  const dormir = deps.dormir ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return {
    temChave,
    buscar: async (empresa, local, prazo) => {
      if (!temChave) return null;
      const fonte = fonteDeSettings(settings);
      const provedor = await provedorDaOrganizacao(fonte, org);
      const chave = (await provedorExigeCredencialDaOrganizacao(fonte, org)) ? await credential(pool, admin, org) : "";
      const idioma = await idiomaDaOrganizacao(pool, org);
      let run = await provedor.startSearch(
        chave,
        {
          name: `Enriquecimento: ${empresa}`.slice(0, 120),
          niche: empresa,
          location: local,
          limit: 3,
          budget_usd: 0.5,
          enrich: false,
          avaliar_site: false,
          gerar_previa: false,
        },
        { idioma },
      );
      while (run.status !== "SUCCEEDED") {
        if (["FAILED", "ABORTED", "TIMED-OUT", "TIMED_OUT"].includes(run.status)) return null;
        if (Date.now() + ESPERA_ENTRE_CONSULTAS_MS >= prazo) return null;
        await dormir(ESPERA_ENTRE_CONSULTAS_MS);
        run = await provedor.readSearch(chave, run.id);
      }
      const itens = await provedor.readResults(chave, run.defaultDatasetId ?? run.id, 3);
      for (const item of itens) {
        const p = normalizeProspect(item);
        if (p && nomeCasa(empresa, p.name)) return { prospect: p, provedor: nomeDoProvedor(settings) };
      }
      return null;
    },
  };
}
