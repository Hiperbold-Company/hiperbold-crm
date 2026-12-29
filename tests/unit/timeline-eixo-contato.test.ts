import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { comOrigemDoNegocio, encodeCursor } from "@/lib/leads/timeline-query";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { TimelineItemView } from "@/lib/types/contacts";

import { GET } from "@/app/api/v1/leads/[id]/timeline/route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const LEAD = "11111111-1111-4111-8111-111111111111";
const IRMAO = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const FUNIL_A = "44444444-4444-4444-8444-444444444444";
const FUNIL_B = "55555555-5555-4555-8555-555555555555";
const ORG = "66666666-6666-4666-8666-666666666666";

function linha(id: string, lead_id: string): TimelineItemView {
  return {
    id,
    organization_id: ORG,
    lead_id,
    contact_id: CONTATO,
    source_module: "x",
    source_id: null,
    type: "stage_changed",
    payload: {},
    metadata: {},
    performed_at: "2026-10-19T12:00:00.000Z",
    performed_by_user_id: null,
  };
}

/** Tabelas simuladas que APLICAM `eq` e `in`, para a organização valer de verdade. */
function tabelasFalsas(tabelas: Record<string, Array<Record<string, unknown>>>) {
  return {
    from: (t: string) => {
      const filtros: Array<(r: Record<string, unknown>) => boolean> = [];
      const b = {
        select: () => b,
        eq: (c: string, v: unknown) => {
          filtros.push((r) => r[c] === v);
          return b;
        },
        in: (c: string, vals: string[]) => {
          filtros.push((r) => vals.includes(r[c] as string));
          return b;
        },
        then: (resolve: (v: unknown) => unknown) =>
          resolve({ data: tabelas[t]!.filter((r) => filtros.every((f) => f(r))), error: null }),
      };
      return b;
    },
  } as never;
}

describe("comOrigemDoNegocio", () => {
  const tabelas = {
    crm_leads: [
      { id: LEAD, title: "Negócio A", pipeline_id: FUNIL_A, organization_id: ORG },
      { id: IRMAO, title: "Negócio B", pipeline_id: FUNIL_B, organization_id: ORG },
    ],
    crm_pipelines: [
      { id: FUNIL_A, name: "FUTURO 2026", organization_id: ORG },
      { id: FUNIL_B, name: "FUTURO 2027", organization_id: ORG },
    ],
  };

  it("anexa o título do negócio e o nome do funil a cada linha", async () => {
    const r = await comOrigemDoNegocio(tabelasFalsas(tabelas), [linha("a", LEAD), linha("b", IRMAO)], ORG);
    expect(r[0]).toMatchObject({ negocio_titulo: "Negócio A", funil_nome: "FUTURO 2026" });
    expect(r[1]).toMatchObject({ negocio_titulo: "Negócio B", funil_nome: "FUTURO 2027" });
  });

  it("defesa em profundidade: negócio de OUTRA organização não empresta título nem funil", async () => {
    const r = await comOrigemDoNegocio(
      tabelasFalsas(tabelas),
      [linha("a", LEAD)],
      "99999999-9999-4999-8999-999999999999",
    );
    expect(r[0]).toMatchObject({ negocio_titulo: null, funil_nome: null });
  });

  it("negócio que não se enxerga (apagado, RLS) vira nulo, sem derrubar a linha", async () => {
    const r = await comOrigemDoNegocio(
      tabelasFalsas({ crm_leads: [], crm_pipelines: [] }),
      [linha("a", IRMAO)],
      ORG,
    );
    expect(r[0]).toMatchObject({ id: "a", negocio_titulo: null, funil_nome: null });
  });

  it("lista vazia não consulta nada", async () => {
    const supabase = {
      from: () => {
        throw new Error("não devia consultar");
      },
    } as never;
    await expect(comOrigemDoNegocio(supabase, [], ORG)).resolves.toEqual([]);
  });
});

/**
 * A rota contra um banco em memória que APLICA filtros, ordem e limite, com os
 * dois clientes de verdade diferentes: o da SESSÃO só devolve negócio visível (e
 * atividade de negócio visível), o de SERVIÇO devolve tudo, como a service role.
 * Assim, um filtro esquecido na leitura de serviço aparece como linha a mais na
 * RESPOSTA. A RLS de verdade é provada em
 * `tests/invariants/evento-manual-autoria-e-escopo-contato`.
 */
type Linha = Record<string, unknown>;
type Consulta = { cliente: "sessao" | "servico"; tabela: string; select: string; filtros: Array<[string, unknown]> };

const OUTRA_ORG = "77777777-7777-4777-8777-777777777777";
const OUTRO_CONTATO = "88888888-8888-4888-8888-888888888888";
const DE_OUTRO_DONO = "99999999-9999-4999-8999-999999999991";
const DE_OUTRA_ORG = "99999999-9999-4999-8999-999999999992";
const DE_OUTRO_CONTATO = "99999999-9999-4999-8999-999999999993";

/** Parte uma expressão `or=` do PostgREST nas vírgulas de fora dos parênteses. */
function partes(expr: string): string[] {
  const saida: string[] = [];
  let nivel = 0;
  let atual = "";
  for (const c of expr) {
    if (c === "(") nivel++;
    if (c === ")") nivel--;
    if (c === "," && nivel === 0) {
      saida.push(atual);
      atual = "";
    } else atual += c;
  }
  return [...saida, atual];
}
function casa(expr: string, r: Linha): boolean {
  if (expr.startsWith("and(")) return partes(expr.slice(4, -1)).every((p) => casa(p, r));
  const [, coluna, op, valor] = /^([a-z_]+)\.([a-z]+)\.(.*)$/.exec(expr)!;
  const v = r[coluna!];
  if (op === "eq") return v === valor;
  if (op === "lt") return String(v) < valor!;
  if (op === "is") return v === null;
  throw new Error(`operador não simulado: ${op}`);
}

describe("GET /api/v1/leads/[id]/timeline", () => {
  let consultas: Consulta[];
  let negocios: Linha[];
  let atividades: Linha[];
  let visiveisNaRls: Set<string>;

  const negocio = (id: string, over: Linha = {}): Linha => ({
    id,
    organization_id: ORG,
    contact_id: CONTATO,
    title: `Negócio ${id.slice(0, 1)}`,
    pipeline_id: FUNIL_A,
    ...over,
  });
  const atividade = (id: string, leadId: string): Linha => ({ ...linha(id, leadId) });
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  function banco(cliente: "sessao" | "servico") {
    return {
      from: (tabela: string) => {
        const consulta: Consulta = { cliente, tabela, select: "", filtros: [] };
        consultas.push(consulta);
        const testes: Array<(r: Linha) => boolean> = [];
        const ordem: string[] = [];
        let teto = 1000; // o max_rows do PostgREST
        const contatoDoNegocio = (r: Linha) => negocios.find((n) => n.id === r.lead_id)?.contact_id;
        const executa = () => {
          const base: Linha[] =
            tabela === "crm_leads"
              ? negocios
              : tabela === "crm_lead_activities"
                ? atividades
                : tabela === "crm_pipelines"
                  ? [
                      { id: FUNIL_A, organization_id: ORG, name: "FUTURO 2026" },
                      { id: FUNIL_B, organization_id: ORG, name: "FUTURO 2027" },
                    ]
                  : [];
          const rls = (r: Linha) =>
            cliente === "servico" ||
            (tabela === "crm_leads"
              ? visiveisNaRls.has(r.id as string)
              : tabela === "crm_lead_activities"
                ? visiveisNaRls.has(r.lead_id as string)
                : true);
          return base
            .filter((r) => rls(r) && testes.every((f) => f(r)))
            .sort((x, y) => {
              for (const c of ordem) if (x[c] !== y[c]) return String(x[c]) < String(y[c]) ? 1 : -1;
              return 0;
            })
            .slice(0, teto)
            .map((r) =>
              consulta.select.includes("crm_leads!inner")
                ? { ...r, crm_leads: { contact_id: contatoDoNegocio(r) } }
                : r,
            );
        };
        const b = {
          select: (cols: string) => ((consulta.select = cols), b),
          eq: (c: string, v: unknown) => {
            consulta.filtros.push([c, v]);
            testes.push((r) => (c === "crm_leads.contact_id" ? contatoDoNegocio(r) : r[c]) === v);
            return b;
          },
          in: (c: string, vals: string[]) => {
            consulta.filtros.push([c, vals]);
            testes.push((r) => vals.includes(r[c] as string));
            return b;
          },
          or: (expr: string) => (testes.push((r) => partes(expr).some((p) => casa(p, r))), b),
          order: (c: string) => (ordem.push(c), b),
          limit: (n: number) => ((teto = Math.min(teto, n)), b),
          maybeSingle: async () => ({ data: executa()[0] ?? null, error: null }),
          then: (resolve: (v: unknown) => unknown) => resolve({ data: executa(), error: null }),
        };
        return b;
      },
    } as never;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    consultas = [];
    negocios = [
      negocio(LEAD, { title: "Negócio A" }),
      negocio(IRMAO, { title: "Negócio B", pipeline_id: FUNIL_B }),
      negocio(DE_OUTRO_DONO),
      negocio(DE_OUTRA_ORG, { organization_id: OUTRA_ORG }),
      negocio(DE_OUTRO_CONTATO, { contact_id: OUTRO_CONTATO }),
    ];
    // DE_OUTRA_ORG é "visível" na RLS (a pessoa é membro das duas empresas): quem
    // tem de barrá-lo é o filtro da organização ativa.
    visiveisNaRls = new Set([LEAD, IRMAO, DE_OUTRA_ORG, DE_OUTRO_CONTATO]);
    atividades = [
      atividade("a1", LEAD),
      atividade("b1", IRMAO),
      atividade("dono", DE_OUTRO_DONO),
      { ...atividade("org", DE_OUTRA_ORG), organization_id: OUTRA_ORG },
      // `contact_id` do contato, mas o negócio é de outro contato.
      atividade("contato", DE_OUTRO_CONTATO),
      // Só existiria se a coluna aceitasse nulo; a RLS a esconderia.
      { ...atividade("sem-negocio", LEAD), lead_id: null },
    ];
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u", idioma: "pt-BR" },
      org: { orgId: ORG },
    } as never);
    vi.mocked(createClient).mockImplementation(async () => banco("sessao"));
    vi.mocked(createAdminClient).mockImplementation(() => banco("servico"));
  });

  const chama = (qs: string, id = LEAD) =>
    GET(new NextRequest(`http://localhost/api/v1/leads/${id}/timeline${qs}`), {
      params: Promise.resolve({ id }),
    });
  const ids = async (res: Response) =>
    ((await res.json()) as { data: Array<{ id: string }> }).data.map((d) => d.id).sort();

  it("escopo=contato: traz o negócio e o irmão visíveis, e nada de outro dono, outra empresa ou outro contato", async () => {
    const res = await chama("?escopo=contato");
    expect(res.status).toBe(200);
    expect(await ids(res)).toEqual(["a1", "b1"]);
  });

  it("escopo=contato: devolve a origem de cada linha", async () => {
    const { data } = await (await chama("?escopo=contato")).json();
    expect(data.find((d: { id: string }) => d.id === "b1")).toMatchObject({
      negocio_titulo: "Negócio B",
      funil_nome: "FUTURO 2027",
    });
  });

  it.each(["", "?escopo=contato"])(
    "o cliente de serviço só lê atividades, com a organização e os negócios já provados (%s)",
    async (qs) => {
      await chama(qs);
      const servico = consultas.filter((c) => c.cliente === "servico");
      expect(servico.length).toBeGreaterThan(0);
      for (const c of servico) {
        expect(c.tabela).toBe("crm_lead_activities");
        expect(c.filtros).toContainEqual(["organization_id", ORG]);
        const lista = c.filtros.find(([coluna]) => coluna === "lead_id")?.[1] as string[];
        expect(lista.every((id) => visiveisNaRls.has(id))).toBe(true);
      }
      // E a sessão também não consulta tabela de empresa sem a organização.
      for (const c of consultas.filter((x) => x.tabela.startsWith("crm_"))) {
        expect(c.filtros, c.tabela).toContainEqual(["organization_id", ORG]);
      }
    },
  );

  it("negócio que a pessoa não enxerga é 404 e o cliente de serviço nem é criado", async () => {
    const res = await chama("?escopo=contato", DE_OUTRO_DONO);
    expect(res.status).toBe(404);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("negócio de outra empresa é 404, mesmo para quem é membro das duas", async () => {
    expect((await chama("", DE_OUTRA_ORG)).status).toBe(404);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("sem o parâmetro, o eixo é o do negócio: o irmão fica de fora e não há origem", async () => {
    const { data } = await (await chama("")).json();
    expect(data.map((d: { id: string }) => d.id)).toEqual(["a1"]);
    expect(data[0]).not.toHaveProperty("negocio_titulo");
  });

  it("negócio SEM contato: escopo=contato cai no eixo do negócio, não quebra", async () => {
    negocios[0]!.contact_id = null;
    const res = await chama("?escopo=contato");
    expect(res.status).toBe(200);
    expect(await ids(res)).toEqual(["a1"]);
  });

  /** Segue o cursor até o fim e devolve os ids na ordem em que vieram. */
  async function todasAsPaginas(limite: number): Promise<string[]> {
    const vistos: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const res: Response = await chama(
        `?escopo=contato&limit=${limite}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      const corpo = (await res.json()) as {
        data: Array<{ id: string }>;
        meta: { has_more: boolean; cursor: string | null };
      };
      vistos.push(...corpo.data.map((d) => d.id));
      expect(corpo.meta.has_more).toBe(corpo.meta.cursor !== null);
      cursor = corpo.meta.cursor;
      if (!cursor) return vistos;
    }
    throw new Error("a paginação não terminou");
  }

  it("o cursor percorre a história dos dois negócios sem pular nem repetir, com datas empatadas", async () => {
    atividades = Array.from({ length: 7 }, (_, i) => ({
      ...atividade(uuid(i), i % 2 ? IRMAO : LEAD),
      performed_at: `2026-10-${10 + Math.floor(i / 3)}T12:00:00.000Z`,
    }));
    expect(await todasAsPaginas(2)).toEqual([6, 5, 4, 3, 2, 1, 0].map(uuid));
  });

  it.each([
    [100, "servico"],
    [101, "sessao"],
  ])("contato com %i negócios: nada se perde, lendo pelo cliente %s", async (quantos, cliente) => {
    negocios = [negocio(LEAD), ...Array.from({ length: quantos - 1 }, (_, i) => negocio(uuid(i + 1)))];
    visiveisNaRls = new Set(negocios.map((n) => n.id as string));
    negocios.push(negocio(DE_OUTRO_DONO));
    atividades = negocios.map((n, i) => atividade(uuid(1000 + i), n.id as string));

    const vistos = await todasAsPaginas(40);
    expect(vistos).toHaveLength(quantos);
    expect(new Set(vistos).size).toBe(quantos);
    expect(vistos).not.toContain(uuid(1000 + quantos)); // a do outro dono
    const leituras = consultas.filter((c) => c.tabela === "crm_lead_activities");
    expect(new Set(leituras.map((c) => c.cliente))).toEqual(new Set([cliente]));
  });

  it("acima do teto, a junção usada no filtro não vaza na resposta", async () => {
    negocios = [negocio(LEAD), ...Array.from({ length: 100 }, (_, i) => negocio(uuid(i + 1)))];
    visiveisNaRls = new Set(negocios.map((n) => n.id as string));
    const { data } = await (await chama("?escopo=contato")).json();
    expect(data).toHaveLength(1);
    expect(data[0]).not.toHaveProperty("crm_leads");
  });

  it("cursor malformado é 400 e não toca o banco", async () => {
    const res = await chama(`?cursor=${encodeCursor({ performed_at: "x", id: "y" })}`);
    expect(res.status).toBe(400);
    expect(consultas).toHaveLength(0);
  });

  it("id que não é UUID é 404 e não toca o banco", async () => {
    const res = await chama("", "nao-e-uuid");
    expect(res.status).toBe(404);
    expect(consultas).toHaveLength(0);
  });
});
