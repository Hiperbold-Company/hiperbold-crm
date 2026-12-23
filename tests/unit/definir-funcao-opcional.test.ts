/**
 * A FUNÇÃO OPCIONAL DA EMPRESA ("Registrar venda" é a primeira): a régua que lê a chave e a action que
 * a grava. As guardas de papel e de suporte são as de verdade; o dublê é só a sessão e o banco.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { aplicarLote, type ChamadaDoLote } from "@/tests/helpers/setting-da-organizacao";

const ORG = "22222222-2222-4222-8222-222222222222";
const EU = "11111111-1111-4111-8111-111111111111";

const estado = vi.hoisted(() => ({
  papel: "admin",
  user: null as Record<string, unknown> | null,
  temOrg: true,
  mfa: false,
  falhar: false,
  settings: {} as Record<string, unknown>,
  orgs: [] as unknown[],
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => estado.user,
  resolveActiveOrg: async () => (estado.temOrg ? { orgId: ORG, role: estado.papel } : null),
  mfaEmDivida: async () => estado.mfa,
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (nome: string, args: ChamadaDoLote & { p_org: string }) => {
      if (nome !== "fn_atualizar_settings_da_organizacao_em_lote") throw new Error(`rpc inesperada: ${nome}`);
      estado.orgs.push(args.p_org);
      if (estado.falhar) return { data: null, error: { message: "falha simulada" } };
      estado.settings = aplicarLote(estado.settings, args.p_pares);
      return { data: 1, error: null };
    },
  }),
}));

import { revalidatePath } from "next/cache";

import { definirFuncaoOpcional } from "@/app/actions/settings/definirFuncaoOpcional";
import { audit } from "@/lib/audit";
import { registrarVendaLigado } from "@/lib/schemas/settings";

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(estado, {
    papel: "admin",
    user: { id: EU, is_platform_admin: false, support: null },
    temOrg: true,
    mfa: false,
    falhar: false,
    settings: { routing: { modo: "x" }, crm: { cliente_pela_venda: true } },
    orgs: [],
  });
});

describe("registrarVendaLigado", () => {
  it.each([
    ["true", { crm: { registrar_venda: true } }, true],
    ["true ao lado de uma chave torta", { crm: { registrar_venda: true, pos_venda_dias: "x" } }, true],
    ["false", { crm: { registrar_venda: false } }, false],
    ["ausente", { crm: {} }, false],
    ["sem crm", {}, false],
    ["o texto true", { crm: { registrar_venda: "true" } }, false],
    ["número", { crm: { registrar_venda: 1 } }, false],
    ["crm em lista", { crm: [true] }, false],
    ["crm em texto", { crm: "registrar_venda" }, false],
    ["settings nulo", null, false],
    ["settings em lista", [], false],
  ])("%s", (_nome, settings, esperado) => {
    expect(registrarVendaLigado(settings)).toBe(esperado);
  });
});

describe("definirFuncaoOpcional", () => {
  it("admin liga e desliga: grava só a chave da função, audita e atualiza as telas", async () => {
    expect(await definirFuncaoOpcional({ id: "registrar_venda", ligado: true })).toEqual({ ok: true, ligado: true });
    expect(estado.settings).toEqual({ routing: { modo: "x" }, crm: { cliente_pela_venda: true, registrar_venda: true } });
    expect(registrarVendaLigado(estado.settings)).toBe(true);
    expect(audit).toHaveBeenCalledWith({
      action: "crm.funcao_opcional_alterada", actorUserId: EU, organizationId: ORG,
      resourceType: "organization", resourceId: ORG, metadata: { funcao: "registrar_venda", ligado: true },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/app/settings/recursos");
    expect(revalidatePath).toHaveBeenCalledWith("/app", "layout");
    expect(await definirFuncaoOpcional({ id: "registrar_venda", ligado: false })).toEqual({ ok: true, ligado: false });
    expect(registrarVendaLigado(estado.settings)).toBe(false);
  });

  it("a organização vem da sessão, mesmo com outra na entrada", async () => {
    await definirFuncaoOpcional({ id: "registrar_venda", ligado: true, organization_id: "outra", orgId: "outra" } as never);
    expect(estado.orgs).toEqual([ORG]);
  });

  it.each<[string, () => void, string]>([
    ["gerente", () => (estado.papel = "manager"), "forbidden_role"],
    ["atendente", () => (estado.papel = "agent"), "forbidden_role"],
    [
      "suporte só leitura, mesmo com papel admin",
      () => (estado.user = { id: EU, is_platform_admin: true, support: { status: "active", access_mode: "support_readonly", organization_id: ORG } }),
      "forbidden_role",
    ],
    ["sem sessão", () => (estado.user = null), "unauthenticated"],
    ["sem empresa ativa", () => (estado.temOrg = false), "forbidden_tenant"],
    ["segundo fator em dívida", () => (estado.mfa = true), "mfa_required"],
  ])("recusa %s sem gravar nem auditar", async (_nome, preparar, erro) => {
    preparar();
    expect(await definirFuncaoOpcional({ id: "registrar_venda", ligado: true })).toEqual({ ok: false, error: erro });
    expect(estado.orgs).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    ["id fora da lista", { id: "cliente_pela_venda", ligado: true }],
    ["caminho no lugar do id", { id: "crm.registrar_venda", ligado: true }],
    ["nome herdado de objeto", { id: "constructor", ligado: true }],
    ["ligado em texto", { id: "registrar_venda", ligado: "true" }],
    ["sem corpo", null],
  ])("recusa %s", async (_nome, entrada) => {
    expect(await definirFuncaoOpcional(entrada as never)).toEqual({ ok: false, error: "validation_failed" });
    expect(estado.orgs).toEqual([]);
  });

  it("o banco falha: erro_ao_gravar, sem auditoria", async () => {
    estado.falhar = true;
    expect(await definirFuncaoOpcional({ id: "registrar_venda", ligado: true })).toEqual({ ok: false, error: "erro_ao_gravar" });
    expect(audit).not.toHaveBeenCalled();
  });
});
