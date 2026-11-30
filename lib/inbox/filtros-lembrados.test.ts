import { describe, expect, it } from "vitest";
import { CHAVE_DOS_FILTROS, gravarFiltrosLembrados, lerFiltrosLembrados } from "./filtros-lembrados";

function armazenamento(inicial: Record<string, string> = {}) {
  const dados = { ...inicial };
  return {
    dados,
    getItem: (k: string): string | null => dados[k] ?? null,
    setItem: (k: string, v: string) => {
      dados[k] = v;
    },
  };
}

describe("filtros lembrados do Inbox", () => {
  it("grava e lê número e não lidos por organização, sem misturar", () => {
    const s = armazenamento();
    gravarFiltrosLembrados(s, "org-a", { channel_session_id: "num-a", onlyUnread: true });
    gravarFiltrosLembrados(s, "org-b", { channel_session_id: "num-b" });
    expect(lerFiltrosLembrados(s, "org-a")).toEqual({ channel_session_id: "num-a", onlyUnread: true });
    expect(lerFiltrosLembrados(s, "org-b")).toEqual({ channel_session_id: "num-b" });
    expect(lerFiltrosLembrados(s, "org-c")).toEqual({});
  });

  it('lembra "Aguardando resposta" por organização, como o "Não lidos"', () => {
    const s = armazenamento();
    gravarFiltrosLembrados(s, "org-a", { onlyUnread: true, onlyAwaitingReply: true });
    gravarFiltrosLembrados(s, "org-b", { onlyAwaitingReply: false });
    expect(lerFiltrosLembrados(s, "org-a")).toEqual({ onlyUnread: true, onlyAwaitingReply: true });
    expect(lerFiltrosLembrados(s, "org-b")).toEqual({});
    // Só `true` vale: lixo não liga um filtro sozinho.
    const lixo = armazenamento({ [CHAVE_DOS_FILTROS]: '{"org-a":{"onlyAwaitingReply":"sim"}}' });
    expect(lerFiltrosLembrados(lixo, "org-a")).toEqual({});
  });

  it("desligar os filtros apaga o que estava lembrado", () => {
    const s = armazenamento();
    gravarFiltrosLembrados(s, "org-a", { channel_session_id: "num", onlyUnread: true });
    gravarFiltrosLembrados(s, "org-a", {});
    expect(lerFiltrosLembrados(s, "org-a")).toEqual({});
  });

  it("lixo no armazenamento ou armazenamento bloqueado não quebram a tela", () => {
    expect(lerFiltrosLembrados(armazenamento({ [CHAVE_DOS_FILTROS]: "{quebrado" }), "org-a")).toEqual({});
    expect(lerFiltrosLembrados(armazenamento({ [CHAVE_DOS_FILTROS]: '{"org-a":{"onlyUnread":"sim"}}' }), "org-a")).toEqual({});
    expect(lerFiltrosLembrados(null, "org-a")).toEqual({});
    const cheio = { getItem: () => null, setItem: () => { throw new Error("QuotaExceeded"); } };
    expect(() => gravarFiltrosLembrados(cheio, "org-a", { onlyUnread: true })).not.toThrow();
  });
});
