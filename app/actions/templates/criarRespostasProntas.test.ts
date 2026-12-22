import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: vi.fn(),
  org: vi.fn(),
  mfa: vi.fn(),
  suporte: vi.fn(),
  listar: vi.fn(),
  lote: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: h.user, resolveActiveOrg: h.org, mfaEmDivida: h.mfa }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: h.suporte }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/operacao/respostas-prontas", () => ({ listarRespostasProntas: h.listar }));
vi.mock("@/lib/operacao/respostas-prontas-em-lote", async () => {
  const { z } = await import("zod");
  return {
    criarRespostasEmLote: h.lote,
    respostasEscolhidasSchema: z.array(z.object({ titulo: z.string(), texto: z.string().min(1), atalho: z.string() })).min(1),
  };
});

import { criarRespostasProntas } from "./criarRespostasProntas";

const ITENS = [{ titulo: "Oi", texto: "Olá!", atalho: "oi" }];

beforeEach(() => {
  vi.clearAllMocks();
  h.user.mockResolvedValue({ id: "u1", support: null });
  h.org.mockResolvedValue({ orgId: "org-1", role: "manager" });
  h.mfa.mockResolvedValue(false);
  h.suporte.mockReturnValue(null);
  h.listar.mockResolvedValue([]);
  h.lote.mockResolvedValue({ criadas: 1, semAtalho: 0 });
});

describe("criar as respostas prontas pela tela Respostas rápidas", () => {
  it("gerente com a lista vazia cria na empresa da sessão", async () => {
    expect(await criarRespostasProntas(ITENS)).toEqual({ ok: true, criadas: 1, semAtalho: 0 });
    expect(h.lote).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-1", actor: { type: "user", id: "u1", role: "manager" } }),
      ITENS,
      "u1",
    );
  });

  it("empresa que já tem respostas: não cria nada", async () => {
    h.listar.mockResolvedValue([{ id: "1" }]);
    expect(await criarRespostasProntas(ITENS)).toEqual({ ok: true, criadas: 0, semAtalho: 0 });
    expect(h.lote).not.toHaveBeenCalled();
  });

  it.each([
    ["sem sessão", () => h.user.mockResolvedValue(null)],
    ["atendente", () => h.org.mockResolvedValue({ orgId: "org-1", role: "agent" })],
    ["suporte temporário", () => h.suporte.mockReturnValue("support_readonly")],
    ["segundo fator pendente", () => h.mfa.mockResolvedValue(true)],
  ])("%s: recusado, sem criar", async (_nome, preparar) => {
    preparar();
    expect(await criarRespostasProntas(ITENS)).toEqual({ ok: false, error: "forbidden" });
    expect(h.lote).not.toHaveBeenCalled();
  });
});
