/**
 * PERDIDOS FORA DO QUADRO, POR PADRÃO; GANHOS SEMPRE (21 e 22/12/2026).
 *
 * Exercita a ROTA com o dublê que APLICA os filtros (inclusive o `.not in`):
 * um teste só da regra pura ficaria verde com o filtro nunca emitido. As réguas:
 *
 *  1. sem `?incluir_fechados`, nenhum negócio da etapa de Perdido sai, e os de Ganho vêm —
 *     e o corte é pela ETAPA, não pelo `status`;
 *  2. com `?incluir_fechados=1`, o quadro traz o funil inteiro, como antes;
 *  3. as ETAPAS vêm todas nos dois casos ("Mover para…" oferece Ganho e Perdido);
 *  4. o `?lead=` que aponta para um negócio de coluna escondida ainda vem;
 *  5. o que vem depois do negócio (contatos) não é lido para os escondidos.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    idioma: "pt-BR",
  })),
}));

import { PIPE, authOk, funil, funilRow, makeDb, negocio } from "@/tests/helpers/stages-db-double";

const LEAD_GANHO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LEAD_PERDIDO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

// `funil()`: e1 Novo, e2 Proposta (comuns), e3 Pago (ganho), e4 Cancelado (perda).
const QUADRO = [
  negocio("novo", "e1", { status: "open", position_in_stage: 10, contact_id: "c-novo" }),
  negocio("proposta", "e2", { status: "open", position_in_stage: 20 }),
  negocio(LEAD_GANHO, "e3", { status: "won", position_in_stage: 30, contact_id: "c-ganho" }),
  negocio(LEAD_PERDIDO, "e4", { status: "lost", position_in_stage: 40, contact_id: "c-perdido" }),
  // Aberto numa etapa de perda: a COLUNA some, e ele com ela (corte por etapa).
  negocio("aberto-em-perda", "e4", { status: "open", position_in_stage: 50 }),
  // Perdido numa etapa comum: fica, porque a coluna dele fica.
  negocio("perdido-em-comum", "e2", { status: "lost", position_in_stage: 60 }),
];

function db() {
  return makeDb({
    pipelines: [funilRow({ id: PIPE, name: "Pedidos", settings: {} })],
    stages: funil(),
    leads: QUADRO,
    contacts: [
      { id: "c-novo", organization_id: "22222222-2222-4222-8222-222222222222", tags: [] },
      { id: "c-ganho", organization_id: "22222222-2222-4222-8222-222222222222", tags: [] },
      { id: "c-perdido", organization_id: "22222222-2222-4222-8222-222222222222", tags: [] },
    ],
  });
}

async function quadro(qs = "") {
  authOk();
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/${PIPE}/board${qs}`), {
    params: Promise.resolve({ id: PIPE }),
  });
  const body = (await res.json()) as {
    data?: {
      leads: Array<{ id: string; contact_tags?: string[] }>;
      stages: Array<{ id: string }>;
      ganhos_e_perdidos_ocultos?: boolean;
    };
  };
  return {
    status: res.status,
    ids: (body.data?.leads ?? []).map((l) => l.id).sort(),
    leads: body.data?.leads ?? [],
    etapas: (body.data?.stages ?? []).map((s) => s.id),
    ocultos: body.data?.ganhos_e_perdidos_ocultos,
  };
}

describe("GET /board — perdidos fora por padrão, ganhos sempre", () => {
  it("⭐ sem o parâmetro, o Ganho vem e o Perdido não", async () => {
    db();
    const r = await quadro();
    expect(r.status).toBe(200);
    expect(r.ids).toEqual([LEAD_GANHO, "novo", "perdido-em-comum", "proposta"].sort());
    expect(r.ids).not.toContain(LEAD_PERDIDO);
    expect(r.ids).not.toContain("aberto-em-perda");
    expect(r.ocultos).toBe(true);
  });

  it("⭐ com ?incluir_fechados=1, o funil inteiro vem, como antes", async () => {
    db();
    const r = await quadro("?incluir_fechados=1");
    expect(r.status).toBe(200);
    expect(r.ids).toEqual(QUADRO.map((l) => l.id).sort());
    expect(r.ocultos).toBe(false);
  });

  it("valor que não é 1/true não liga (o padrão continua escondendo)", async () => {
    db();
    const r = await quadro("?incluir_fechados=0");
    expect(r.ids).not.toContain(LEAD_PERDIDO);
    expect(r.ocultos).toBe(true);
  });

  it("as etapas vêm todas nos dois casos: só as COLUNAS somem na tela", async () => {
    db();
    const sem = await quadro();
    db();
    const com = await quadro("?incluir_fechados=1");
    expect(sem.etapas).toEqual(["e1", "e2", "e3", "e4"]);
    expect(com.etapas).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("o ?lead= de um negócio em coluna escondida ainda vem (o dossiê do link abre)", async () => {
    db();
    const r = await quadro(`?lead=${LEAD_PERDIDO}`);
    expect(r.ids).toContain(LEAD_PERDIDO);
    expect(r.ids).not.toContain("aberto-em-perda");
  });

  it("o contato do negócio escondido não é lido: a carga cai junto", async () => {
    db();
    const r = await quadro();
    expect(r.status).toBe(200);
    // Só os contatos dos negócios visíveis ganharam `contact_tags`: o dublê só devolve
    // o que a rota PEDIU no `.in("id", ...)`.
    const comTags = r.leads.filter((l) => l.contact_tags !== undefined).map((l) => l.id);
    expect(comTags).toEqual(["novo", LEAD_GANHO]);
  });
});
