/** Os nomes do que as versões citam: arquivado volta, outra empresa nunca, e falha não derruba a tela. */
import { describe, expect, it } from "vitest";

import { itensCitadosPelasVersoes } from "@/app/app/ai/agents/[id]/_itens-citados";

const ORG = "org-1";
type Linha = Record<string, unknown>;

function banco(tabelas: Record<string, Linha[]>, quebrada?: string) {
  const consultas: string[] = [];
  const client = {
    from(tabela: string) {
      consultas.push(tabela);
      let org: unknown;
      const q = {
        select: () => q,
        eq(c: string, v: unknown) { if (c === "organization_id") org = v; return q; },
        async in(_c: string, ids: string[]) {
          if (tabela === quebrada) return { data: null, error: { message: "fora do ar" } };
          return {
            data: (tabelas[tabela] ?? []).filter((l) => l.organization_id === org && ids.includes(l.id as string)),
            error: null,
          };
        },
      };
      return q;
    },
  };
  return { client: client as never, consultas };
}

const VIVOS = {
  funis: [{ id: "f-vivo", name: "Vendas" }],
  materiais: [],
  canais: [{ id: "c-vivo", display_name: "Recepção" }],
  credenciais: [{ id: "k1", label: "Minha chave" }],
};
const TABELAS = {
  crm_pipelines: [
    { id: "f-arq", organization_id: ORG, name: "Funil antigo" },
    { id: "f-alheio", organization_id: "org-2", name: "Segredo de outra empresa" },
  ],
  ai_knowledge_sources: [{ id: "m-arq", organization_id: ORG, name: "Tabela 2025" }],
  followup_flow_pointers: [{ id: "fx", organization_id: ORG, name: "Retorno" }],
  channel_sessions: [],
};

describe("itensCitadosPelasVersoes", () => {
  it("nomeia o arquivado de qualquer versão e só devolve ao editor o que a base marca", async () => {
    const b = banco(TABELAS);
    const base = { pipeline_ids: ["f-vivo"], knowledge_source_ids: ["m-arq"], channel_session_id: "c-vivo" };
    const noAr = {
      ...base,
      trigger_config: { filters: { exclude_pipeline_ids: ["f-arq"] } },
      followup: { flow_pointer_ids: ["fx"] },
    };
    const r = await itensCitadosPelasVersoes(b.client, ORG, base, [base, noAr], VIVOS);
    expect(r.itens.leituraFalhou).toBe(false);
    expect(r.itens.nomes).toMatchObject({
      "f-vivo": { nome: "Vendas" },
      "f-arq": { nome: "Funil antigo", arquivado: true },
      "m-arq": { nome: "Tabela 2025", arquivado: true },
      fx: { nome: "Retorno" },
      k1: { nome: "Minha chave" },
    });
    expect(r.funisArquivadosMarcados).toEqual([]);
    expect(r.materiaisArquivadosMarcados.map((m) => m.id)).toEqual(["m-arq"]);
  });

  it("nunca traz o nome de um item de outra empresa", async () => {
    const r = await itensCitadosPelasVersoes(banco(TABELAS).client, ORG, { pipeline_ids: ["f-alheio"] }, [], VIVOS);
    expect(JSON.stringify(r)).not.toContain("Segredo");
  });

  it("leitura que falha não lança: marca a falha e segue com o resto", async () => {
    const versao = { pipeline_ids: ["f-arq"], knowledge_source_ids: ["m-arq"] };
    const r = await itensCitadosPelasVersoes(banco(TABELAS, "crm_pipelines").client, ORG, versao, [versao], VIVOS);
    expect(r.itens.leituraFalhou).toBe(true);
    expect(r.itens.nomes["m-arq"]).toBeDefined();
    expect(r.itens.nomes["f-arq"]).toBeUndefined();
  });

  it("sem nada faltando, não vai ao banco", async () => {
    const b = banco(TABELAS);
    await itensCitadosPelasVersoes(b.client, ORG, { pipeline_ids: ["f-vivo"], channel_session_id: "c-vivo" }, [], VIVOS);
    expect(b.consultas).toEqual([]);
  });
});
