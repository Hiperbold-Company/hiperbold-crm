/**
 * AVISO NO WHATSAPP (CASOS) NA ONDA 7 — igual ao protótipo v49 (AvisoCasos.dc.html):
 * título e subtítulo, números no cabeçalho, busca, pílulas Todos/Ligado/Desligado,
 * "N de N avisos" e tabela Regra de aviso / Quem recebe / Número / Status.
 *
 * As linhas são os dois avisos que a configuração tem (caso e transferência).
 * O formulário de sempre continua logo abaixo (aqui trocado por um marcador,
 * porque o que se mede é a lista).
 *
 * Fora, por falta de dado: "avisos no mês" por regra, "pessoas recebendo" e
 * regras por tipo de caso. NÃO prova a aparência: jsdom não pinta.
 *
 * Desligado, a página nem monta a lista: o portão é a primeira coisa depois do
 * gate de papel, lido do fonte porque a página é Server Component.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: apiGet } }));
vi.mock("@/app/app/ai/cases/avisos/_components/AvisoNoWhatsApp", () => ({
  AvisoNoWhatsApp: () => <div data-testid="formulario-do-aviso" />,
}));
vi.mock("@/app/app/ai/cases/avisos/_components/AvisoDeTransferencia", () => ({
  AvisoDeTransferencia: ({ ligada }: { ligada: boolean }) => <div data-testid="transferencia" data-ligada={String(ligada)} />,
}));

import { ListaDeAvisosDeCaso } from "@/app/app/ai/cases/avisos/_components/ListaDeAvisosDeCaso";

function estado(config: unknown) {
  return { data: { config, equipe: [], conexoes: [], avisos: [], pode_ligar: true, entregas: [{ id: "e1" }, { id: "e2" }], laco: {} } };
}
const CONFIG = {
  channel_session_id: "c1",
  telefone: "+5535991485627",
  rotulo: "Plantão da Ana",
  ligado: true,
  resposta_whatsapp_habilitada: false,
  atualizado_em: "2026-11-27T10:00:00Z",
  destino_modo: "fixo",
};

function montar(transferenciasLigadas = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ListaDeAvisosDeCaso transferenciasLigadas={transferenciasLigadas} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockResolvedValue(estado(CONFIG));
});
afterEach(cleanup);

describe("Aviso no WhatsApp (casos) — onda 7", () => {
  it("a página só monta a lista com o redesign ligado; o ramo de sempre fica intacto", () => {
    const fonte = readFileSync(join(process.cwd(), "app/app/ai/cases/avisos/page.tsx"), "utf8");
    expect(fonte.indexOf("await redesignNaRequisicao()")).toBeGreaterThan(fonte.indexOf("avisoDeTransferenciaLigado(data?.settings)"));
    expect(fonte.indexOf("await redesignNaRequisicao()")).toBeLessThan(fonte.indexOf("<AvisoNoWhatsApp />"));
    expect(fonte).toContain("<AvisoDeTransferencia ligada={transferencias} />");
  });

  it("ligado: cabeçalho com números, busca, pílulas e a tabela do protótipo", async () => {
    montar();
    await screen.findByText("Aviso de caso");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Aviso no WhatsApp");
    expect(screen.getByText("Receber no WhatsApp quando o assistente abrir um caso.")).toBeTruthy();
    expect(document.querySelector('[data-rd-lista="resumo-compacto"]')).toBeTruthy();
    expect(screen.getByPlaceholderText("Buscar por aviso ou pessoa")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Todos\s*2/ })).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Ligado\s*2/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Desligado\s*0/ })).toBeTruthy();
    expect(screen.getByText("2 de 2 avisos")).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Regra de aviso",
      "Quem recebe",
      "Número",
      "Status",
    ]);
    expect(screen.getAllByText("Plantão da Ana").length).toBe(2);
    expect(screen.getAllByText("+5535991485627").length).toBe(2);
    expect(document.querySelector('[data-rd-faixa="lista"]')).toBeTruthy();
  });

  it("ligado: o formulário e o interruptor das transferências seguem abaixo da tabela", async () => {
    montar(false);
    await screen.findByText("Aviso de caso");
    expect(screen.getByTestId("formulario-do-aviso")).toBeTruthy();
    expect(screen.getByTestId("transferencia").getAttribute("data-ligada")).toBe("false");
  });

  it("transferência desligada conta como Desligado, sem inventar status", async () => {
    montar(false);
    await screen.findByText("Aviso de transferência");
    expect(await screen.findByRole("button", { name: /Ligado\s*1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Desligado\s*1/ }));
    expect(screen.getByText("1 de 2 avisos")).toBeTruthy();
    expect(screen.queryByText("Aviso de caso")).toBeNull();
  });

  it("sem configuração salva: 'Sem configurar' e traço, nunca número inventado", async () => {
    apiGet.mockResolvedValue(estado(null));
    montar();
    await screen.findAllByText("Sem configurar");
    expect(screen.getByRole("button", { name: /Ligado\s*0/ })).toBeTruthy();
  });
});
