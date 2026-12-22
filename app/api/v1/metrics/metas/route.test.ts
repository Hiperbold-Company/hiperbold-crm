/**
 * GET /api/v1/metrics/metas — a meta mensal e o progresso (issue #3025, fatia 1).
 *
 * Dados fixados, sem banco: a rota devolve o alvo da empresa no MÊS da janela
 * pedida, o REALIZADO contado naquela janela (status `won` e `closed_at` entre
 * `from` e `to`) e o derivado — percentual, quanto falta e se foi atingida.
 * Caso sem meta responde vazio explicando: nunca NaN, nunca 0 fingindo medição.
 *
 * O falso NÃO é ingênuo: ele APLICA os filtros no dataset de cada tabela
 * (`.eq`/`.gte`/`.lt`), respeita `head: true` (que é como a contagem por
 * `count: "exact"` chega sem trazer linha) e o `select` da tabela-base sem
 * contagem. É por isso que ele também mede a JANELA: um ganho fechado fora dela
 * só deixa de contar se a rota de fato filtrar `closed_at` — a sabotagem que
 * remove esse filtro tem de derrubar estes casos, e derruba.
 *
 * A organização vem do `requireRole` (cookie validado); o falso filtra por
 * `organization_id`, então uma meta cadastrada na org do vizinho NÃO aparece —
 * é o mesmo eixo que o invariante de RLS mede em banco de verdade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
// Nomes dos vendedores (migration 1052): sem service role nos testes, um mapa fixo.
vi.mock("@/lib/metrics/nomes", () => ({
  nomesDasPessoas: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, `Nome ${id.slice(0, 4)}`]))),
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const ORG_VIZINHA = "33333333-3333-4333-8333-333333333333";
const USER_ID = "11111111-1111-4111-8111-111111111111";
/** Setembro de 2026: a janela que a meta da fixture refere. */
const DE = "2026-09-01T00:00:00.000Z";
const ATE = "2026-10-01T00:00:00.000Z";
const URL = `http://localhost/api/v1/metrics/metas?from=${DE}&to=${ATE}`;
const PERIODO = "2026-09-01";

function usuario(): AuthUser {
  return {
    id: USER_ID,
    email: "a@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG_ID, organization_name: "Org", role: "manager" }],
  } as AuthUser;
}

type Linha = Record<string, unknown>;

/**
 * `crm_ganhos` (migration 1306) para quem não registra venda: os negócios Ganhos, um a um. Um teste com
 * vendas declara `dados.crm_ganhos`.
 */
function linhasDe(dados: Record<string, Linha[]>, tabela: string): Linha[] {
  if (tabela !== "crm_ganhos" || dados.crm_ganhos) return dados[tabela] ?? [];
  return (dados.crm_leads ?? [])
    .filter((l) => l.status === "won")
    .map((l) => ({ ...l, lead_id: l.id, venda_id: null, conta_venda: true }));
}
type Resposta = { data: unknown; count: number | null; error: { message: string } | null };

/**
 * Query builder mínimo com a régua do SERVIDOR.
 *
 * `select(colunas, { count, head })`: `head: true` devolve `data: null` e só o
 * `count`, exatamente como o PostgREST — é o caminho da contagem do realizado.
 */
function fakeSupabase(dados: Record<string, Linha[]>, erroEm?: string) {
  const consultas: Array<{
    tabela: string;
    filtros: Array<[string, unknown]>;
    ordens: string[];
    faixas: Array<[number, number]>;
    contou: boolean;
  }> = [];

  const client = {
    from(tabela: string) {
      const registro = {
        tabela,
        filtros: [] as Array<[string, unknown]>,
        ordens: [] as string[],
        faixas: [] as Array<[number, number]>,
        contou: false,
      };
      consultas.push(registro);

      const filtros: Array<(linha: Linha) => boolean> = [];
      let pediuCount = false;
      let pediuHead = false;

      const executar = (): Resposta => {
        if (erroEm === tabela) return { data: null, count: null, error: { message: "falhou" } };
        const base = linhasDe(dados, tabela).filter((l) => filtros.every((f) => f(l)));
        return {
          data: pediuHead ? null : base,
          count: pediuCount ? base.length : null,
          error: null,
        };
      };

      const builder: Record<string, unknown> = {};
      builder.select = (_colunas: string, opcoes?: { count?: string; head?: boolean }) => {
        pediuCount = opcoes?.count === "exact";
        pediuHead = opcoes?.head === true;
        registro.contou = pediuCount;
        return builder;
      };
      builder.eq = (coluna: string, valor: unknown) => {
        registro.filtros.push([coluna, valor]);
        filtros.push((l) => !(coluna in l) || l[coluna] === valor);
        return builder;
      };
      builder.neq = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} !=`, valor]);
        filtros.push((l) => l[coluna] !== valor);
        return builder;
      };
      builder.is = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} is`, valor]);
        filtros.push((l) => (l[coluna] ?? null) === valor);
        return builder;
      };
      builder.in = (coluna: string, valores: unknown[]) => {
        registro.filtros.push([`${coluna} in`, valores]);
        filtros.push((l) => valores.includes(l[coluna]));
        return builder;
      };
      builder.gte = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} >=`, valor]);
        filtros.push(
          (l) => l[coluna] !== null && l[coluna] !== undefined && String(l[coluna]) >= String(valor),
        );
        return builder;
      };
      builder.lt = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} <`, valor]);
        filtros.push(
          (l) => l[coluna] !== null && l[coluna] !== undefined && String(l[coluna]) < String(valor),
        );
        return builder;
      };
      // A partir da #3602 a rota faz uma leitura PAGINADA própria (as duas
      // parcelas do período): `.order()` e `.range()` precisam existir aqui com
      // a régua do servidor — `range` fatia o dataset e o `count` continua
      // sendo o total ANTES do corte, como no PostgREST.
      builder.order = (coluna: string) => {
        registro.ordens.push(coluna);
        return builder;
      };
      builder.range = (inicio: number, fim: number) => {
        registro.faixas.push([inicio, fim]);
        const resposta = executar();
        return Promise.resolve({
          ...resposta,
          data: ((resposta.data as Linha[] | null) ?? []).slice(inicio, fim + 1),
        });
      };
      builder.then = (
        ok?: (v: Resposta) => unknown,
        erro?: (e: unknown) => unknown,
      ): Promise<unknown> => Promise.resolve(executar()).then(ok, erro);
      return builder;
    },
  };
  return { consultas, client };
}

function meta(id: string, parcial: Record<string, unknown>): Linha {
  return {
    id,
    organization_id: ORG_ID,
    indicador: "vendas_ganhas",
    periodo: PERIODO,
    pipeline_id: null,
    alvo: 10,
    ...parcial,
  };
}

/**
 * Um negócio ganho: `status` e `closed_at` são o par que define o realizado.
 * `pipeline_id` nulo = o funil não recorta (a meta da empresa conta tudo).
 */
function lead(id: string, parcial: Record<string, unknown>): Linha {
  return {
    id,
    organization_id: ORG_ID,
    status: "won",
    pipeline_id: null,
    closed_at: "2026-09-10T12:00:00.000Z",
    currency: "BRL",
    value_cents: null,
    // O trio da fatia 1 (#3602): "não preenchido" é `null` — e é o que a
    // maioria das organizações tem, então é o default da fixture.
    recurring_value_cents: null,
    recurring_period: null,
    ...parcial,
  };
}

/**
 * Fixture feliz: alvo 10, TRÊS ganhos fechados na janela — e três armadilhas
 * que só contam se a rota estiver errada: um ganho fechado em AGOSTO (fora da
 * janela), um perdido DENTRO da janela e um ganho sem `closed_at`.
 */
function setembro(): Record<string, Linha[]> {
  return {
    crm_metas: [meta("m1", { alvo: 10 })],
    crm_leads: [
      lead("g1", {}),
      lead("g2", { closed_at: "2026-09-20T12:00:00.000Z" }),
      lead("g3", { closed_at: "2026-09-30T23:00:00.000Z" }),
      lead("g4", { closed_at: "2026-08-31T23:00:00.000Z" }),
      lead("p1", { status: "lost" }),
      lead("o1", { status: "open", closed_at: null }),
      // O vizinho: a MESMA meta, na outra organização. Não pode aparecer.
      meta("m2", { organization_id: ORG_VIZINHA, alvo: 999 }),
      lead("v1", { organization_id: ORG_VIZINHA }),
    ],
    crm_pipelines: [{ id: "f1", name: "Comercial", organization_id: ORG_ID }],
  };
}

type MetaNaResposta = {
  escopo: string;
  pipeline_id: string | null;
  alvo: number;
  realizado: number;
  percentual: number;
  falta: number;
  atingida: boolean;
};

async function chamar(url = URL): Promise<{ status: number; data: Record<string, unknown> }> {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(url));
  return { status: res.status, data: ((await res.json()) as { data: Record<string, unknown> }).data };
}

function permitido(): void {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: usuario(),
    org: { orgId: ORG_ID, name: "Org", role: "manager" },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/metrics/metas", () => {
  it("vendas registradas contam na meta uma a uma, e a linha da mensalidade não é outra venda", async () => {
    permitido();
    const dados = setembro();
    const venda = (id: string, extra: Linha = {}) => ({
      ...lead(id, { value_cents: 1_000 }), lead_id: "aberto", venda_id: id, conta_venda: true, ...extra,
    });
    dados.crm_ganhos = [
      venda("v1"),
      venda("v2"),
      venda("m", { value_cents: null, recurring_value_cents: 500, conta_venda: false }),
      venda("v0", { closed_at: "2026-08-31T23:00:00.000Z" }),
    ];
    vi.mocked(createClient).mockResolvedValue(fakeSupabase(dados).client as never);

    const { data } = await chamar();
    expect((data.metas as MetaNaResposta[])[0]!.realizado).toBe(2);
    expect(data.valores_do_periodo).toMatchObject({
      unico: { centavos: 2_000, negocios: 2 },
      recorrente_mensal: { centavos: 500 },
    });
  });

  it("com meta: devolve alvo, realizado da janela, percentual e quanto falta", async () => {
    permitido();
    const { consultas, client } = fakeSupabase(setembro());
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar();
    expect(status).toBe(200);
    expect(data.periodo).toBe(PERIODO);
    expect(data.motivo).toBeNull();

    const metas = data.metas as MetaNaResposta[];
    expect(metas).toHaveLength(1);
    const m = metas[0]!;
    expect(m.escopo).toBe("empresa");
    expect(m.pipeline_id).toBeNull();
    expect(m.alvo).toBe(10);
    // Três ganhos na janela: o de agosto, o perdido e o sem `closed_at` NÃO entram.
    expect(m.realizado).toBe(3);
    expect(m.percentual).toBe(30);
    expect(m.falta).toBe(7);
    expect(m.atingida).toBe(false);

    // A contagem foi pedida como `head` + `count exact` — não é um `.limit()`.
    const contagem = consultas.find((c) => c.tabela === "crm_ganhos")!;
    expect(contagem.contou).toBe(true);
    expect(contagem.filtros).toContainEqual(["conta_venda", true]);
    expect(contagem.filtros).toContainEqual(["closed_at >=", DE]);
    expect(contagem.filtros).toContainEqual(["closed_at <", ATE]);
  });

  it("a janela é o recorte: ganho fechado FORA dela não entra no realizado", async () => {
    permitido();
    const dados = setembro();
    // Só o ganho de AGOSTO, fora da janela: o realizado tem de ser zero.
    dados.crm_leads = [lead("g4", { closed_at: "2026-08-31T23:00:00.000Z" })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.realizado).toBe(0);
    expect(m.percentual).toBe(0);
    expect(m.falta).toBe(10);
  });

  it("meta do vizinho não aparece: o escopo é a organização da sessão", async () => {
    permitido();
    const { client } = fakeSupabase(setembro());
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const metas = data.metas as MetaNaResposta[];
    expect(metas).toHaveLength(1);
    expect(metas[0]!.alvo).toBe(10);
    expect(metas.some((m) => m.alvo === 999)).toBe(false);
    // E o ganho do vizinho também não foi contado.
    expect(metas[0]!.realizado).toBe(3);
  });

  it("meta atingida: percentual passa de 100 e o que falta zera (nunca negativo)", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [meta("m1", { alvo: 2 })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.alvo).toBe(2);
    expect(m.realizado).toBe(3);
    expect(m.percentual).toBe(150);
    expect(m.falta).toBe(0);
    expect(m.atingida).toBe(true);
  });

  it("sem meta: responde vazio EXPLICANDO, e nenhum número vira NaN", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar();
    expect(status).toBe(200);
    expect(data.metas).toEqual([]);
    expect(data.motivo).toBe("sem_meta");
    expect(typeof data.explicacao).toBe("string");
    expect((data.explicacao as string).length).toBeGreaterThan(20);
    // A prova de que não há medição fingida: nenhum campo numérico de meta.
    expect(JSON.stringify(data)).not.toContain("NaN");
    expect(JSON.stringify(data)).not.toContain("null,\"alvo\"");
  });

  it("meta de outro indicador/período não é lida como se fosse deste mês", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [
      meta("m1", { periodo: "2026-08-01" }),
      meta("m2", { indicador: "valor_vendido" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    expect(data.metas).toEqual([]);
    expect(data.motivo).toBe("sem_meta");
  });

  it("leitura falhando na tabela de metas devolve 500, não um zero silencioso", async () => {
    permitido();
    const { client } = fakeSupabase(setembro(), "crm_metas");
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { GET } = await import("./route");
    const res = await GET(new NextRequest(URL));
    expect(res.status).toBe(500);
    const corpo = (await res.json()) as { error?: { code?: string } };
    expect(corpo.error?.code).toBe("internal_error");
  });

  // ─── As duas parcelas do período (fatia 2, item 1, da #3602) ──────────────
  //
  // O defeito medido antes do conserto: a rota devolvia só a contagem e o
  // painel mostrava o setup como se fosse o contrato inteiro — a mensalidade
  // nova do mês não aparecia em número nenhum.

  it("devolve vendido único (R$ 3.000) e recorrência nova (R$ 500/mês) SEPARADOS", async () => {
    permitido();
    const dados = setembro();
    dados.crm_leads = [
      lead("g1", {
        value_cents: 300_000,
        recurring_value_cents: 50_000,
        recurring_period: "monthly",
      }),
      // O outro ganho da janela não tem recorrência: entra no único, não na
      // recorrência.
      lead("g2", { value_cents: null }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar();
    expect(status).toBe(200);

    // Antes do conserto o bloco não existia: o painel somava só `value_cents` e
    // a recorrência nova do mês não aparecia em número nenhum.
    expect(data).toHaveProperty("valores_do_periodo");

    const valores = data.valores_do_periodo as {
      base: string;
      moeda: string | null;
      moeda_mista: boolean;
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null; negocios: number };
      negocios_com_recorrencia: number;
      truncado: boolean;
    };
    expect(valores.unico.centavos).toBe(300_000);
    expect(valores.unico.negocios).toBe(2);
    expect(valores.recorrente_mensal.centavos).toBe(50_000);
    expect(valores.recorrente_mensal.negocios).toBe(1);
    expect(valores.negocios_com_recorrencia).toBe(1);
    expect(valores.moeda).toBe("BRL");
    expect(valores.moeda_mista).toBe(false);
    expect(valores.truncado).toBe(false);

    // A fronteira: NENHUM número somado. Nem campo, nem valor, na resposta.
    expect(valores).not.toHaveProperty("total");
    expect(valores).not.toHaveProperty("total_centavos");
    expect(JSON.stringify(data)).not.toContain("350000");

    // E o que já existia continua igual: a meta conta VENDAS, não valor.
    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.realizado).toBe(2);
    expect(m.alvo).toBe(10);
    expect(m.percentual).toBe(20);
  });

  it("retrocompatível: negócio sem recorrência não entra na recorrência e o resto não muda", async () => {
    permitido();
    const dados = setembro();
    dados.crm_leads = [lead("g1", { value_cents: 300_000 })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const valores = data.valores_do_periodo as {
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null; negocios: number };
      negocios_com_recorrencia: number;
      por_moeda: Array<{ moeda: string; unico_centavos: number }>;
    };
    // O único é o de sempre (o `value_cents` que a tela já mostrava)…
    expect(valores.unico.centavos).toBe(300_000);
    // …e a recorrência é ZERO, não o valor do negócio repetido.
    expect(valores.recorrente_mensal.centavos).toBe(0);
    expect(valores.recorrente_mensal.negocios).toBe(0);
    expect(valores.negocios_com_recorrencia).toBe(0);
    expect(valores.por_moeda).toEqual([
      {
        moeda: "BRL",
        unico_centavos: 300_000,
        recorrente_mensal_centavos: 0,
        negocios: 1,
        negocios_com_recorrencia: 0,
      },
    ]);

    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.realizado).toBe(1);
    expect(m.alvo).toBe(10);
  });

  it("período respeitado: ganho FORA da janela não conta em nenhuma das duas parcelas", async () => {
    permitido();
    const dados = setembro();
    dados.crm_leads = [
      // Fechado em agosto, com setup e mensalidade: fora da janela.
      lead("g4", {
        closed_at: "2026-08-31T23:00:00.000Z",
        value_cents: 300_000,
        recurring_value_cents: 50_000,
        recurring_period: "monthly",
      }),
      lead("g1", { closed_at: "2026-09-10T12:00:00.000Z", value_cents: 200_000 }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const valores = data.valores_do_periodo as {
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null; negocios: number };
      negocios_com_recorrencia: number;
    };
    expect(valores.unico.centavos).toBe(200_000);
    expect(valores.unico.negocios).toBe(1);
    expect(valores.recorrente_mensal.centavos).toBe(0);
    expect(valores.negocios_com_recorrencia).toBe(0);
  });

  it("sem meta cadastrada as parcelas continuam saindo: 'sem alvo' não é 'sem valor'", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [];
    dados.crm_leads = [
      lead("g1", { value_cents: 300_000, recurring_value_cents: 50_000, recurring_period: "monthly" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    expect(data.motivo).toBe("sem_meta");
    const valores = data.valores_do_periodo as {
      unico: { centavos: number | null };
      recorrente_mensal: { centavos: number | null };
    };
    expect(valores.unico.centavos).toBe(300_000);
    expect(valores.recorrente_mensal.centavos).toBe(50_000);
  });

  it("meta de receita (R$): progresso = ganho do mês / meta, na moeda da meta", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [
      ...(dados.crm_metas ?? []),
      {
        id: "r1",
        organization_id: ORG_ID,
        indicador: "receita_ganha",
        periodo: PERIODO,
        pipeline_id: null,
        alvo: null,
        alvo_cents: 1_000_000,
        currency: "BRL",
      },
    ];
    dados.crm_leads = [
      lead("g1", { value_cents: 150_000 }),
      lead("g2", { value_cents: 100_000, closed_at: "2026-09-20T12:00:00.000Z" }),
      // fora da janela e em outra moeda: não entram
      lead("g4", { value_cents: 999_000, closed_at: "2026-08-31T23:00:00.000Z" }),
      lead("g5", { value_cents: 777_000, currency: "USD" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    expect(data.meta_receita).toEqual(
      expect.objectContaining({
        alvo_cents: 1_000_000,
        realizado_cents: 250_000,
        percentual: 25,
        falta_cents: 750_000,
        atingida: false,
        moeda: "BRL",
      }),
    );
    // A meta de vendas segue a sua conta, intocada pela de receita.
    expect((data.metas as MetaNaResposta[])).toHaveLength(1);
  });

  it("sem meta de receita no mês: meta_receita é null (nenhuma barra, nem 0%)", async () => {
    permitido();
    const { client } = fakeSupabase(setembro());
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    expect(data.meta_receita).toBeNull();
  });

  it("janela inválida (from >= to) é recusada antes de qualquer leitura", async () => {
    permitido();
    const { consultas, client } = fakeSupabase(setembro());
    vi.mocked(createClient).mockResolvedValue(client as never);

    const url = `http://localhost/api/v1/metrics/metas?from=${ATE}&to=${DE}`;
    const { GET } = await import("./route");
    const res = await GET(new NextRequest(url));
    expect(res.status).toBe(422);
    expect(consultas).toHaveLength(0);
  });
});

// ─── Meta por VENDEDOR (migration 1052) ─────────────────────────────────────
const VENDEDORA = "44444444-4444-4444-8444-444444444444";
const VENDEDOR = "55555555-5555-4555-8555-555555555555";
const REVOGADA = "66666666-6666-4666-8666-666666666666";

type MetaDeVendedor = MetaNaResposta & {
  vendedor_id: string | null;
  vendedor_nome: string | null;
  projecao: number | null;
};

/**
 * Setembro com metas de vendedor: a empresa quer 10; a Vendedora quer 4, o
 * Vendedor quer 5 e a Revogada (que saiu da equipe) quer 9. Os ganhos têm DONO
 * em toda linha — sem `owner_user_id` o falso deixaria o filtro passar e o
 * recorte por vendedor não seria medido.
 */
function setembroComVendedores(): Record<string, Linha[]> {
  return {
    crm_metas: [
      meta("m-emp", { alvo: 10, vendedor_id: null }),
      meta("m-va", { alvo: 4, vendedor_id: VENDEDORA }),
      meta("m-vo", { alvo: 5, vendedor_id: VENDEDOR }),
      meta("m-rev", { alvo: 9, vendedor_id: REVOGADA }),
      {
        id: "r-va",
        organization_id: ORG_ID,
        indicador: "receita_ganha",
        periodo: PERIODO,
        pipeline_id: null,
        vendedor_id: VENDEDORA,
        alvo: null,
        alvo_cents: 200_000,
        currency: "BRL",
      },
    ],
    crm_leads: [
      lead("a1", { owner_user_id: VENDEDORA, value_cents: 50_000 }),
      lead("a2", { owner_user_id: VENDEDORA, value_cents: 30_000, closed_at: "2026-09-25T12:00:00.000Z" }),
      // ganho da Vendedora FORA da janela: não conta para ela
      lead("a3", { owner_user_id: VENDEDORA, value_cents: 999_000, closed_at: "2026-08-20T12:00:00.000Z" }),
      // perdido da Vendedora dentro da janela: não conta
      lead("a4", { owner_user_id: VENDEDORA, status: "lost" }),
      lead("b1", { owner_user_id: VENDEDOR, value_cents: 70_000 }),
      lead("c1", { owner_user_id: REVOGADA, value_cents: 10_000 }),
      lead("d1", { owner_user_id: USER_ID, value_cents: 10_000 }),
    ],
    user_organizations: [
      { organization_id: ORG_ID, user_id: VENDEDORA, role: "agent", revoked_at: null },
      { organization_id: ORG_ID, user_id: VENDEDOR, role: "manager", revoked_at: null },
      { organization_id: ORG_ID, user_id: REVOGADA, role: "agent", revoked_at: "2026-09-15T00:00:00Z" },
    ],
    crm_pipelines: [],
  };
}

function comoAtendente(id: string): void {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { ...usuario(), id },
    org: { orgId: ORG_ID, name: "Org", role: "agent" },
  } as never);
}

describe("GET /api/v1/metrics/metas — meta por vendedor", () => {
  it("manager vê a empresa e cada vendedor ativo, com o realizado recortado pelo dono", async () => {
    permitido();
    const { client } = fakeSupabase(setembroComVendedores());
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const metas = data.metas as MetaDeVendedor[];
    expect(metas.map((m) => m.escopo)).toEqual(["empresa", "vendedor", "vendedor"]);
    const empresa = metas[0]!;
    // A empresa soma TODOS os ganhos da janela (5), inclusive os dos vendedores.
    expect(empresa.realizado).toBe(5);
    const va = metas.find((m) => m.vendedor_id === VENDEDORA)!;
    expect(va).toEqual(
      expect.objectContaining({ alvo: 4, realizado: 2, percentual: 50, falta: 2, vendedor_nome: "Nome 4444" }),
    );
    const vo = metas.find((m) => m.vendedor_id === VENDEDOR)!;
    expect(vo).toEqual(expect.objectContaining({ alvo: 5, realizado: 1, percentual: 20, falta: 4 }));
    // Janela passada: nada a projetar (nunca número inventado).
    expect(va.projecao).toBeNull();
  });

  it("meta de quem saiu da equipe para de contar: não aparece no Desempenho", async () => {
    permitido();
    const { client } = fakeSupabase(setembroComVendedores());
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    expect((data.metas as MetaDeVendedor[]).some((m) => m.vendedor_id === REVOGADA)).toBe(false);
  });

  it("receita do vendedor: vendido único dos ganhos dele na janela, contra a meta dele", async () => {
    permitido();
    const { client } = fakeSupabase(setembroComVendedores());
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    expect(data.metas_receita_vendedores).toEqual([
      expect.objectContaining({
        vendedor_id: VENDEDORA,
        alvo_cents: 200_000,
        realizado_cents: 80_000,
        percentual: 40,
        falta_cents: 120_000,
        moeda: "BRL",
        projecao_cents: null,
      }),
    ]);
    // A receita da EMPRESA não pega a meta da vendedora por engano.
    expect(data.meta_receita).toBeNull();
  });

  it("atendente vê a meta da empresa e só a própria meta de vendedor", async () => {
    comoAtendente(VENDEDORA);
    const dados = setembroComVendedores();
    // O atendente só lê o próprio vínculo (RLS de user_organizations).
    dados.user_organizations = dados.user_organizations!.filter((m) => m.user_id === VENDEDORA);
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    const metas = data.metas as MetaDeVendedor[];
    expect(metas.map((m) => [m.escopo, m.vendedor_id])).toEqual([
      ["empresa", null],
      ["vendedor", VENDEDORA],
    ]);
    expect((data.metas_receita_vendedores as Array<{ vendedor_id: string }>).map((m) => m.vendedor_id)).toEqual([
      VENDEDORA,
    ]);
  });

  it("quem tem visão total (viewer, como na policy da tabela) vê a meta de todo vendedor", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { ...usuario(), id: USER_ID },
      org: { orgId: ORG_ID, name: "Org", role: "viewer" },
    } as never);
    const { client } = fakeSupabase(setembroComVendedores());
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    expect((data.metas as MetaDeVendedor[]).map((m) => m.escopo)).toEqual(["empresa", "vendedor", "vendedor"]);
  });

  it("atendente sem meta própria não vê a dos colegas", async () => {
    comoAtendente(USER_ID);
    const dados = setembroComVendedores();
    dados.user_organizations = [];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    expect((data.metas as MetaDeVendedor[]).map((m) => m.escopo)).toEqual(["empresa"]);
    expect(data.metas_receita_vendedores).toEqual([]);
  });

  it("só metas de vendedor (sem a da empresa) ainda é 'com meta'", async () => {
    permitido();
    const dados = setembroComVendedores();
    dados.crm_metas = dados.crm_metas!.filter((m) => m.vendedor_id);
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    expect(data.motivo).toBeNull();
    expect((data.metas as MetaDeVendedor[]).every((m) => m.escopo === "vendedor")).toBe(true);
  });

  it("a meta do vizinho com o mesmo vendedor não aparece", async () => {
    permitido();
    const dados = setembroComVendedores();
    dados.crm_metas = [meta("viz", { organization_id: ORG_VIZINHA, vendedor_id: VENDEDORA, alvo: 77 })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar();
    expect(data.metas).toEqual([]);
    expect(data.motivo).toBe("sem_meta");
  });

  it("projeção dentro da janela: o ritmo medido levado ao fim do mês", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-16T00:00:00.000Z"));
    try {
      permitido();
      const { client } = fakeSupabase(setembroComVendedores());
      vi.mocked(createClient).mockResolvedValue(client as never);
      const { data } = await chamar();
      const va = (data.metas as MetaDeVendedor[]).find((m) => m.vendedor_id === VENDEDORA)!;
      // 2 ganhos com metade do mês decorrida → 4 no fim.
      expect(va.projecao).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
