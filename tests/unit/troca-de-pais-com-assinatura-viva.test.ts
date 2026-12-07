/**
 * 1130 (D-253), achado 1b da auditoria: trocar o país com assinatura viva (Stripe ou Asaas) é recusado no
 * servidor. O país decide o gateway de quem ainda não assinou; trocar com assinatura viva abria a segunda
 * assinatura no outro gateway (cobrança em dobro). O núcleo é `atualizarDadosDaEmpresa`, por onde passam a
 * action `updateTenant`, a rota `PATCH /api/v1/settings/organizacao` e as tools MCP.
 *
 * Reauditoria: período pago vigente (Pix anual, parcelado) e pedido de assinatura com cobrança em aberto também
 * impedem. A régua mora no banco (`fn_billing_impedimento_de_troca_de_gateway`, provada no invariante
 * planos-stripe); aqui o dublê do Supabase devolve o que o banco diria, e o que se testa é a decisão da porta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(),
  resolveActiveOrg: vi.fn(),
  mfaEmDivida: vi.fn(async () => false),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { MENSAGEM_PAIS_COM_ASSINATURA_VIVA } from "@/lib/billing/stripe/provedor";
import { atualizarDadosDaEmpresa, ERRO_PAIS_COM_ASSINATURA_VIVA } from "@/lib/organizacao/configuracao";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG = "22222222-2222-4222-8222-222222222222";

interface Estado {
  country: string | null;
  /** O que `fn_billing_impedimento_de_troca_de_gateway` devolveria. */
  impedimento: string | null;
  erroNoImpedimento?: boolean;
}

let estado: Estado;
let atualizado: Record<string, unknown> | null;

function adminFalso() {
  return {
    from: (tabela: string) => ({
      select: () => ({
        eq: (_c: string, valor: string) => ({
          maybeSingle: async () => {
            if (valor !== ORG) return { data: null, error: null };
            if (tabela === "organizations") return { data: { country: estado.country }, error: null };
            return { data: null, error: null };
          },
        }),
      }),
      update: (linha: Record<string, unknown>) => {
        atualizado = linha;
        return { eq: async () => ({ error: null }) };
      },
    }),
    rpc: (nome: string, args: Record<string, unknown>) => {
      rpcs.push({ nome, args });
      if (nome === "fn_billing_impedimento_de_troca_de_gateway") {
        return Promise.resolve(estado.erroNoImpedimento ? { data: null, error: { code: "500" } } : { data: estado.impedimento, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
}

let rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];

beforeEach(() => {
  vi.clearAllMocks();
  atualizado = null;
  rpcs = [];
  estado = { country: "US", impedimento: null };
  vi.mocked(createAdminClient).mockReturnValue(adminFalso() as never);
});

async function trocar(pais: string | null, extra: Record<string, unknown> = {}) {
  return atualizarDadosDaEmpresa(adminFalso() as never, ORG, { country: pais, ...extra } as never, { actorUserId: "u1" });
}

describe("atualizarDadosDaEmpresa: troca de país com assinatura viva", () => {
  it.each([
    ["cenário B: assinou pela Stripe e tenta voltar para BR", "US", "BR", "assinatura_viva"],
    ["assinatura do Asaas viva, BR para US", null, "US", "assinatura_viva"],
    ["Pix anual (ou parcelado) com período pago vigente, BR para US", null, "US", "periodo_pago_vigente"],
    ["pedido de assinatura do Asaas com cobrança em aberto, BR para US", "BR", "US", "pedido_de_assinatura_aberto"],
  ] as const)("%s: recusado, nada gravado", async (_r, atual, novo, impedimento) => {
    estado = { country: atual, impedimento };
    expect(await trocar(novo)).toEqual({ ok: false, error: ERRO_PAIS_COM_ASSINATURA_VIVA });
    expect(atualizado).toBeNull();
    expect(rpcs).toContainEqual({ nome: "fn_billing_impedimento_de_troca_de_gateway", args: { p_org: ORG } });
  });

  it("nada impede: a troca passa", async () => {
    expect(await trocar("BR")).toEqual({ ok: true });
    expect(atualizado).toMatchObject({ country: "BR" });
  });

  it("o formulário manda o país em todo salvar: o MESMO país (nulo e BR são iguais) não consulta o impedimento nem trava as outras edições", async () => {
    estado = { country: null, impedimento: "assinatura_viva" };
    expect(await trocar("BR", { display_name: "Loja 2" })).toEqual({ ok: true });
    expect(atualizado).toMatchObject({ display_name: "Loja 2" });
    expect(rpcs.some((r) => r.nome === "fn_billing_impedimento_de_troca_de_gateway")).toBe(false);
  });

  it("leitura do impedimento que falha recusa (nunca troca às cegas)", async () => {
    estado.erroNoImpedimento = true;
    const r = await trocar("BR");
    expect(r.ok).toBe(false);
    expect(atualizado).toBeNull();
  });
});

describe("updateTenant: a recusa chega à tela com mensagem em pt-BR (traduzida pela tela)", () => {
  it("devolve MENSAGEM_PAIS_COM_ASSINATURA_VIVA, não o código", async () => {
    estado.impedimento = "assinatura_viva";
    vi.mocked(loadAuthUser).mockResolvedValue({ id: "u1", is_platform_admin: false } as never);
    vi.mocked(resolveActiveOrg).mockResolvedValue({ orgId: ORG, role: "admin" } as never);
    const { updateTenant } = await import("@/app/actions/settings/updateTenant");

    const r = await updateTenant({
      display_name: "Loja",
      legal_name: "Loja LLC",
      cnpj: null,
      country: "BR",
      timezone: "America/Sao_Paulo",
      locale: "pt-BR",
      currency: "BRL",
      media_retention_days: 365,
      media_retention_enforced: true,
      dpo_email: null,
      privacy_policy_url: null,
    } as never);

    expect(r).toEqual({ ok: false, error: MENSAGEM_PAIS_COM_ASSINATURA_VIVA });
    expect(atualizado).toBeNull();
  });
});
