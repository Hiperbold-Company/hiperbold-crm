/**
 * `crm_propose_lead_fields_from_document` pelo AGENTE DE IA não devolve ao modelo o que ele não lê
 * ("A IA pode ler este campo", 1053):
 *  - campo RESTRITO responde como campo fora do funil (o mesmo motivo de uma chave desconhecida) e
 *    nenhuma proposta nasce para ele;
 *  - campo DESMARCADO não devolve o valor atual, e "criada", "igual ao atual" e "já existe" viram um
 *    desfecho só — senão a diferença entre eles diria ao modelo o valor gravado.
 *
 * Dublês só na fronteira: um banco em memória que aplica os filtros `eq` e o índice único parcial
 * da fila, e o gravador da auditoria. A régua (`proporCamposDoNegocio`), o filtro central e a
 * ferramenta são o código real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import { crmProposeLeadFieldsFromDocument } from "@/lib/mcp/tools/leads";

type Linha = Record<string, unknown>;

const ORG = "9a0b7e00-0000-4000-8000-000000000001";
const LEAD = "c2b0b7e0-0000-4000-8000-000000000003";
const FUNIL = "d3b0b7e0-0000-4000-8000-000000000004";

let tabelas: Record<string, Linha[]>;

beforeEach(() => {
  tabelas = {
    crm_leads: [
      {
        id: LEAD,
        organization_id: ORG,
        pipeline_id: FUNIL,
        contact_id: null,
        custom_fields: { localizador: "ABC123", faixa: "VALOR-GRAVADO", faixa2: "OUTRO-GRAVADO", segredo: "RESTRITO-GRAVADO" },
      },
    ],
    crm_pipelines: [
      {
        id: FUNIL,
        organization_id: ORG,
        settings: {
          fields: [
            { key: "localizador", label: "Localizador", type: "text" },
            { key: "faixa", label: "Faixa", type: "text" },
            { key: "faixa2", label: "Faixa 2", type: "text" },
            { key: "segredo", label: "Segredo", type: "text" },
          ],
        },
      },
    ],
    custom_field_definitions: [
      { organization_id: ORG, key: "localizador", publico: true, ia_pode_ler: true },
      { organization_id: ORG, key: "faixa", publico: true, ia_pode_ler: false },
      { organization_id: ORG, key: "faixa2", publico: true, ia_pode_ler: false },
      { organization_id: ORG, key: "segredo", publico: false, ia_pode_ler: true },
    ],
    organizations: [{ id: ORG, settings: {} }],
    lead_field_proposals: [],
  };
});

/** Banco em memória: `eq` filtra de verdade; o insert na fila respeita o índice único parcial. */
function banco(): SupabaseClient {
  const from = (tabela: string) => {
    let linhas = [...(tabelas[tabela] ?? [])];
    let inserir: Linha | null = null;
    const executar = () => {
      if (inserir) {
        const nova: Linha = { id: `p-${tabelas[tabela]!.length + 1}`, status: "pending", ...inserir };
        const fila = tabelas[tabela]!;
        if (fila.some((p) => p.lead_id === nova.lead_id && p.campo === nova.campo && p.status === "pending")) {
          return { data: null, error: { code: "23505", message: "dup" } };
        }
        fila.push(nova);
        return { data: [nova], error: null };
      }
      return { data: linhas, error: null };
    };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "in", "is", "neq", "order", "limit", "lt"]) q[m] = () => q;
    q.eq = (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q);
    q.insert = (l: Linha) => ((inserir = l), q);
    q.update = () => q;
    q.maybeSingle = async () => {
      const r = executar();
      return { data: r.data?.[0] ?? null, error: r.error };
    };
    q.single = q.maybeSingle;
    q.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(executar()).then(ok, ko);
    return q;
  };
  return { from, rpc: async () => ({ data: null, error: null }) } as unknown as SupabaseClient;
}

function ctx(ator: "ia" | "admin") {
  return {
    organizationId: ORG,
    role: ator === "ia" ? "ai_operator" : "admin",
    actor:
      ator === "ia"
        ? { type: "ai_agent", id: "run-1", agent_id: "ag-1", role: "ai_operator" }
        : { type: "user", id: "u1", role: "admin" },
    apiTokenId: "tok",
    requestId: "req",
    supabase: banco(),
  } as never;
}

const propor = (campos: Array<{ campo: string; valor: string }>, ator: "ia" | "admin" = "ia") =>
  crmProposeLeadFieldsFromDocument.handler(
    { lead_id: LEAD, campos: campos.map((c) => ({ ...c, trecho: `Documento: ${c.valor}` })) } as never,
    ctx(ator),
  ) as Promise<Linha>;

describe("proposta por documento: o que a IA não lê não volta ao modelo", () => {
  it("campo RESTRITO responde como fora do funil e nenhuma proposta nasce", async () => {
    const r = await propor([{ campo: "segredo", valor: "QUALQUER" }]);
    expect(r.recusadas).toEqual([{ campo: "segredo", motivo: "campo_fora_do_funil" }]);
    expect(r.propostas_criadas).toEqual([]);
    expect(tabelas.lead_field_proposals).toHaveLength(0);
    expect(JSON.stringify(r)).not.toContain("RESTRITO-GRAVADO");
  });

  it("campo DESMARCADO: o valor anterior fica na linha da fila, mas não volta ao modelo", async () => {
    const r = await propor([{ campo: "faixa", valor: "NOVO" }]);
    expect(JSON.stringify(r)).not.toContain("VALOR-GRAVADO");
    expect(r.propostas_criadas).toEqual([]);
    expect(r.recebidas_para_conferencia).toEqual([{ campo: "faixa" }]);
    expect(tabelas.lead_field_proposals).toHaveLength(1);
    expect(tabelas.lead_field_proposals![0]).toMatchObject({ campo: "faixa", valor_anterior: "VALOR-GRAVADO" });
  });

  it("campo DESMARCADO: igual, diferente e repetido dão o MESMO desfecho (sem oráculo)", async () => {
    const igual = await propor([{ campo: "faixa", valor: "VALOR-GRAVADO" }]);
    const diferente = await propor([{ campo: "faixa", valor: "NOVO" }]);
    const repetido = await propor([{ campo: "faixa", valor: "NOVO" }]);
    const desfecho = (r: Linha) => ({ c: r.propostas_criadas, x: r.recusadas, n: r.recebidas_para_conferencia });
    expect(desfecho(igual)).toEqual(desfecho(diferente));
    expect(desfecho(repetido)).toEqual(desfecho(diferente));
    // O igual não enche a fila: nada a decidir.
    expect(tabelas.lead_field_proposals!.filter((p) => p.valor_proposto === "VALOR-GRAVADO")).toHaveLength(0);
  });

  it("campo MARCADO segue como antes: igual é recusado e a criada traz o valor anterior", async () => {
    const igual = await propor([{ campo: "localizador", valor: "ABC123" }]);
    expect(igual.recusadas).toEqual([{ campo: "localizador", motivo: "valor_igual_ao_atual" }]);
    const nova = await propor([{ campo: "localizador", valor: "XYZ789" }]);
    expect(nova.propostas_criadas).toEqual([
      expect.objectContaining({ campo: "localizador", valorProposto: "XYZ789", valorAnterior: "ABC123" }),
    ]);
  });

  it("token de PESSOA não é a IA: o comportamento de antes não muda", async () => {
    const r = await propor([{ campo: "faixa", valor: "NOVO" }], "admin");
    expect(r.propostas_criadas).toEqual([expect.objectContaining({ campo: "faixa", valorAnterior: "VALOR-GRAVADO" })]);
  });

  it("recebidas_para_conferencia sai na ORDEM do modelo, qualquer que seja o desfecho de cada campo", async () => {
    // faixa: valor igual ao gravado (neutro); faixa2: valor novo (criada). Antes, as criadas vinham
    // primeiro e a posição denunciava qual palpite era igual.
    const a = await propor([
      { campo: "faixa", valor: "VALOR-GRAVADO" },
      { campo: "faixa2", valor: "NOVO" },
    ]);
    expect((a.recebidas_para_conferencia as Linha[]).map((x) => x.campo)).toEqual(["faixa", "faixa2"]);
    tabelas.lead_field_proposals = [];
    const b = await propor([
      { campo: "faixa2", valor: "NOVO" },
      { campo: "faixa", valor: "VALOR-GRAVADO" },
    ]);
    expect((b.recebidas_para_conferencia as Linha[]).map((x) => x.campo)).toEqual(["faixa2", "faixa"]);
    tabelas.lead_field_proposals = [];
    const c = await propor([
      { campo: "faixa", valor: "NOVO" },
      { campo: "faixa2", valor: "OUTRO-GRAVADO" },
    ]);
    expect((c.recebidas_para_conferencia as Linha[]).map((x) => x.campo)).toEqual(["faixa", "faixa2"]);
  });

  it("restrita repetida responde IGUAL a uma chave desconhecida repetida (sem oráculo de existência)", async () => {
    const forma = (r: Linha, chave: string) => JSON.parse(JSON.stringify(r).split(chave).join("<K>"));
    const restrita = await propor([
      { campo: "segredo", valor: "A" },
      { campo: "segredo", valor: "A" },
    ]);
    const desconhecida = await propor([
      { campo: "inexistente", valor: "A" },
      { campo: "inexistente", valor: "A" },
    ]);
    expect(forma(restrita, "segredo")).toEqual(forma(desconhecida, "inexistente"));
    expect(restrita.recusadas).toEqual([
      { campo: "segredo", motivo: "campo_fora_do_funil" },
      { campo: "segredo", motivo: "ja_existe_proposta" },
    ]);
  });

  it("restrita no meio de um lote misto mantém a posição e o desfecho de uma chave desconhecida", async () => {
    const forma = (r: Linha, chave: string) => JSON.parse(JSON.stringify(r).split(chave).join("<K>"));
    const comRestrita = await propor([
      { campo: "localizador", valor: "ABC123" },
      { campo: "segredo", valor: "A" },
      { campo: "localizador", valor: "XYZ" },
      { campo: "faixa", valor: "NOVO" },
    ]);
    tabelas.lead_field_proposals = [];
    const comDesconhecida = await propor([
      { campo: "localizador", valor: "ABC123" },
      { campo: "inexistente", valor: "A" },
      { campo: "localizador", valor: "XYZ" },
      { campo: "faixa", valor: "NOVO" },
    ]);
    expect(forma(comRestrita, "segredo")).toEqual(forma(comDesconhecida, "inexistente"));
    expect((comRestrita.recusadas as Linha[]).map((x) => x.campo)).toEqual(["localizador", "segredo", "localizador"]);
    expect(JSON.stringify(comRestrita)).not.toContain("RESTRITO-GRAVADO");
  });
});
