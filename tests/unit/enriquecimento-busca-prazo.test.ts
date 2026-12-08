/**
 * BAIXA 5 da auditoria de 04/12, no buscador real (`buscadorDaProspeccao`): o prazo de quem chama
 * vai até as chamadas ao provedor, e prazo vencido NO MEIO de uma chamada vira "sem resultado"
 * (como o prazo estourado no laço), não erro — com o gasto marcado. Erro que não é do prazo sobe.
 *
 * Dublê só na fronteira: o provedor de busca (a API paga).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({
  provedor: { startSearch: vi.fn(), readSearch: vi.fn(), readResults: vi.fn() },
}));
vi.mock("@/lib/prospecting/provedor", async (original) => ({
  ...(await original<object>()),
  provedorDaOrganizacao: async () => st.provedor,
  provedorExigeCredencialDaOrganizacao: async () => false,
}));

import { buscadorDaProspeccao } from "@/lib/enriquecimento/busca";

const pool = { query: async () => ({ rows: [] }) } as never;
const admin = {} as never;
const ORG = "11111111-1111-4111-8111-111111111111";

/** Chamada ao provedor que só termina quando o sinal aborta (rejeitando, como o `fetch`). */
const penduraAteAbortar = (_c: string, _id: string, opcoes?: { sinal?: AbortSignal }) =>
  new Promise((_r, rejeitar) => {
    opcoes?.sinal?.addEventListener("abort", () => rejeitar(new Error("O provedor não confirmou a operação.")), {
      once: true,
    });
  });

beforeEach(() => {
  vi.clearAllMocks();
  st.provedor.startSearch.mockResolvedValue({ id: "run-1", status: "RUNNING" });
  st.provedor.readResults.mockResolvedValue([]);
});

describe("buscador da Prospecção sob o prazo de quem chama", () => {
  it("readSearch pendurado: o sinal aborta, buscar resolve null e o gasto ficou marcado", async () => {
    st.provedor.readSearch.mockImplementation(penduraAteAbortar);
    const b = await buscadorDaProspeccao(pool, admin, ORG, {}, { dormir: async () => undefined });
    const abortador = new AbortController();
    setTimeout(() => abortador.abort(), 50);
    const gastou = vi.fn();
    const r = await b.buscar("ACME", "Brasil", Date.now() + 60_000, { sinal: abortador.signal, aoGastar: gastou });
    expect(r).toBeNull();
    expect(gastou).toHaveBeenCalledTimes(1);
    expect(st.provedor.readSearch).toHaveBeenCalledWith("", "run-1", { sinal: abortador.signal });
    expect(st.provedor.startSearch).toHaveBeenCalledWith("", expect.anything(), expect.objectContaining({ sinal: abortador.signal }));
  });

  it("CONTROLE: erro do provedor sem prazo vencido continua subindo", async () => {
    st.provedor.readSearch.mockRejectedValue(new Error("chave inválida"));
    const b = await buscadorDaProspeccao(pool, admin, ORG, {}, { dormir: async () => undefined });
    await expect(b.buscar("ACME", "Brasil", Date.now() + 60_000, { sinal: new AbortController().signal })).rejects.toThrow(
      "chave inválida",
    );
  });
});
