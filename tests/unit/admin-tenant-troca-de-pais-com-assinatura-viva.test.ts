/**
 * A gestão de tenants do admin da plataforma (`PATCH /api/v1/admin/tenants/[id]`) passa pela MESMA
 * trava de troca de país que a tela do cliente, a API e o MCP (1130, D-253): empresa com assinatura
 * viva, período pago vigente ou cobrança em aberto não troca de país, senão a cobrança fica no
 * provedor errado. Mesmo código (`state_conflict`, 409) e mesma mensagem.
 *
 * O dublê é só do Supabase (devolve o que o banco diria, inclusive o rpc do impedimento) e da
 * autenticação; a trava e a gravação rodam de verdade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarOrg: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: vi.fn(async () => ({ user: { id: "pa1" }, platformAdmin: { scope: "full" } })),
  requirePlatformAdminEscrita: vi.fn(async () => ({ user: { id: "pa1" }, platformAdmin: { scope: "full" } })),
  falhaDaEscritaDePlatformAdmin: vi.fn(() => new Response(null, { status: 403 })),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { MENSAGEM_PAIS_COM_ASSINATURA_VIVA } from "@/lib/billing/stripe/provedor";
import { createAdminClient } from "@/lib/supabase/admin";
import { PATCH } from "@/app/api/v1/admin/tenants/[id]/route";

const ORG = "33333333-3333-4333-8333-333333333333";

interface Estado {
  country: string | null;
  impedimento: string | null;
  erroNoImpedimento?: boolean;
}

let estado: Estado;
let atualizado: Record<string, unknown> | null;
let rpcs: string[];

function adminFalso() {
  return {
    from: (tabela: string) => ({
      select: () => ({
        eq: (_c: string, valor: string) => ({
          maybeSingle: async () => {
            if (tabela !== "organizations" || valor !== ORG) return { data: null, error: null };
            return { data: { id: ORG, slug: "loja", country: estado.country }, error: null };
          },
        }),
      }),
      update: (linha: Record<string, unknown>) => {
        atualizado = linha;
        return { eq: async () => ({ error: null }) };
      },
    }),
    rpc: (nome: string) => {
      rpcs.push(nome);
      if (nome === "fn_billing_impedimento_de_troca_de_gateway") {
        return Promise.resolve(
          estado.erroNoImpedimento ? { data: null, error: { code: "500" } } : { data: estado.impedimento, error: null },
        );
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
}

function corpo(country: string | null) {
  return {
    display_name: "Loja",
    legal_name: "Loja LLC",
    cnpj: null,
    country,
    timezone: "America/Sao_Paulo",
    locale: "pt-BR",
    currency: "BRL",
    media_retention_days: 365,
    media_retention_enforced: true,
    dpo_email: null,
    dpo_name: null,
    privacy_policy_url: null,
  };
}

async function patch(country: string | null) {
  const req = new Request(`http://localhost/api/v1/admin/tenants/${ORG}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo(country)),
  });
  return PATCH(req as never, { params: Promise.resolve({ id: ORG }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  atualizado = null;
  rpcs = [];
  estado = { country: "US", impedimento: null };
  vi.mocked(createAdminClient).mockReturnValue(adminFalso() as never);
});

describe("PATCH /api/v1/admin/tenants/[id]: troca de país com contrato vivo", () => {
  it.each(["assinatura_viva", "periodo_pago_vigente", "pedido_de_assinatura_aberto"])(
    "%s: 409 state_conflict com a mensagem da tela do cliente, nada gravado",
    async (impedimento) => {
      estado = { country: "US", impedimento };
      const res = await patch("BR");
      expect(res.status).toBe(409);
      const json = (await res.json()) as { error: { code: string; message: string } };
      expect(json.error.code).toBe("state_conflict");
      expect(json.error.message).toBe(MENSAGEM_PAIS_COM_ASSINATURA_VIVA);
      expect(atualizado).toBeNull();
      expect(rpcs).toContain("fn_billing_impedimento_de_troca_de_gateway");
    },
  );

  it("nada impede: a troca grava", async () => {
    const res = await patch("BR");
    expect(res.status).toBe(200);
    expect(atualizado).toMatchObject({ country: "BR" });
  });

  it("o mesmo país (nulo e BR são iguais) não consulta o impedimento e grava o resto", async () => {
    estado = { country: null, impedimento: "assinatura_viva" };
    const res = await patch("BR");
    expect(res.status).toBe(200);
    expect(atualizado).toMatchObject({ display_name: "Loja" });
    expect(rpcs).not.toContain("fn_billing_impedimento_de_troca_de_gateway");
  });

  it("leitura do impedimento que falha recusa com 500, nunca troca às cegas", async () => {
    estado = { country: "US", impedimento: null, erroNoImpedimento: true };
    const res = await patch("BR");
    expect(res.status).toBe(500);
    expect(atualizado).toBeNull();
  });
});
