/**
 * PATCH /api/v1/ai/voz grava SÓ a chave da voz, pela função atômica do banco
 * (`fn_atualizar_setting_da_organizacao`, que trava a linha). Antes lia, mesclava e regravava
 * `settings` inteiro — e ignorava o erro da leitura, regravando `settings` só com `{ voz }`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const deps = vi.hoisted(() => ({
  support: vi.fn(),
  role: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: deps.rpc, from: deps.from }) }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));

import { PATCH } from "@/app/api/v1/ai/voz/route";

const ORG = "org-da-sessao";
const VOZ = "21m00Tcm4TlvDq8ikWAM";

function pedido(corpo: unknown) {
  return new NextRequest("http://localhost/api/v1/ai/voz", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  deps.support.mockResolvedValue(null);
  deps.role.mockResolvedValue({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG } });
  deps.rpc.mockResolvedValue({ data: 1, error: null });
  deps.from.mockImplementation(() => {
    throw new Error("o PATCH não pode ler/regravar organizations direto");
  });
});

describe("PATCH da voz — gravação atômica", () => {
  it("sem model_id no corpo, grava só voz.voice_id (preserva o modelo salvo)", async () => {
    const res = await PATCH(pedido({ voice_id: VOZ }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(deps.rpc).toHaveBeenCalledWith("fn_atualizar_setting_da_organizacao", {
      p_org: ORG,
      p_caminho: ["voz", "voice_id"],
      p_valor: VOZ,
    });
  });

  it("com model_id null explícito, grava o objeto voz inteiro sem o modelo", async () => {
    await PATCH(pedido({ voice_id: VOZ, model_id: null }));
    expect(deps.rpc).toHaveBeenCalledWith("fn_atualizar_setting_da_organizacao", {
      p_org: ORG,
      p_caminho: ["voz"],
      p_valor: { voice_id: VOZ },
    });
  });

  it("falha do banco devolve 500 e não audita", async () => {
    deps.rpc.mockResolvedValue({ data: null, error: { message: "fora do ar" } });
    const res = await PATCH(pedido({ voice_id: VOZ }));
    expect(res.status).toBe(500);
    expect(deps.audit).not.toHaveBeenCalled();
  });
});
