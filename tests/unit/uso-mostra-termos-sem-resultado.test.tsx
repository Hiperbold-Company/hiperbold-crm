/** A rota já devolvia `termos_sem_resultado` e o painel não mostrava. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));

import { UsoDasCapacidades } from "@/app/app/ai/agents/[id]/_components/UsoDasCapacidades";

function montar(termos: unknown) {
  get.mockResolvedValue({
    data: {
      janela_em_dias: 30,
      versao_lida: null,
      resumo: { usos: 3, falhas: 3, precisam_de_atencao: 0 },
      capacidades: [],
      termos_sem_resultado: termos,
    },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UsoDasCapacidades agentId="a1" active />
    </QueryClientProvider>,
  );
}

describe("termos sem resultado no painel", () => {
  it("lista o termo com a contagem", async () => {
    montar([{ tool_name: "crm_search_products", termo: "pizza", total: 4, falhas: 3 }]);
    const bloco = await screen.findByTestId("buscas-sem-resultado");
    expect(bloco).toHaveTextContent("«pizza»");
    expect(bloco).toHaveTextContent("3 de 4 buscas sem resultado");
  });

  it("sem termo, não há bloco", async () => {
    montar([]);
    await screen.findByTestId("uso-das-capacidades");
    expect(screen.queryByTestId("buscas-sem-resultado")).toBeNull();
  });
});
