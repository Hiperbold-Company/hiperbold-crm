/**
 * 164 + 165 · Paginação numerada nas rotas de Propostas e Importações.
 *
 * Com `?page=`, a rota devolve a fatia e `meta.total` contados com os MESMOS
 * filtros (organização inclusa); sem `page`, o contrato antigo segue igual.
 * Em Propostas, "Aguardando revisão" (rascunho da IA) vem à frente na lista
 * INTEIRA, não só dentro da página.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as AjudantesDaRota from "@/lib/crm-b2b/route-helpers";
import { NextRequest } from "next/server";

import {
  intervalosDaPaginaPrioritaria,
  lerPaginaDaRota,
  metaDaPagina,
} from "@/lib/paginacao/pagina-da-rota";

type Linha = Record<string, unknown>;
let tabelas: Record<string, Linha[]> = {};

/** Construtor de consulta em memória: só o que estas rotas usam. */
function consulta(tabela: string) {
  let linhas = [...(tabelas[tabela] ?? [])];
  let contar = false;
  let soCabeca = false;
  let fatia: [number, number] | null = null;
  let teto: number | null = null;
  const q = {
    select: (_c: string, opts?: { count?: string; head?: boolean }) => {
      contar = opts?.count === "exact";
      soCabeca = opts?.head === true;
      return q;
    },
    eq: (col: string, v: unknown) => ((linhas = linhas.filter((l) => l[col] === v)), q),
    not: (col: string, _op: string, _v: null) => ((linhas = linhas.filter((l) => l[col] !== null)), q),
    or: (expr: string) => {
      expect(expr).toBe("status.neq.rascunho,drafted_by_agent_id.is.null");
      linhas = linhas.filter((l) => l.status !== "rascunho" || l.drafted_by_agent_id === null);
      return q;
    },
    order: (col: string, o: { ascending: boolean }) => {
      linhas.sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (o.ascending ? 1 : -1));
      return q;
    },
    range: (a: number, b: number) => ((fatia = [a, b]), q),
    limit: (n: number) => ((teto = n), q),
    then: (res: (v: unknown) => unknown) => {
      const total = linhas.length;
      let dados = linhas;
      if (fatia) dados = dados.slice(fatia[0], fatia[1] + 1);
      if (teto !== null) dados = dados.slice(0, teto);
      return Promise.resolve(
        res({ data: soCabeca ? null : dados, error: null, count: contar ? total : null }),
      );
    },
  };
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (t: string) => consulta(t) }),
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org-a" } }),
}));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: async () => null }));
vi.mock("@/lib/crm-b2b/route-helpers", async (orig) => ({
  ...(await orig<typeof AjudantesDaRota>()),
  seModuloB2bDesligado: async () => null,
}));

const { GET: listarPropostas } = await import("@/app/api/v1/proposals/route");
const { GET: listarImportacoes } = await import("@/app/api/v1/imports/route");

const req = (url: string) => new NextRequest(new URL(url, "http://x"));
const corpo = async (r: Response) => (await r.json()) as { data: Linha[]; meta: Record<string, unknown> };

function proposta(i: number, org = "org-a", ia = false): Linha {
  return {
    id: `p${i}`,
    organization_id: org,
    status: ia ? "rascunho" : "enviada",
    drafted_by_agent_id: ia ? "agente" : null,
    created_at: `2026-12-${String(i).padStart(2, "0")}`,
  };
}

describe("lerPaginaDaRota", () => {
  it("sem page é o contrato antigo; com page lê e limita", () => {
    expect(lerPaginaDaRota(new URLSearchParams())).toEqual({ ok: true, pagina: null });
    expect(lerPaginaDaRota(new URLSearchParams("page=3&limit=20"))).toEqual({
      ok: true,
      pagina: { page: 3, limit: 20, inicio: 40, fim: 59 },
    });
    expect(lerPaginaDaRota(new URLSearchParams("page=0")).ok).toBe(false);
    expect(lerPaginaDaRota(new URLSearchParams("page=1&limit=500")).ok).toBe(false);
  });

  it("meta diz se há mais adiante", () => {
    const p = { page: 2, limit: 20, inicio: 20, fim: 39 };
    expect(metaDaPagina(p, 41)).toEqual({ total: 41, has_more: true });
    expect(metaDaPagina(p, 40)).toEqual({ total: 40, has_more: false });
  });

  it("divide a página entre a fonte prioritária e o resto", () => {
    const p = { page: 2, limit: 10, inicio: 10, fim: 19 };
    expect(intervalosDaPaginaPrioritaria(p, 13)).toEqual({ prioritarias: [10, 12], restantes: [0, 6] });
    expect(intervalosDaPaginaPrioritaria(p, 0)).toEqual({ prioritarias: null, restantes: [10, 19] });
    expect(intervalosDaPaginaPrioritaria(p, 30)).toEqual({ prioritarias: [10, 19], restantes: null });
  });
});

describe("GET /api/v1/proposals?page=", () => {
  beforeEach(() => {
    tabelas = {
      crm_proposals: [
        ...Array.from({ length: 25 }, (_, i) => proposta(i + 1)),
        proposta(26, "org-b"),
        // Rascunho da IA mais ANTIGO de todos: sem a ordem no servidor, cairia na última página.
        { ...proposta(0, "org-a", true), id: "rascunho-ia" },
      ],
    };
  });

  it("total só da organização, e o rascunho da IA abre a página 1", async () => {
    const { data, meta } = await corpo(await listarPropostas(req("/api/v1/proposals?page=1&limit=20")));
    expect(meta).toEqual({ total: 26, has_more: true });
    expect(data).toHaveLength(20);
    expect(data[0]?.id).toBe("rascunho-ia");
    expect(data.every((l) => l.organization_id === "org-a")).toBe(true);
  });

  it("a página 2 traz o resto, sem repetir o rascunho", async () => {
    const { data } = await corpo(await listarPropostas(req("/api/v1/proposals?page=2&limit=20")));
    expect(data.map((l) => l.id)).toEqual(["p6", "p5", "p4", "p3", "p2", "p1"]);
  });

  it("sem page: contrato antigo com has_more", async () => {
    const { data, meta } = await corpo(await listarPropostas(req("/api/v1/proposals")));
    expect(data).toHaveLength(26);
    expect(meta).toEqual({ has_more: false });
  });

  it("page inválido é 422", async () => {
    expect((await listarPropostas(req("/api/v1/proposals?page=abc"))).status).toBe(422);
  });
});

describe("GET /api/v1/imports?page=", () => {
  it("fatia e total da organização", async () => {
    tabelas = {
      import_batches: [
        ...Array.from({ length: 60 }, (_, i) => ({
          id: `b${i}`,
          organization_id: "org-a",
          created_at: `2026-${String(i).padStart(3, "0")}`,
        })),
        { id: "outra", organization_id: "org-b", created_at: "2027" },
      ],
    };
    const { data, meta } = await corpo(await listarImportacoes(req("/api/v1/imports?page=3&limit=20")));
    expect(meta).toEqual({ total: 60, has_more: false });
    expect(data).toHaveLength(20);
    expect(data.some((l) => l.id === "outra")).toBe(false);
  });
});
