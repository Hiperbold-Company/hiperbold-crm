/**
 * As actions do link de pagamento (1266) com o e-mail de cobrança (1319). Bordas trocadas: a guarda de admin da
 * plataforma, a RPC do banco, a auditoria, o log e os cabeçalhos. Validação, adaptador e auditoria são os reais.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ escrita: vi.fn(), mfa: vi.fn(), rpc: vi.fn(), audit: vi.fn(), erro: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-request-id": "req-1" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: h.mfa }));
vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({ escritaDeAdminOuRecusa: h.escrita }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.exemplo.com" } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: h.erro, info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: h.rpc }) }));

import { gerarLinkDePagamentoDaEmpresa, salvarEmailDeCobrancaDoLink } from "./linkDePagamento";

const ORG = "11111111-1111-4111-8111-111111111111";
const LINK = "55555555-5555-4555-8555-555555555555";
const EMAIL = "financeiro@cliente.com";

beforeEach(() => {
  vi.resetAllMocks();
  h.escrita.mockResolvedValue({ ok: true, ctx: { user: { id: "dono" } } });
  h.mfa.mockResolvedValue(false);
});

describe("gerarLinkDePagamentoDaEmpresa", () => {
  it("grava o e-mail normalizado com o link, e a auditoria não leva o e-mail", async () => {
    h.rpc.mockResolvedValue({ data: [{ link_id: LINK, link_criado_em: "2026-12-29T12:00:00Z", revogados: 0 }], error: null });
    const r = await gerarLinkDePagamentoDaEmpresa({ organizationId: ORG, email: "  Financeiro@Cliente.com " });
    expect(r).toMatchObject({ ok: true, link: expect.stringMatching(/^https:\/\/crm\.exemplo\.com\/pagar\//) });
    expect(h.rpc).toHaveBeenCalledWith("fn_billing_link_de_pagamento_gerar", expect.objectContaining({ p_org: ORG, p_actor: "dono", p_email: EMAIL }));
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(EMAIL);
  });

  it.each(["", "   ", "sem-arroba", `${"a".repeat(250)}@b.co`])("e-mail inválido (%j): recusa sem tocar no banco", async (email) => {
    expect(await gerarLinkDePagamentoDaEmpresa({ organizationId: ORG, email })).toEqual({ ok: false, error: "Informe um e-mail válido." });
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe("salvarEmailDeCobrancaDoLink", () => {
  it("troca no link vivo e audita só que mudou, sem o e-mail", async () => {
    h.rpc.mockResolvedValue({ data: [{ link_id: LINK, mudou: true }], error: null });
    expect(await salvarEmailDeCobrancaDoLink({ organizationId: ORG, email: "Financeiro@Cliente.com" })).toEqual({ ok: true, email: EMAIL });
    expect(h.rpc).toHaveBeenCalledWith("fn_billing_link_de_pagamento_trocar_email", { p_org: ORG, p_email: EMAIL });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit.mock.calls[0]![0]).toMatchObject({
      action: "billing.payment_link_email_changed",
      actorUserId: "dono",
      organizationId: ORG,
      metadata: { link_id: LINK },
    });
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(EMAIL);
  });

  it("o mesmo e-mail: responde ok e não audita (nada mudou)", async () => {
    h.rpc.mockResolvedValue({ data: [{ link_id: LINK, mudou: false }], error: null });
    expect((await salvarEmailDeCobrancaDoLink({ organizationId: ORG, email: EMAIL })).ok).toBe(true);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("link revogado no meio: avisa, sem auditar", async () => {
    h.rpc.mockResolvedValue({ data: [], error: null });
    expect(await salvarEmailDeCobrancaDoLink({ organizationId: ORG, email: EMAIL })).toEqual({
      ok: false,
      error: "Esta empresa não tem mais um link ativo. Gere um novo.",
    });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("sem escrita de admin (suporte só leitura) ou com segundo fator pendente: não chega ao banco", async () => {
    h.escrita.mockResolvedValueOnce({ ok: false, error: "forbidden" });
    expect((await salvarEmailDeCobrancaDoLink({ organizationId: ORG, email: EMAIL })).ok).toBe(false);
    h.mfa.mockResolvedValueOnce(true);
    expect((await salvarEmailDeCobrancaDoLink({ organizationId: ORG, email: EMAIL })).ok).toBe(false);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("falha do banco: mensagem de erro, e o log não leva o e-mail", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "57014", message: `falhou com ${EMAIL}` } });
    expect((await salvarEmailDeCobrancaDoLink({ organizationId: ORG, email: EMAIL })).ok).toBe(false);
    expect(h.erro).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.erro.mock.calls)).not.toContain(EMAIL);
  });
});
