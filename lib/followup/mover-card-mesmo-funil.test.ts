import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseReactivityClient } from "./reactivity";

/**
 * "Mover o card ao responder" só move dentro do MESMO funil da etapa que armou o fluxo: para outro
 * funil seria transferência, que a opção não promete. Dublê só do PostgREST (`from`), que devolve as
 * etapas pedidas e registra quais tabelas foram consultadas.
 */
function adminCom(etapas: Array<{ id: string; pipeline_id: string; is_archived?: boolean; is_won?: boolean; is_lost?: boolean }>) {
  const tabelas: string[] = [];
  const admin = {
    from(tabela: string) {
      tabelas.push(tabela);
      const resultado = tabela === "crm_stages" ? { data: etapas, error: null } : { data: null, error: null };
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        in: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => resultado,
        then: (ok: (v: unknown) => unknown) => Promise.resolve(resultado).then(ok),
      };
      return q;
    },
  };
  return { admin: admin as unknown as SupabaseClient, tabelas };
}

const ENTRADA = {
  organization_id: "org",
  enrollment_id: "enr",
  contact_id: "c",
  etapa_de_origem: "origem",
  etapa_de_destino: "destino",
};

describe("moverCardAoResponder — o adaptador", () => {
  it("etapa de destino em OUTRO funil é recusada sem procurar o card", async () => {
    const { admin, tabelas } = adminCom([
      { id: "origem", pipeline_id: "f1" },
      { id: "destino", pipeline_id: "f2" },
    ]);
    const r = await createSupabaseReactivityClient(admin).moverCardAoResponder!(ENTRADA);
    expect(r).toEqual({ ok: false, motivo: "recusado", erro: "etapa_de_outro_funil" });
    expect(tabelas).not.toContain("crm_leads");
  });

  it("etapa de destino apagada (ou de outra organização) é recusada", async () => {
    const { admin } = adminCom([{ id: "origem", pipeline_id: "f1" }]);
    const r = await createSupabaseReactivityClient(admin).moverCardAoResponder!(ENTRADA);
    expect(r).toEqual({ ok: false, motivo: "recusado", erro: "etapa_destino_inexistente" });
  });

  it("mesmo funil sem card aberto na etapa do gatilho: não abre card, devolve o motivo", async () => {
    const { admin, tabelas } = adminCom([
      { id: "origem", pipeline_id: "f1" },
      { id: "destino", pipeline_id: "f1" },
    ]);
    const r = await createSupabaseReactivityClient(admin).moverCardAoResponder!(ENTRADA);
    expect(r).toEqual({ ok: false, motivo: "sem_negocio_na_etapa" });
    expect(tabelas).toContain("crm_leads");
  });

  it.each([
    ["arquivada", { is_archived: true }, "etapa_destino_arquivada"],
    ["de ganho", { is_won: true }, "etapa_destino_de_ganho"],
    ["de perda", { is_lost: true }, "etapa_destino_de_perda"],
  ])("destino %s é recusado SEM procurar o card (a trilha grava o motivo)", async (_nome, marca, erro) => {
    const { admin, tabelas } = adminCom([
      { id: "origem", pipeline_id: "f1" },
      { id: "destino", pipeline_id: "f1", ...marca },
    ]);
    const r = await createSupabaseReactivityClient(admin).moverCardAoResponder!(ENTRADA);
    expect(r).toEqual({ ok: false, motivo: "recusado", erro });
    expect(tabelas).not.toContain("crm_leads");
  });
});
