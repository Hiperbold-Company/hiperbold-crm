/**
 * AVISO DE AGENDAMENTO NA ONDA 7 — igual ao protótipo v49 (AvisoAgendamento.dc.html):
 * título e subtítulo, números no cabeçalho, busca, pílulas Todos/Ligado/Desligado,
 * "N de N avisos" e tabela Aviso / Quem recebe / WhatsApp / Status, com os
 * quatro avisos do sistema (marcado, remarcado, cancelado, resumo das 7h).
 * Todos partilham a mesma configuração, então partilham destino e status.
 * O formulário de sempre continua abaixo (aqui um marcador).
 *
 * Fora, por falta de dado: nome de quem recebe e "pessoas recebendo".
 * (Destino mascarado e "Enviados na semana": `fase3-leva2-contadores-de-avisos`.) NÃO prova a aparência: jsdom não pinta.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: apiGet } }));
vi.mock("@/app/app/agenda/avisos/_components/AvisoDeAgendamento", () => ({
  AvisoDeAgendamento: () => <div data-testid="formulario-do-aviso" />,
}));

import { ListaDeAvisosDeAgendamento } from "@/app/app/agenda/avisos/_components/ListaDeAvisosDeAgendamento";

function estado(config: unknown) {
  return {
    data: {
      config,
      aviso_de_caso: null,
      conexoes: [{ id: "c1", nome: "WhatsApp Vendas", status: "WORKING", aceitaMensagemLivre: true }],
      entregas: [{ id: "e1" }],
      fuso: "America/Sao_Paulo",
    },
  };
}
const CONFIG = {
  usa_numero_do_aviso_de_caso: false,
  channel_session_id: "c1",
  telefone: "+5535991485627",
  telefone_mascarado: "••••5627",
  grupo: null,
  ligado: true,
  atualizado_em: "2026-11-27T10:00:00Z",
};

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ListaDeAvisosDeAgendamento />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockResolvedValue(estado(CONFIG));
});
afterEach(cleanup);

describe("Aviso de agendamento — onda 7", () => {
  it("a página só monta a lista com o redesign ligado; o ramo de sempre fica intacto", () => {
    const fonte = readFileSync(join(process.cwd(), "app/app/agenda/avisos/page.tsx"), "utf8");
    expect(fonte.indexOf("await redesignNaRequisicao()")).toBeLessThan(fonte.indexOf("<AvisoDeAgendamento />"));
    expect(fonte).toContain("<header");
  });

  it("ligado: cabeçalho, busca, pílulas e a tabela do protótipo com os quatro avisos", async () => {
    montar();
    await screen.findByText("Horário marcado");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Aviso de agendamento");
    expect(document.querySelector('[data-rd-lista="resumo-compacto"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: /Todos\s*4/ })).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Ligado\s*4/ })).toBeTruthy();
    expect(screen.getByText("4 de 4 avisos")).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Aviso",
      "Para quem vai",
      "WhatsApp",
      "Enviados na semana",
      "Status",
    ]);
    for (const nome of ["Horário remarcado", "Horário cancelado", "Resumo das 7h"]) {
      expect(screen.getByText(nome)).toBeTruthy();
    }
    expect(screen.getAllByText("••••5627").length).toBe(4);
    expect(screen.getAllByText("WhatsApp Vendas").length).toBe(4);
    expect(screen.getByTestId("formulario-do-aviso")).toBeTruthy();
    expect(document.querySelector('[data-rd-faixa="lista"]')).toBeTruthy();
  });

  it("desligado na configuração: os quatro viram Desligado e a busca filtra", async () => {
    apiGet.mockResolvedValue(estado({ ...CONFIG, ligado: false }));
    montar();
    await screen.findByText("Horário marcado");
    expect(screen.getByRole("button", { name: /Desligado\s*4/ })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Buscar por aviso ou pessoa"), { target: { value: "cancel" } });
    expect(screen.getByText("1 de 4 avisos")).toBeTruthy();
  });

  it("sem configuração salva: 'Sem configurar' e traços, nada inventado", async () => {
    apiGet.mockResolvedValue(estado(null));
    montar();
    await screen.findAllByText("Sem configurar");
    expect(screen.queryByText("••••5627")).toBeNull();
  });
});
