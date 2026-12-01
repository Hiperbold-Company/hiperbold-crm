/**
 * /admin/cobranca com o redesign ligado: a aba Clientes vira a lista de assinaturas (v49).
 * Comportamento pela tela: o componente, a busca e os chips são os de verdade.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssinaturasDaCobranca, type LinhaDaAssinatura } from "@/app/admin/(protected)/cobranca/_assinaturas";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const base: Omit<LinhaDaAssinatura, "id" | "empresa" | "plano" | "estado"> = {
  planoAgendado: null,
  valorCents: 29700,
  moeda: "BRL",
  intervalo: "mes",
  trialAte: null,
  proximoVencimento: "2026-12-20T12:00:00.000Z",
  vencidaDesde: null,
  provedor: "stripe",
  problema: null,
  leituraAtrasada: false,
  linkDePagamento: null,
};

const LINHAS: LinhaDaAssinatura[] = [
  { ...base, id: "t-ativa", empresa: "Clínica Aurora", plano: "Pro", estado: "ativa" },
  { ...base, id: "t-trial", empresa: "Loja Boa Vista", plano: "Start", estado: "trial", trialAte: "2026-12-10T12:00:00.000Z" },
  {
    ...base,
    id: "t-atraso",
    empresa: "Imobiliária Norte",
    plano: "Escala",
    estado: "em_atraso",
    vencidaDesde: "2026-11-20T12:00:00.000Z",
    linkDePagamento: "https://pagar.exemplo/abc",
    leituraAtrasada: true,
  },
  { ...base, id: "t-cancelada", empresa: "Café Central", plano: "Pro", estado: "cancelada", provedor: null, valorCents: null, intervalo: null },
];

function montar() {
  return render(
    <IdiomaProvider locale="pt-BR">
      <AssinaturasDaCobranca linhas={LINHAS} />
    </IdiomaProvider>,
  );
}

describe("AssinaturasDaCobranca (redesign)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("desenha uma linha por assinatura, com contagem nos chips e o contador", () => {
    montar();
    expect(screen.getAllByRole("row")).toHaveLength(5); // cabeçalho + 4
    expect(screen.getByText("4 de 4 assinaturas")).toBeTruthy();
    const esperado: Array<[string, string]> = [["Todos", "4"], ["Em dia", "1"], ["Teste grátis", "1"], ["Em atraso", "1"], ["Cancelada", "1"]];
    for (const [rotulo, n] of esperado) {
      const chip = screen.getByRole("button", { name: new RegExp(`^${rotulo}`) });
      expect(within(chip).getByText(n)).toBeTruthy();
    }
  });

  it("mostra a próxima cobrança de cada estado e o aviso de leitura atrasada", () => {
    montar();
    expect(screen.getByText("Vencida há 11 dias")).toBeTruthy();
    expect(screen.getByText("Sem próxima")).toBeTruthy();
    expect(screen.getByText(/^Teste até /)).toBeTruthy();
    expect(screen.getByText("Leitura atrasada")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copiar link de pagamento" })).toBeTruthy();
    expect(screen.getAllByText("Stripe")).toHaveLength(3);
  });

  it("leva à empresa pelo nome", () => {
    montar();
    const link = screen.getByRole("link", { name: /Imobiliária Norte/ });
    expect(link.getAttribute("href")).toBe("/admin/tenants/t-atraso");
  });

  it("o chip Em atraso recorta a lista", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    montar();
    await user.click(screen.getByRole("button", { name: /^Em atraso/ }));
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(screen.getByText("1 de 4 assinaturas")).toBeTruthy();
    expect(screen.queryByText("Café Central")).toBeNull();
  });

  it("a busca filtra por plano, sem diferenciar acento", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    montar();
    await user.type(screen.getByPlaceholderText("Buscar por empresa ou plano"), "escala");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(screen.getByText("Imobiliária Norte")).toBeTruthy();
    await user.clear(screen.getByPlaceholderText("Buscar por empresa ou plano"));
    await user.type(screen.getByPlaceholderText("Buscar por empresa ou plano"), "imobiliaria");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    await user.clear(screen.getByPlaceholderText("Buscar por empresa ou plano"));
    await user.type(screen.getByPlaceholderText("Buscar por empresa ou plano"), "zzz");
    expect(screen.getByText("Nenhuma assinatura com esse filtro.")).toBeTruthy();
  });
});
