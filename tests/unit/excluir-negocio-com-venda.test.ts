// @vitest-environment node
/**
 * Excluir negócio com venda registrada (migration 1305): só o gerente para cima, e a auditoria guarda o que
 * foi embora. A exclusão de um cartão e a do lote passam pela mesma rota. A garantia no banco está em
 * `tests/invariants/vendas-do-negocio.test.ts`.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: vi.fn(() => false) }));

import { POST } from "@/app/api/v1/leads/bulk/route";

const ORG = "22222222-2222-4222-8222-222222222222";
const SEM_VENDA = "44444444-4444-4444-8444-444444444441";
const COM_VENDA = "44444444-4444-4444-8444-444444444442";

let negocios: Array<Record<string, unknown>>;
let vendas: Array<Record<string, unknown>>;
let erroDoBanco: { code: string; message: string } | null;

/** Aplica `eq` e `in` de verdade; `delete` tira a linha. */
function cliente() {
  return {
    rpc: async () => ({ data: null, error: null }),
    from(tabela: string) {
      const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
      let apagar = false;
      const q = {
        select: () => q,
        delete: () => ((apagar = true), q),
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
        in: (c: string, vs: unknown[]) => (filtros.push((l) => vs.includes(l[c])), q),
        then: (ok: (r: unknown) => unknown) => {
          const fonte = tabela === "crm_leads" ? negocios : vendas;
          const alvo = fonte.filter((l) => filtros.every((f) => f(l)));
          if (apagar && erroDoBanco) return Promise.resolve(ok({ data: null, error: erroDoBanco }));
          if (apagar) negocios = negocios.filter((l) => !alvo.includes(l));
          return Promise.resolve(ok({ data: alvo, count: alvo.length, error: null }));
        },
      };
      return q;
    },
  };
}

async function excluir(papel: string, ids: string[]) {
  const org = { orgId: ORG, name: "Org", role: papel };
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user: { id: "u", idioma: "pt-BR" }, org } as never);
  vi.mocked(createClient).mockResolvedValue(cliente() as never);
  return POST(
    new NextRequest("http://local/api/v1/leads/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "delete", lead_ids: ids, params: {} }),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  erroDoBanco = null;
  const negocio = (id: string, extra: object) => ({ id, organization_id: ORG, status: "open", tags: [], currency: "BRL", ...extra });
  negocios = [
    negocio(SEM_VENDA, { value_cents: 900, valor_pelas_vendas: false }),
    negocio(COM_VENDA, { value_cents: 70_000, valor_pelas_vendas: true }),
  ];
  vendas = [1, 2].map((n) => ({ id: `v${n}`, organization_id: ORG, lead_id: COM_VENDA }));
});

describe("excluir negócio com venda registrada", () => {
  it("atendente: 403 que diz o motivo, nomeia o negócio e não apaga nada do lote", async () => {
    const res = await excluir("agent", [SEM_VENDA, COM_VENDA]);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatchObject({
      code: "negocio_com_venda_registrada",
      message: "Este negócio tem venda registrada. Só um gerente pode excluí-lo.",
      details: { lead_ids: [COM_VENDA] },
    });
    expect(negocios).toHaveLength(2);
    expect(audit).not.toHaveBeenCalled();
  });

  it("atendente continua excluindo o negócio sem venda, e a auditoria sai como antes", async () => {
    expect((await excluir("agent", [SEM_VENDA])).status).toBe(200);
    expect(negocios.map((n) => n.id)).toEqual([COM_VENDA]);
    expect(vi.mocked(audit).mock.calls[0]![0]!.metadata).not.toHaveProperty("vendas_apagadas");
  });

  it("gerente exclui, e a auditoria guarda quantidade e valor", async () => {
    expect((await excluir("manager", [SEM_VENDA, COM_VENDA])).status).toBe(200);
    expect(negocios).toHaveLength(0);
    expect(vi.mocked(audit).mock.calls[0]![0]!.metadata).toMatchObject({
      vendas_apagadas: { quantidade: 2, negocios: [{ lead_id: COM_VENDA, valor_cents: 70_000, currency: "BRL" }] },
    });
  });

  it("venda registrada entre a leitura e a exclusão: a recusa do banco vira a mesma mensagem, não 500", async () => {
    erroDoBanco = { code: "42501", message: "gatilho" };
    const res = await excluir("agent", [SEM_VENDA]);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("negocio_com_venda_registrada");
  });
});
