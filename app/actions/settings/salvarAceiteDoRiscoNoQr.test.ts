import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ escrita: vi.fn(), gravar: vi.fn(), audit: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: h.audit, auditConfirmado: vi.fn() }));
vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({ escritaDeAdminOuRecusa: h.escrita }));
vi.mock("@/lib/instalacao/config", () => ({ gravarPelaTela: h.gravar }));

import { salvarAceiteDoRiscoNoQr } from "./salvarAceiteDoRiscoNoQr";

beforeEach(() => {
  vi.clearAllMocks();
  h.escrita.mockResolvedValue({ ok: true, ctx: { user: { id: "admin-1" } } });
  h.gravar.mockResolvedValue({ ok: true });
});

describe("salvar o aviso de risco da instalação", () => {
  it("grava o texto antes de ligar a exigência, e registra", async () => {
    expect(await salvarAceiteDoRiscoNoQr({ exigir: true, texto: " Meu aviso. " })).toEqual({ ok: true });
    expect(h.gravar.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ["TEXTO_ACEITE_DO_RISCO_NO_QR", "Meu aviso."],
      ["EXIGIR_ACEITE_DO_RISCO_NO_QR", "ligado"],
    ]);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("texto em branco ou longo demais não grava nada", async () => {
    expect(await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "  " })).toEqual({ ok: false, error: "invalid_input" });
    expect(await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "a".repeat(2001) })).toMatchObject({ ok: false });
    expect(h.gravar).not.toHaveBeenCalled();
  });

  it("falha no texto: a exigência não é ligada", async () => {
    h.gravar.mockResolvedValueOnce({ ok: false });
    expect(await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "x" })).toEqual({ ok: false, error: "write_failed" });
    expect(h.gravar).toHaveBeenCalledTimes(1);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("quem só lê não grava", async () => {
    h.escrita.mockResolvedValue({ ok: false, error: "platform_admin_read_only" });
    expect((await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "x" })).ok).toBe(false);
    expect(h.gravar).not.toHaveBeenCalled();
  });
});
