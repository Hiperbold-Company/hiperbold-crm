/**
 * O quadro de um funil com mais de 1.000 negócios. O dublê corta TODA resposta em
 * `maxRows`, sem erro, como o PostgREST: sem paginar, o que passa disso some calado.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

import { lerNegociosDoFunil } from "@/lib/leads/leitura-do-funil";
import { carregarPrevisao } from "@/lib/leads/previsao";
import { ORG_ID, OUTRA_ORG, PIPE, authOk, funil, funilRow, makeDb, negocio } from "@/tests/helpers/stages-db-double";

const TOTAL = 2350;
const n4 = (i: number) => String(i).padStart(4, "0");

/** 2.350 negócios: 2.300 em etapas comuns, 50 em Ganho. Posições EMPATADAS de propósito. */
const NEGOCIOS = Array.from({ length: TOTAL }, (_, i) =>
  negocio(`l-${n4((i * 7) % TOTAL)}`, i < 50 ? "e3" : i % 2 ? "e1" : "e2", {
    status: "open",
    position_in_stage: i % 3,
    contact_id: `c-${n4(i % 40)}`,
  }),
);
const naOrdem = (linhas: typeof NEGOCIOS) =>
  [...linhas]
    .sort((a, b) => Number(a.position_in_stage) - Number(b.position_in_stage) || (a.id < b.id ? -1 : 1))
    .map((l) => l.id);

function montar(opcoes: Parameters<typeof makeDb>[0] = {}) {
  authOk();
  const db = makeDb({
    pipelines: [funilRow({ id: PIPE, name: "Associados", settings: { fields: [{ key: "doc", label: "Doc", type: "file" }] } })],
    stages: funil(),
    leads: NEGOCIOS,
    contacts: Array.from({ length: 40 }, (_, i) => ({ id: `c-${n4(i)}`, organization_id: ORG_ID, tags: [] })),
    maxRows: 1000,
    ...opcoes,
  });
  return db;
}

async function quadro(qs = "") {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/${PIPE}/board${qs}`), {
    params: Promise.resolve({ id: PIPE }),
  });
  const corpo = (await res.json()) as {
    data?: { leads: Array<Record<string, unknown> & { id: string }> };
  };
  return { status: res.status, leads: corpo.data?.leads ?? [], ids: (corpo.data?.leads ?? []).map((l) => l.id) };
}

beforeEach(() => vi.clearAllMocks());

describe("GET /board — funil com mais de 1.000 negócios", () => {
  it("com ganhos e perdidos: todos, uma vez cada, na ordem do quadro", async () => {
    montar();
    const r = await quadro("?incluir_fechados=1");
    expect(r.status).toBe(200);
    expect(r.ids).toHaveLength(TOTAL);
    expect(r.ids).toEqual(naOrdem(NEGOCIOS));
  });

  it("sem ganhos e perdidos: todos os outros, com o mesmo filtro em toda página", async () => {
    montar();
    const r = await quadro();
    expect(r.ids).toHaveLength(TOTAL - 50);
    expect(r.ids).toEqual(naOrdem(NEGOCIOS.filter((l) => l.stage_id !== "e3")));
  });

  it("servidor que corta em menos que a página pedida: nenhum negócio é pulado", async () => {
    montar({ maxRows: 300 });
    expect((await quadro("?incluir_fechados=1")).ids).toEqual(naOrdem(NEGOCIOS));
  });

  it("toda página filtra a organização ativa, e o campo do cursor não vai na resposta", async () => {
    const filtros: Array<Array<[string, unknown]>> = [];
    montar({
      readError: (tabela, f) => {
        if (tabela === "crm_leads") filtros.push(f);
        return null;
      },
    });
    const r = await quadro("?incluir_fechados=1");
    // As páginas do quadro; a leitura de candidatos da próxima ação não filtra funil.
    const paginas = filtros.filter((f) => f.some(([c]) => c === "pipeline_id"));
    expect(paginas).toHaveLength(3);
    for (const f of paginas) expect(f).toContainEqual(["organization_id", ORG_ID]);
    expect(r.leads[0]).not.toHaveProperty("posicao_do_cursor");
  });

  it("posições negativas, quebradas e empatadas na virada da página: a ordem inteira se mantém", async () => {
    const posicoes = [-1000.5, -1000.5, -3, 0, 0.0000152587890625, 1000];
    const leads = Array.from({ length: 700 }, (_, i) =>
      negocio(`l-${n4((i * 11) % 700)}`, "e1", {
        status: "open", position_in_stage: posicoes[i % posicoes.length], contact_id: null,
      }),
    );
    montar({ leads, maxRows: 90 });
    expect((await quadro()).ids).toEqual(naOrdem(leads));
  });

  it("falha numa página do meio é erro da rota, nunca quadro parcial", async () => {
    let leituras = 0;
    montar({
      readError: (tabela) => (tabela === "crm_leads" && ++leituras === 3 ? { code: "57014", message: "timeout" } : null),
    });
    const r = await quadro("?incluir_fechados=1");
    expect(leituras).toBe(3);
    expect(r.status).toBe(500);
    expect(r.leads).toEqual([]);
  });

  it("as leituras de apoio também passam de 1.000 por lote: tarefas, anexos, conversas e pessoais", async () => {
    const db = montar({ leads: NEGOCIOS.slice(0, 100) });
    const tabelas = db.tabelas as unknown as Record<string, unknown[]>;
    const doLote = NEGOCIOS.slice(0, 100);
    tabelas.crm_tasks = doLote.flatMap((l) =>
      Array.from({ length: 12 }, (_, k) => ({
        id: `${l.id}-t${n4(k)}`, organization_id: ORG_ID, lead_id: l.id, status: "pending", due_date: null,
      })),
    );
    tabelas.crm_lead_attachments = doLote.flatMap((l) =>
      Array.from({ length: 12 }, (_, k) => ({
        id: `${l.id}-a${n4(k)}`, organization_id: ORG_ID, lead_id: l.id, field_key: "doc",
        file_name: "a.pdf", mime_type: "application/pdf", file_size: 1, created_at: "2026-01-01T00:00:00Z",
      })),
    );
    // 40 contatos com 30 conversas: a mais recente de cada um tem etiqueta própria.
    tabelas.conversations = Array.from({ length: 1200 }, (_, i) => ({
      id: `v-${n4(i)}`, organization_id: ORG_ID, contact_id: `c-${n4(i % 40)}`, tags: [`k${Math.floor(i / 40)}`],
      last_message_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    }));

    const r = await quadro("?incluir_fechados=1");
    expect(r.status).toBe(200);
    expect(r.leads).toHaveLength(100);
    for (const lead of r.leads) {
      expect((lead.tarefas as { abertas: number }).abertas).toBe(12);
      expect((lead.anexos as Array<{ total: number }>)[0]!.total).toBe(12);
      expect(lead.conversation_tags).toHaveLength(30);
    }
  });

  it("mais de 1.000 contatos pessoais: nenhum negócio deles aparece, e a falha da leitura é erro", async () => {
    const pessoais = Array.from({ length: 1500 }, (_, i) => ({
      id: `p-${n4(i)}`, organization_id: ORG_ID, is_personal: true, tags: [],
    }));
    const leads = [
      negocio("do-pessoal", "e1", { status: "open", position_in_stage: 1, contact_id: "p-1499" }),
      negocio("comum", "e1", { status: "open", position_in_stage: 2, contact_id: null }),
    ];
    montar({ contacts: pessoais, leads });
    expect((await quadro()).ids).toEqual(["comum"]);

    montar({ contacts: pessoais, leads, readError: (t) => (t === "contacts" ? { code: "57014", message: "timeout" } : null) });
    expect((await quadro()).status).toBe(500);
  });
});

describe("o cursor que vai ao banco", () => {
  it("leva a posição como TEXTO, sem arredondar, e só nomes de coluna puros nos filtros", async () => {
    // 21 casas: como número do JSON viraria 1000.1234567890124.
    const posicao = "1000.123456789012345678901";
    const pedidos: string[][] = [];
    const paginas = [[{ id: "a", posicao_do_cursor: posicao }], []];
    await lerNegociosDoFunil(() => {
      const pedido: string[] = [];
      pedidos.push(pedido);
      const c = {
        gte: (coluna: string, v: string) => (pedido.push(`${coluna}=gte.${v}`), c),
        or: (f: string) => (pedido.push(`or=(${f})`), c),
        order: (coluna: string) => (pedido.push(`order=${coluna}`), c),
        limit: async () => ({ data: paginas.shift(), error: null }),
      };
      return c;
    });
    expect(pedidos).toEqual([
      ["order=position_in_stage", "order=id"],
      [
        `position_in_stage=gte.${posicao}`,
        `or=(position_in_stage.gt.${posicao},and(position_in_stage.eq.${posicao},id.gt.a))`,
        "order=position_in_stage",
        "order=id",
      ],
    ]);
  });
});

describe("previsão do funil com mais de 1.000 negócios abertos", () => {
  it("soma todos, e só os da organização", async () => {
    const aberto = { status: "open", value_cents: 100, currency: "BRL", expected_close_date: null } as never;
    const db = montar({
      leads: [
        ...Array.from({ length: 1700 }, (_, i) => negocio(`l-${n4(i)}`, "e1", { ...(aberto as object), position_in_stage: i } as never)),
        negocio("alheio", "e1", { ...(aberto as object), organization_id: OUTRA_ORG } as never),
      ],
    });
    const previsao = await carregarPrevisao(db.client as never, {
      organizationId: ORG_ID, pipelineId: PIPE, requestId: "r",
    });
    expect(JSON.stringify(previsao)).toContain("170000");
    expect(JSON.stringify(previsao)).not.toContain("170100");
  });

  it("pela IA: lê só as pontuações dos negócios do funil, em lotes, e só da organização", async () => {
    const aberto = { status: "open", value_cents: 100, currency: "BRL", expected_close_date: null } as never;
    const db = montar({
      pipelines: [funilRow({ id: PIPE, name: "F", settings: { previsao: { fonte: "ia_quando_houver" } } })],
      leads: Array.from({ length: 250 }, (_, i) => negocio(`l-${n4(i)}`, "e1", { ...(aberto as object), position_in_stage: i } as never)),
    });
    const tabelas = db.tabelas as unknown as Record<string, unknown[]>;
    tabelas.crm_lead_scores = [
      ...Array.from({ length: 250 }, (_, i) => ({ lead_id: `l-${n4(i)}`, organization_id: ORG_ID, ai_probability: 50 })),
      // De outro funil: não pode ser lida.
      ...Array.from({ length: 3000 }, (_, i) => ({ lead_id: `x-${n4(i)}`, organization_id: ORG_ID, ai_probability: 50 })),
    ];
    tabelas.crm_lead_scores.push({ lead_id: "l-0000", organization_id: OUTRA_ORG, ai_probability: 0 });
    const previsao = await carregarPrevisao(db.client as never, { organizationId: ORG_ID, pipelineId: PIPE, requestId: "r" });
    expect(previsao.totais).toEqual([{ moeda: "BRL", bruto_cents: 25_000, ponderado_cents: 12_500, n: 250 }]);
    // 250 negócios = 3 lotes de até 100; a organização inteira seriam 4 páginas.
    expect(db.leituras.filter((t) => t === "crm_lead_scores")).toHaveLength(3);
  });
});
