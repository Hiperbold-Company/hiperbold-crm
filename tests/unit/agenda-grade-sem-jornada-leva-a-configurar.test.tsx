/** Conta nova: a grade diz que falta a jornada e leva até onde ela se cadastra. */
import { render, screen } from "@testing-library/react";
import { ptBR } from "date-fns/locale";
import { expect, it, vi } from "vitest";

import { AgendaInterativa } from "@/components/agenda/AgendaInterativa";

vi.mock("@/hooks/agenda/useHorariosLivres", () => ({
  useHorariosLivres: () => ({
    data: { slots: [], fuso_da_regra: "America/Sao_Paulo", publicou_horarios: false, fuso_suposto: true },
    isError: false,
  }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => ptBR }));
vi.mock("@/hooks/agenda/useRemarcarAgendamento", () => ({ useRemarcarAgendamento: () => ({ remarcar: vi.fn() }) }));

it("sem jornada publicada: aviso próprio, sem erro, com o link para Atendimento", () => {
  render(
    <AgendaInterativa
      visao="dia"
      ancora={new Date(2027, 0, 4, 12)}
      agora={new Date("2027-01-04T10:00:00Z")}
      fuso="America/Sao_Paulo"
      pessoas={[]}
      agendamentos={[]}
      recorte={{ de: "2027-01-04T13:00:00.000Z", ate: "2027-01-04T14:00:00.000Z" }}
      tipo={{ id: "t1", duracaoMin: 30 }}
      tipos={[{ id: "t1", nome: "Consulta", duracaoMin: 30 }]}
      onEscolherTipo={vi.fn()}
      onMarcarEm={vi.fn()}
    />,
  );
  expect(screen.getByTestId("motivo-da-grade").getAttribute("data-motivo")).toBe("sem-jornada");
  expect(screen.getByTestId("grade-ir-configurar-horarios").getAttribute("href")).toBe("/app/team?aba=atendimento");
});
