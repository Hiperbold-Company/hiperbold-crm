/**
 * Reunião do Calendly no histórico da Agenda: aparece (inclusive cancelada, na
 * aba Cancelados), mas sem Confirmar, Remarcar e Cancelar — isso se faz no
 * Calendly e o servidor recusa com 409. Realizado/Faltou continuam aqui.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HistoricoDaAgenda } from "@/components/agenda/HistoricoDaAgenda";
import { PESSOAS } from "@/components/agenda/dados-de-mentira";
import type { Agendamento, SituacaoDoAgendamento } from "@/components/agenda/tipos";

afterEach(cleanup);

const AGORA = new Date("2026-08-26T14:37:00.000Z");

function ag(
  id: string,
  minutos: number,
  situacao: SituacaoDoAgendamento,
  origem: Agendamento["origem"],
): Agendamento {
  return {
    id,
    titulo: "Reunião",
    quemSeraAtendido: `Cliente ${id}`,
    responsavelId: "ana",
    comeca: new Date(AGORA.getTime() + minutos * 60_000).toISOString(),
    termina: new Date(AGORA.getTime() + (minutos + 30) * 60_000).toISOString(),
    situacao,
    tipo: "Reunião",
    origem,
  } as Agendamento;
}

function montar(agendamentos: Agendamento[]) {
  const acoes = {
    onConfirmar: vi.fn(),
    onRemarcar: vi.fn(),
    onCancelar: vi.fn(),
    onRealizado: vi.fn(),
    onFaltou: vi.fn(),
  };
  render(
    <HistoricoDaAgenda
      agendamentos={agendamentos}
      pessoas={PESSOAS}
      agora={AGORA}
      fuso="America/Sao_Paulo"
      {...acoes}
    />,
  );
  return acoes;
}

describe("histórico da Agenda com reunião do Calendly", () => {
  it("em Próximos a do Calendly não tem Remarcar nem Cancelar; a do CRM tem", () => {
    montar([ag("cal", 120, "confirmed", "calendly"), ag("crm", 180, "confirmed", "ui")]);
    fireEvent.click(screen.getByTestId("aba-proximos"));
    expect(screen.getByTestId("linha-cal")).toHaveTextContent("Calendly");
    expect(screen.queryByTestId("remarcar-cal")).toBeNull();
    expect(screen.queryByTestId("cancelar-cal")).toBeNull();
    expect(screen.getByTestId("remarcar-crm")).toBeInTheDocument();
    expect(screen.getByTestId("cancelar-crm")).toBeInTheDocument();
  });

  it("cancelada no Calendly aparece na aba Cancelados", () => {
    montar([ag("cal", 120, "cancelled", "calendly")]);
    expect(screen.getByTestId("contador-cancelados")).toHaveTextContent("1");
    fireEvent.click(screen.getByTestId("aba-cancelados"));
    expect(screen.getByTestId("linha-cal")).toBeInTheDocument();
  });

  it("já passada, a do Calendly mantém Realizado e Faltou", () => {
    const acoes = montar([ag("cal", -120, "confirmed", "calendly")]);
    fireEvent.click(screen.getByTestId("aba-passados"));
    fireEvent.click(screen.getByTestId("realizado-cal"));
    expect(acoes.onRealizado).toHaveBeenCalledWith("cal");
    expect(screen.getByTestId("faltou-cal")).toBeInTheDocument();
  });
});
