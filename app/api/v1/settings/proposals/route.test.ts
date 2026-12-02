import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { aplicarLote, type ChamadaDoLote } from "@/tests/helpers/setting-da-organizacao";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";

function montarMundo(storedProposals: Record<string, unknown> = {}) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER_ID, idioma: "pt-BR" },
    org: { orgId: ORG_ID },
  } as never);

  let gravado: Record<string, unknown> | null = null;
  let settings: Record<string, unknown> = { proposals: storedProposals };
  const rpcs: Array<{ nome: string; args: ChamadaDoLote }> = [];
  const client = {
    // D-132: os campos vão às próprias folhas numa chamada só da função em lote.
    rpc: async (nome: string, args: ChamadaDoLote) => {
      rpcs.push({ nome, args });
      if (nome !== "fn_atualizar_settings_da_organizacao_em_lote") throw new Error(`rpc inesperada: ${nome}`);
      settings = aplicarLote(settings, args.p_pares);
      gravado = settings.proposals as Record<string, unknown>;
      return { data: 1, error: null };
    },
    from: (tabela: string) => {
      if (tabela !== "organizations") throw new Error(`tabela não mockada: ${tabela}`);
      return {
        select: () => ({
          eq: () => ({
            single: async () => ({ data: { settings }, error: null }),
          }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: async () => {
            gravado = (patch.settings as { proposals: Record<string, unknown> }).proposals;
            return { error: null };
          },
        }),
      };
    },
  };
  vi.mocked(createClient).mockResolvedValue(client as never);
  vi.mocked(createAdminClient).mockReturnValue(client as never);

  return {
    get gravado() {
      return gravado;
    },
    rpcs,
    async GET() {
      const { GET } = await import("./route");
      const res = await GET();
      return { status: res.status, body: await res.clone().json() };
    },
    async PATCH(corpo: unknown) {
      const { PATCH } = await import("./route");
      const res = await PATCH(
        new NextRequest("http://localhost/api/v1/settings/proposals", {
          method: "PATCH",
          body: JSON.stringify(corpo),
          headers: { "content-type": "application/json" },
        }),
      );
      return { status: res.status, body: await res.clone().json() };
    },
  };
}

describe("GET /api/v1/settings/proposals", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("sem followup_dias gravado: devolve o default 3 (N2)", async () => {
    const mundo = montarMundo({ enabled: true, default_valid_days: 15, default_conditions: null });
    const res = await mundo.GET();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ followup_dias: 3 });
  });

  it("com followup_dias gravado: devolve o valor", async () => {
    const mundo = montarMundo({ enabled: true, default_valid_days: 15, default_conditions: null, followup_dias: 7 });
    const res = await mundo.GET();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ followup_dias: 7 });
  });
});

describe("PATCH /api/v1/settings/proposals", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("grava followup_dias (N2)", async () => {
    const mundo = montarMundo({ enabled: true, default_valid_days: 15, default_conditions: null });
    const res = await mundo.PATCH({ enabled: true, default_valid_days: 15, default_conditions: null, followup_dias: 7 });
    expect(res.status).toBe(200);
    expect(mundo.gravado).toMatchObject({ followup_dias: 7 });
  });

  it("tela antiga sem followup_dias no body: 200, não 422 — e preserva o valor já gravado", async () => {
    const mundo = montarMundo({ enabled: true, default_valid_days: 15, default_conditions: null, followup_dias: 7 });
    const res = await mundo.PATCH({ enabled: true, default_valid_days: 20, default_conditions: null });
    expect(res.status).toBe(200);
    expect(mundo.gravado).toMatchObject({ default_valid_days: 20, followup_dias: 7 });
  });

  it("grava cada campo na própria folha, numa chamada só, e nunca manda modelos_ocultos nem outras chaves (D-132)", async () => {
    const mundo = montarMundo({ followup_dias: 7, modelos_ocultos: ["padrao"] });
    const res = await mundo.PATCH({ enabled: true, default_valid_days: 20, default_conditions: "Pix" });
    expect(res.status).toBe(200);
    // UMA chamada com todos os pares: falha no meio não deixa metade gravada.
    expect(mundo.rpcs).toEqual([
      {
        nome: "fn_atualizar_settings_da_organizacao_em_lote",
        args: {
          p_org: ORG_ID,
          p_pares: [
            { caminho: ["proposals", "enabled"], valor: true },
            { caminho: ["proposals", "default_valid_days"], valor: 20 },
            { caminho: ["proposals", "default_conditions"], valor: "Pix" },
          ],
        },
      },
    ]);
    expect(JSON.stringify(mundo.rpcs)).not.toContain("modelos_ocultos");
    expect(mundo.gravado).toEqual({
      followup_dias: 7,
      modelos_ocultos: ["padrao"],
      enabled: true,
      default_valid_days: 20,
      default_conditions: "Pix",
    });
  });

  it("followup_dias inválido (negativo): 422, nada gravado", async () => {
    const mundo = montarMundo({});
    const res = await mundo.PATCH({ enabled: true, default_valid_days: 15, default_conditions: null, followup_dias: -1 });
    expect(res.status).toBe(422);
    expect(mundo.gravado).toBeNull();
  });
});

describe("módulo Propostas desligado na INSTALAÇÃO (doc 79)", () => {
  it("⭐ GET e PATCH: 404 — nenhuma empresa vê nem liga, e nada é gravado", async () => {
    vi.mocked(moduloLigado).mockResolvedValue(false);
    const mundo = montarMundo({ enabled: false, default_valid_days: 15, default_conditions: null });
    expect((await mundo.GET()).status).toBe(404);
    const res = await mundo.PATCH({ enabled: true, default_valid_days: 15, default_conditions: null });
    expect(res.status).toBe(404);
    expect(mundo.gravado).toBeNull();
    expect(moduloLigado).toHaveBeenCalledWith(expect.anything(), "propostas");
    vi.mocked(moduloLigado).mockResolvedValue(true);
  });
});
