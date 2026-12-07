/**
 * Nome do encarregado (DPO) ao lado do e-mail.
 *
 * Comportamento: (1) salvar o nome grava na organização da sessão e audita; (2)
 * agente não edita; (3) o PDF de LGPD (em lgpd-pdf-controlador.test.tsx) e as páginas mostram "Nome <e-mail>"; (4)
 * sem nome, só o e-mail, como sempre; (5) o nome é da organização e não acompanha
 * o e-mail de piso da instalação.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const h = vi.hoisted(() => ({
  papel: "admin" as "admin" | "agent",
  updates: [] as Array<{ patch: Record<string, unknown>; orgId: string }>,
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: Record<string, unknown>) => {
    h.audits.push(e);
  }),
}));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarOrg: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: () => null }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    is_platform_admin: false,
    support: null,
    idioma: "pt-BR",
  }),
  resolveActiveOrg: async () => ({ orgId: ORG, role: h.papel }),
  mfaEmDivida: async () => false,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      // A conferência de troca de país (Stripe, 1130) lê o país atual: o mesmo BR do formulário, então não há troca.
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { country: "BR" }, error: null }) }) }),
      update: (patch: Record<string, unknown>) => ({
        eq: async (_col: string, orgId: string) => {
          h.updates.push({ patch, orgId });
          return { error: null };
        },
      }),
    }),
    rpc: () => ({ then: (f: (r: { error: null }) => void) => f({ error: null }) }),
  }),
}));

import { EncarregadoDeDados } from "@/components/legal/EncarregadoDeDados";
import { updateTenant } from "@/app/actions/settings/updateTenant";
import { resolverEncarregado, textoDoEncarregado } from "@/lib/lgpd/encarregado";

const DADOS = {
  display_name: "Clínica",
  legal_name: "Clínica Bem Viver LTDA",
  cnpj: null,
  country: "BR",
  timezone: "America/Sao_Paulo",
  locale: "pt-BR",
  currency: "BRL",
  media_retention_days: 365,
  media_retention_enforced: true,
  dpo_email: "dpo@bv.test",
  dpo_name: "Maria Souza",
  privacy_policy_url: null,
} as never;

beforeEach(() => {
  h.papel = "admin";
  h.updates = [];
  h.audits = [];
});

describe("salvar o nome do encarregado", () => {
  it("grava na organização da sessão e audita o campo", async () => {
    const r = await updateTenant(DADOS);
    expect(r).toEqual({ ok: true });
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]!.orgId).toBe(ORG);
    expect(h.updates[0]!.patch.dpo_name).toBe("Maria Souza");
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ action: "org.updated", organizationId: ORG });
    expect((h.audits[0]!.metadata as { fields_changed: string[] }).fields_changed).toContain("dpo_name");
  });

  it("nome vazio vira null (apaga o nome)", async () => {
    await updateTenant({ ...(DADOS as object), dpo_name: "" } as never);
    expect(h.updates[0]!.patch.dpo_name).toBeNull();
  });

  it("agente não edita: recusa e não grava", async () => {
    h.papel = "agent";
    const r = await updateTenant(DADOS);
    expect(r).toMatchObject({ ok: false, error: "forbidden_role" });
    expect(h.updates).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });
});

describe("como o encarregado é escrito", () => {
  it("com nome: Nome <e-mail>; sem nome: só o e-mail", () => {
    expect(textoDoEncarregado("Maria Souza", "dpo@bv.test")).toBe("Maria Souza <dpo@bv.test>");
    expect(textoDoEncarregado(null, "dpo@bv.test")).toBe("dpo@bv.test");
    expect(textoDoEncarregado("  ", "dpo@bv.test")).toBe("dpo@bv.test");
  });

  it("o nome é da organização: não acompanha o e-mail de piso da instalação", () => {
    expect(
      resolverEncarregado({ nomeDaOrganizacao: "Maria", emailDaOrganizacao: "d@o.test", emailDaInstalacao: "p@i.test" }),
    ).toEqual({ nome: "Maria", email: "d@o.test" });
    expect(
      resolverEncarregado({ nomeDaOrganizacao: "Maria", emailDaOrganizacao: null, emailDaInstalacao: "p@i.test" }),
    ).toEqual({ nome: null, email: "p@i.test" });
  });

  it("a página pública mostra o nome com o e-mail em link, e sem nome só o link", () => {
    const com = renderToStaticMarkup(<EncarregadoDeDados nome="Maria Souza" email="dpo@bv.test" />);
    expect(com).toContain("Maria Souza &lt;");
    expect(com).toContain('href="mailto:dpo@bv.test"');
    const sem = renderToStaticMarkup(<EncarregadoDeDados nome={null} email="dpo@bv.test" />);
    expect(sem).not.toContain("&lt;");
    expect(sem).toContain("dpo@bv.test");
  });
});
