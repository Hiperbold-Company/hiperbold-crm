/**
 * POST /api/v1/leads/[id]/mover-para-outro-funil — as guardas da ROTA.
 *
 * O que acontece no banco (a função nomeada, a linha do tempo, a auditoria) é
 * do `moverParaOutroFunilHandler`, provado em
 * `tests/unit/mover-negocio-entre-funis.test.ts`. Aqui o handler é a fronteira:
 * o que se mede é o que a rota decide ANTES de entregar o client de serviço a
 * ele — permissão, só negócio aberto, funil da organização e a etapa de entrada.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { moverParaOutroFunilHandler } from "@/app/api/v1/leads/_handler";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ admin: true }) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/campos/resposta-recortada", () => ({
  recortarLinhaDaResposta: vi.fn(async (_s: unknown, _o: unknown, linha: unknown) => ({ ok: true, linha })),
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({ moverParaOutroFunilHandler: vi.fn() }));

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const LEAD_ID = "33333333-3333-4333-8333-333333333333";
const P1 = "44444444-4444-4444-8444-444444444444";
const P2 = "55555555-5555-4555-8555-555555555555";
const S2_NOVO = "66666666-6666-4666-8666-666666666666";
const S2_PROPOSTA = "77777777-7777-4777-8777-777777777777";
const S2_GANHO = "88888888-8888-4888-8888-888888888888";

type Row = Record<string, unknown>;

/** Fake mínimo do client da sessão: select + eq + order + maybeSingle/await. */
function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filtros: [string, unknown][] = [];
      let ordem: string | null = null;
      const linhas = () => {
        const achadas = (tables[table] ?? []).filter((r) => filtros.every(([c, v]) => r[c] === v));
        return ordem ? [...achadas].sort((a, b) => Number(a[ordem!]) - Number(b[ordem!])) : achadas;
      };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          filtros.push([c, v]);
          return q;
        },
        order: (c: string) => {
          ordem = c;
          return q;
        },
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        then: (resolve: (v: { data: Row[]; error: null }) => unknown) => resolve({ data: linhas(), error: null }),
      };
      return q;
    },
  };
}

function seed(over: { status?: string; leadOrg?: string } = {}) {
  return fakeDb({
    crm_leads: [
      { id: LEAD_ID, organization_id: over.leadOrg ?? ORG_ID, pipeline_id: P1, status: over.status ?? "open" },
    ],
    crm_pipelines: [
      { id: P1, organization_id: ORG_ID },
      { id: P2, organization_id: ORG_ID },
    ],
    crm_stages: [
      { id: S2_GANHO, organization_id: ORG_ID, pipeline_id: P2, position: 0, is_won: true, is_lost: false, is_archived: false },
      { id: S2_PROPOSTA, organization_id: ORG_ID, pipeline_id: P2, position: 2000, is_won: false, is_lost: false, is_archived: false },
      { id: S2_NOVO, organization_id: ORG_ID, pipeline_id: P2, position: 1000, is_won: false, is_lost: false, is_archived: false },
    ],
  });
}

function pedido(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/v1/leads/${LEAD_ID}/mover-para-outro-funil`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}
const params = { params: Promise.resolve({ id: LEAD_ID }) };

function papel(role: string, permissoes?: Record<string, unknown>) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER_ID, idioma: "pt-BR" },
    org: { orgId: ORG_ID, role, ...(permissoes ? { permissoes } : {}) },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  papel("agent");
  vi.mocked(createClient).mockResolvedValue(seed() as never);
  vi.mocked(moverParaOutroFunilHandler).mockResolvedValue({ id: LEAD_ID, pipeline_id: P2, stage_id: S2_NOVO });
});

describe("POST /api/v1/leads/[id]/mover-para-outro-funil", () => {
  it("⭐ sem etapa escolhida, move o MESMO negócio para a primeira etapa ABERTA do destino", async () => {
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P2 }), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.lead).toMatchObject({ id: LEAD_ID, pipeline_id: P2 });
    expect(moverParaOutroFunilHandler).toHaveBeenCalledTimes(1);
    const [client, ctx, leadId, input] = vi.mocked(moverParaOutroFunilHandler).mock.calls[0]!;
    // Client de SERVIÇO (só a função nomeada passa a trava), org do authz.
    expect(client).toEqual({ admin: true });
    expect(ctx).toMatchObject({ organization_id: ORG_ID, actor: { type: "user", id: USER_ID } });
    expect(leadId).toBe(LEAD_ID);
    // Ganho está em position 0 mas é de fechamento: a primeira ABERTA é "Novo".
    expect(input).toEqual({ to_stage_id: S2_NOVO, exigirAberto: true });
  });

  it("com etapa escolhida, usa a etapa escolhida", async () => {
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P2, stage_id: S2_PROPOSTA }), params);

    expect(res.status).toBe(200);
    expect(vi.mocked(moverParaOutroFunilHandler).mock.calls[0]![3]).toEqual({ to_stage_id: S2_PROPOSTA, exigirAberto: true });
  });

  it("etapa de fechamento é recusada antes do handler", async () => {
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P2, stage_id: S2_GANHO }), params);

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("stage_destino_terminal");
    expect(moverParaOutroFunilHandler).not.toHaveBeenCalled();
  });

  it.each(["lost", "won"])("⭐ só negócio ABERTO troca de funil: %s recebe 422 e nada se move", async (status) => {
    vi.mocked(createClient).mockResolvedValue(seed({ status }) as never);
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P2 }), params);

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("lead_not_open");
    expect(moverParaOutroFunilHandler).not.toHaveBeenCalled();
  });

  it("o mesmo funil é recusado (troca de etapa é o /move)", async () => {
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P1 }), params);

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("pipeline_unchanged");
    expect(moverParaOutroFunilHandler).not.toHaveBeenCalled();
  });

  it("negócio de outra organização responde 404", async () => {
    vi.mocked(createClient).mockResolvedValue(seed({ leadOrg: "outra-org" }) as never);
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P2 }), params);

    expect(res.status).toBe(404);
    expect(moverParaOutroFunilHandler).not.toHaveBeenCalled();
  });

  it("sem a permissão negocios.mover, 403 e nada se move", async () => {
    papel("agent", { "negocios.mover": ["manager"] });
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P2 }), params);

    expect(res.status).toBe(403);
    expect(moverParaOutroFunilHandler).not.toHaveBeenCalled();
  });

  it("a recusa do handler (campos obrigatórios do destino) chega como veio", async () => {
    const { ApiError } = await import("@/lib/api/types");
    vi.mocked(moverParaOutroFunilHandler).mockRejectedValue(
      new ApiError(422, "required_fields_missing", { faltando: [{ chave: "cpf" }] }, "r", "Faltam campos"),
    );
    const { POST } = await import("./route");
    const res = await POST(pedido({ pipeline_id: P2 }), params);
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.error.code).toBe("required_fields_missing");
    expect(body.error.details).toEqual({ faltando: [{ chave: "cpf" }] });
  });
});
