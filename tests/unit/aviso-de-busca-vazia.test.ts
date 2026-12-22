/**
 * Três buscas sem resultado do mesmo termo em 7 dias abrem UM aviso na Central.
 * O banco é um dublê que aplica os filtros de verdade (organização, desfecho,
 * janela), para a contagem e a dedup serem medidas pelo comportamento.
 */
import { describe, expect, it } from "vitest";

import { abreAvisoDeBuscaVazia, buscaVaziaAVisar } from "@/lib/ai/agents/aviso-de-busca-vazia";
import { termosSemResultado } from "@/lib/ai/agents/uso-de-capacidades";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENTE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CONTATO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DIA = 86_400_000;

type Linha = Record<string, unknown>;

function banco(audit: Linha[], avisos: Linha[] = []) {
  const tabelas: Record<string, Linha[]> = {
    api_audit_log: audit,
    agent_inbox_items: avisos,
    organizations: [{ id: ORG, locale: "pt-BR" }],
    contacts: [{ id: CONTATO, organization_id: ORG, name: "Marina Souza", display_name: "Mari" }],
  };
  return {
    avisos,
    client: {
      from(tabela: string) {
        const filtros: Array<(l: Linha) => boolean> = [];
        const campo = (l: Linha, c: string) =>
          c.startsWith("metadata->>")
            ? (l.metadata as Linha | undefined)?.[c.slice("metadata->>".length)]
            : l[c];
        const q = {
          select: () => q,
          eq(c: string, v: unknown) { filtros.push((l) => campo(l, c) === v); return q; },
          in(c: string, v: unknown[]) { filtros.push((l) => v.includes(campo(l, c))); return q; },
          gte(c: string, v: string) { filtros.push((l) => String(campo(l, c)) >= v); return q; },
          ilike() { return q; },
          linhas: () => (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l))),
          async maybeSingle() { return { data: q.linhas()[0] ?? null, error: null }; },
          async insert(l: Linha) {
            tabelas[tabela]!.push({ status: "open", created_at: new Date().toISOString(), ...l });
            return { error: null };
          },
          then(resolve: (v: unknown) => void) {
            resolve({
              data: q.linhas().map((l) => ({ ...l, termo: (l.metadata as Linha | undefined)?.termo })),
              error: null,
            });
          },
        };
        return q;
      },
    } as never,
  };
}

function busca(request_id: string, termo: string, diasAtras = 1, organization_id = ORG): Linha {
  return {
    organization_id,
    request_id,
    action: "mcp.tool_called",
    created_at: new Date(Date.now() - diasAtras * DIA).toISOString(),
    metadata: { desfecho: "sem_resultado", termo },
  };
}

const entrada = {
  organizationId: ORG,
  agentId: AGENTE,
  contactId: CONTATO,
  requestId: "atual",
  toolName: "crm_search_products",
  capacidade: "Procurar produtos",
  termo: "  Pizza ",
};

describe("aviso de busca vazia", () => {
  it("não avisa antes da terceira busca", async () => {
    const b = banco([busca("um", "pizza")]);
    expect(await abreAvisoDeBuscaVazia(b.client, entrada)).toBe(false);
    expect(b.avisos).toHaveLength(0);
  });

  it("na terceira abre um aviso com o agente, e não repete na quarta", async () => {
    const b = banco([busca("um", "pizza"), busca("dois", "PIZZA"), busca("atual", "Pizza", 0)]);
    expect(await abreAvisoDeBuscaVazia(b.client, entrada)).toBe(true);
    expect(await abreAvisoDeBuscaVazia(b.client, { ...entrada, requestId: "quatro" })).toBe(false);
    expect(b.avisos).toHaveLength(1);
    expect(b.avisos[0]).toMatchObject({
      organization_id: ORG,
      kind: "other",
      ref_kind: "ai_agent",
      ref_id: AGENTE,
      title: "A busca do agente não achou «pizza»",
    });
  });

  it.each([
    ["e-mail", "pedido de marina@exemplo.com.br"],
    ["telefone", "11 98888-7777"],
    ["CPF", "529.982.247-25"],
    ["CNPJ", "11.222.333/0001-81"],
    ["sequência longa", "protocolo 20261234567"],
    ["nome do contato, sem acento nem caixa", "contrato da SOUZA"],
  ])("termo com %s: o aviso sai e não guarda o termo", async (_caso, termo) => {
    const b = banco([busca("um", termo), busca("dois", termo)]);
    expect(await abreAvisoDeBuscaVazia(b.client, { ...entrada, termo })).toBe(true);
    expect(b.avisos).toHaveLength(1);
    expect(b.avisos[0]!.title).toBe("A busca do agente não achou «•••»");
    expect(JSON.stringify(b.avisos[0]).toLowerCase()).not.toContain(termo.toLowerCase());
  });

  it("sem conseguir ler o nome do contato, esconde o termo", async () => {
    const b = banco([busca("um", "pizza"), busca("dois", "pizza")]);
    await abreAvisoDeBuscaVazia(b.client, { ...entrada, contactId: "outro" });
    expect(b.avisos[0]!.title).toBe("A busca do agente não achou «•••»");
  });

  it.each(["tinta 18 litros", "cano 100mm", "souvenir"])("termo de catálogo «%s» continua aparecendo", async (termo) => {
    const b = banco([busca("um", termo), busca("dois", termo)]);
    await abreAvisoDeBuscaVazia(b.client, { ...entrada, termo });
    expect(b.avisos[0]!.title).toBe(`A busca do agente não achou «${termo}»`);
  });

  it("não conta outra organização, outro termo nem o que saiu da janela", async () => {
    const b = banco([
      busca("um", "pizza", 8),
      busca("dois", "pizza", 1, "outra-org"),
      busca("tres", "pizza grande"),
      busca("quatro", "pizza"),
    ]);
    expect(await abreAvisoDeBuscaVazia(b.client, entrada)).toBe(false);
  });

  it("aviso resolvido dentro da janela não reabre", async () => {
    const b = banco(
      [busca("um", "pizza"), busca("dois", "pizza")],
      [{
        organization_id: ORG,
        kind: "other",
        title: "A busca do agente não achou «pizza»",
        status: "resolved",
        created_at: new Date(Date.now() - DIA).toISOString(),
      }],
    );
    expect(await abreAvisoDeBuscaVazia(b.client, entrada)).toBe(false);
  });

  it("falha do banco não vira exceção", async () => {
    const quebrado = { from: () => { throw new Error("fora do ar"); } } as never;
    await expect(abreAvisoDeBuscaVazia(quebrado, entrada)).resolves.toBe(false);
  });

  it("vazio que é resposta, ou sem termo, não avisa", () => {
    expect(buscaVaziaAVisar({ motivoDoVazio: null, termo: "pizza" })).toBeNull();
    expect(buscaVaziaAVisar({ motivoDoVazio: "catalogo", termo: "  " })).toBeNull();
    expect(buscaVaziaAVisar({ motivoDoVazio: "catalogo", termo: " PIZZA " })).toEqual({ termo: "pizza" });
  });

  it("o painel agrupa o termo pela mesma régua do aviso", () => {
    const base = { tool_name: "crm_search_products", ultima_vez: null };
    expect(
      termosSemResultado([
        { ...base, termo: "Pizza", total: 1, falhas: 1 },
        { ...base, termo: "pizza ", total: 2, falhas: 1 },
      ]),
    ).toMatchObject([{ termo: "pizza", total: 3, falhas: 2 }]);
  });
});
