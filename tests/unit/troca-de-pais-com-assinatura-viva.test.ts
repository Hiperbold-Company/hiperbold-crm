/**
 * 1130 (D-253), achado 1b da auditoria: trocar o país com assinatura viva (Stripe ou Asaas) é recusado no
 * servidor. O país decide o gateway de quem ainda não assinou; trocar com assinatura viva abria a segunda
 * assinatura no outro gateway (cobrança em dobro). O núcleo é `atualizarDadosDaEmpresa`, por onde passam a
 * action `updateTenant`, a rota `PATCH /api/v1/settings/organizacao` e as tools MCP.
 *
 * O banco é um dublê em memória do cliente Supabase (dependência externa); a regra testada é a do produto.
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
  contrato: Record<string, string | null> | null;
  erroNoContrato?: boolean;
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
            if (tabela === "billing_contracts") {
              return estado.erroNoContrato ? { data: null, error: { code: "500" } } : { data: estado.contrato, error: null };
            }
            return { data: null, error: null };
          },
        }),
      }),
      update: (linha: Record<string, unknown>) => {
        atualizado = linha;
        return { eq: async () => ({ error: null }) };
      },
    }),
    rpc: () => Promise.resolve({ error: null }),
  };
}

const SEM_ASSINATURA = {
  stripe_subscription_id: null,
  stripe_assinatura_encerrada_em: null,
  asaas_subscription_id: null,
  asaas_assinatura_encerrada_em: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  atualizado = null;
  estado = { country: "US", contrato: { ...SEM_ASSINATURA } };
  vi.mocked(createAdminClient).mockReturnValue(adminFalso() as never);
});

async function trocar(pais: string | null, extra: Record<string, unknown> = {}) {
  return atualizarDadosDaEmpresa(adminFalso() as never, ORG, { country: pais, ...extra } as never, { actorUserId: "u1" });
}

describe("atualizarDadosDaEmpresa: troca de país com assinatura viva", () => {
  it("cenário B: assinou pela Stripe e tenta voltar para BR: recusado, nada gravado", async () => {
    estado.contrato = { ...SEM_ASSINATURA, stripe_subscription_id: "sub_1" };
    expect(await trocar("BR")).toEqual({ ok: false, error: ERRO_PAIS_COM_ASSINATURA_VIVA });
    expect(atualizado).toBeNull();
  });

  it("assinatura do Asaas viva também trava a troca (BR para US)", async () => {
    estado = { country: null, contrato: { ...SEM_ASSINATURA, asaas_subscription_id: "sub_asaas" } };
    expect(await trocar("US")).toEqual({ ok: false, error: ERRO_PAIS_COM_ASSINATURA_VIVA });
    expect(atualizado).toBeNull();
  });

  it("sem assinatura viva (nenhuma, ou encerrada) a troca passa", async () => {
    expect(await trocar("BR")).toEqual({ ok: true });
    expect(atualizado).toMatchObject({ country: "BR" });

    atualizado = null;
    estado.contrato = { ...SEM_ASSINATURA, stripe_subscription_id: "sub_1", stripe_assinatura_encerrada_em: "2026-12-01T00:00:00Z" };
    expect(await trocar("BR")).toEqual({ ok: true });
    expect(atualizado).toMatchObject({ country: "BR" });
  });

  it("o formulário manda o país em todo salvar: o MESMO país (nulo e BR são iguais) com assinatura viva não trava as outras edições", async () => {
    estado = { country: null, contrato: { ...SEM_ASSINATURA, asaas_subscription_id: "sub_asaas" } };
    expect(await trocar("BR", { display_name: "Loja 2" })).toEqual({ ok: true });
    expect(atualizado).toMatchObject({ display_name: "Loja 2" });
  });

  it("leitura do contrato que falha recusa (nunca troca às cegas)", async () => {
    estado.erroNoContrato = true;
    const r = await trocar("BR");
    expect(r.ok).toBe(false);
    expect(atualizado).toBeNull();
  });
});

describe("updateTenant: a recusa chega à tela com mensagem em pt-BR (traduzida pela tela)", () => {
  it("devolve MENSAGEM_PAIS_COM_ASSINATURA_VIVA, não o código", async () => {
    estado.contrato = { ...SEM_ASSINATURA, stripe_subscription_id: "sub_1" };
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
