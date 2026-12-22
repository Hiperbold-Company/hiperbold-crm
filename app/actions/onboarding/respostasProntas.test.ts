import { beforeEach, describe, expect, it, vi } from "vitest";

/** Um banco em memória só do que a criação usa: o insert e o delete de `message_templates` são reais aqui. */
const h = vi.hoisted(() => ({
  estado: {} as Record<string, unknown>,
  linhas: [] as Array<Record<string, unknown>>,
  falharNo: 0,
  inseridas: 0,
  patch: vi.fn(),
  audit: vi.fn(),
  ctx: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/templates/midias-no-bucket", () => ({ apagarMidiasDoTemplate: vi.fn() }));
vi.mock("./_shared", () => ({
  requireOnboardingCtx: h.ctx,
  loadOnboardingState: async () => ({ state: h.estado, onboardedAt: null }),
  patchOnboardingState: h.patch,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      let filtrarId: string | null = null;
      let modo: "select" | "insert" | "delete" = "select";
      let nova: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {};
      const mesmo = () => q;
      Object.assign(q, {
        select: mesmo,
        order: mesmo,
        limit: mesmo,
        is: mesmo,
        not: async () => ({ data: h.linhas.filter((l) => l.shortcut), error: null }),
        eq: (coluna: string, valor: string) => {
          if (coluna === "id") filtrarId = valor;
          return q;
        },
        insert: (linha: Record<string, unknown>) => {
          modo = "insert";
          nova = linha;
          return q;
        },
        delete: () => {
          modo = "delete";
          return q;
        },
        single: async () => {
          h.inseridas += 1;
          if (h.inseridas === h.falharNo) return { data: null, error: { message: "caiu" } };
          const linha = { ...nova, id: `t${h.inseridas}` };
          h.linhas.push(linha);
          return { data: linha, error: null };
        },
        maybeSingle: async () => {
          if (modo === "delete") {
            const achada = h.linhas.find((l) => l.id === filtrarId) ?? null;
            h.linhas = h.linhas.filter((l) => l.id !== filtrarId);
            return { data: achada, error: null };
          }
          const menor = [...h.linhas].sort((a, b) => Number(a.ordem) - Number(b.ordem))[0];
          return { data: menor ? { ordem: menor.ordem } : null, error: null };
        },
      });
      return q;
    },
  }),
}));

import { aplicarRespostasProntas, dispensarRespostasProntas } from "./respostasProntas";

const item = (n: number, atalho = `a${n}`) => ({ titulo: `T${n}`, texto: `Texto ${n}`, atalho });

beforeEach(() => {
  vi.clearAllMocks();
  h.estado = {};
  h.linhas = [];
  h.falharNo = 0;
  h.inseridas = 0;
  h.ctx.mockResolvedValue({ userId: "u1", orgId: "org-1", role: "admin" });
});

describe("aplicar as respostas prontas", () => {
  it("cria compartilhadas, na empresa da sessão e na ordem da tela", async () => {
    expect(await aplicarRespostasProntas([item(1), item(2), item(3)])).toEqual({ ok: true, criadas: 3, semAtalho: 0 });
    const naLista = [...h.linhas].sort((a, b) => Number(a.ordem) - Number(b.ordem));
    expect(naLista.map((l) => l.title)).toEqual(["T1", "T2", "T3"]);
    expect(naLista.every((l) => l.owner_user_id === null && l.organization_id === "org-1")).toBe(true);
    expect(h.patch).toHaveBeenCalledWith("org-1", { respostas_prontas: { criadas: 3 } });
  });

  it("atalho que já existe: cria sem ele e conta", async () => {
    h.linhas = [{ id: "x", shortcut: "a1", ordem: 0 }];
    expect(await aplicarRespostasProntas([item(1), item(2)])).toEqual({ ok: true, criadas: 2, semAtalho: 1 });
    expect(h.linhas.find((l) => l.title === "T1")?.shortcut).toBeNull();
  });

  it("falhou no meio: desfaz as que nasceram e não marca como aplicado", async () => {
    h.falharNo = 3;
    expect(await aplicarRespostasProntas([item(1), item(2), item(3)])).toEqual({ ok: false, error: "write_failed" });
    expect(h.linhas).toEqual([]);
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("já aplicadas: o segundo clique não duplica", async () => {
    h.estado = { respostas_prontas: { criadas: 3 } };
    expect(await aplicarRespostasProntas([item(1)])).toEqual({ ok: true, criadas: 0, semAtalho: 0 });
    expect(h.linhas).toEqual([]);
  });

  it("recusa da guarda do primeiro acesso não cria nada", async () => {
    h.ctx.mockRejectedValue(new Error("forbidden"));
    expect((await aplicarRespostasProntas([item(1)])).ok).toBe(false);
    expect(h.linhas).toEqual([]);
  });

  it("'Agora não' grava a dispensa", async () => {
    expect(await dispensarRespostasProntas()).toEqual({ ok: true });
    expect(h.patch).toHaveBeenCalledWith("org-1", { respostas_prontas: { skipped: true } });
  });
});
