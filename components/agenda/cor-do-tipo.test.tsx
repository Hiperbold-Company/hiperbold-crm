/**
 * A COR DO TIPO NA AGENDA — o ponto, a legenda e o que NÃO muda.
 *
 * Decisão do dono do produto: o compromisso continua pintado pela cor da PESSOA
 * (a trilha); a cor do TIPO é só um ponto e a legenda. Os casos medem o efeito
 * na tela: o ponto aparece com a cor do tipo, some sem cor, não aparece na
 * ocupação do Google, e o fundo/faixa seguem sendo da pessoa.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { corDoTipo, nomeDaCorDoTipo, posicaoDeCorValida } from "@/lib/agenda/cor-do-tipo";
import { PALETA_DE_ETIQUETAS } from "@/lib/tags/cor-da-etiqueta";

import { GradeDaAgenda } from "./GradeDaAgenda";
import { LegendaDosTipos } from "./LegendaDosTipos";
import type { Agendamento, Pessoa } from "./tipos";

const SP = "America/Sao_Paulo";
const QUARTA = new Date("2026-11-04T12:00:00-03:00");
const ANA: Pessoa = { id: "ana", nome: "Ana", trilha: 1 };
const BRUNO: Pessoa = { id: "bruno", nome: "Bruno", trilha: 5 };

const base: Agendamento = {
  id: "a1",
  titulo: "Consulta",
  responsavelId: "ana",
  comeca: "2026-11-04T13:00:00.000Z",
  termina: "2026-11-04T14:00:00.000Z",
  origem: "ui",
  situacao: "confirmed",
};

function grade(agendamentos: Agendamento[]) {
  return render(
    <GradeDaAgenda
      visao="semana"
      ancora={QUARTA}
      agora={new Date("2026-11-01T12:00:00-03:00")}
      fuso={SP}
      agendamentos={agendamentos}
      fechamentos={[]}
      pessoas={[ANA, BRUNO]}
    />,
  );
}

describe("posição da paleta -> cor", () => {
  it("1..8 viram os oito tons da paleta, na ordem; fora disso não há cor", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((p) => corDoTipo(p))).toEqual([...PALETA_DE_ETIQUETAS]);
    for (const ruim of [0, 9, -1, 1.5, null, undefined, NaN]) {
      expect(corDoTipo(ruim as number | null)).toBeNull();
      expect(posicaoDeCorValida(ruim)).toBe(false);
    }
    expect(nomeDaCorDoTipo(3)).toBe("Vermelho");
    expect(nomeDaCorDoTipo(null)).toBeNull();
  });
});

describe("o ponto do tipo no compromisso", () => {
  it("aparece com a cor do tipo", () => {
    grade([{ ...base, corDoTipo: "#0091ff" }]);
    const ponto = screen.getByTestId("ponto-do-tipo-a1");
    expect(ponto.getAttribute("data-cor-do-tipo")).toBe("#0091ff");
    expect(ponto.style.backgroundColor).not.toBe("");
  });

  it("some quando o tipo não tem cor", () => {
    grade([{ ...base, corDoTipo: null }, { ...base, id: "a2" }]);
    expect(screen.getByTestId("agendamento-a1")).toBeInTheDocument();
    expect(screen.queryByTestId("ponto-do-tipo-a1")).toBeNull();
    expect(screen.queryByTestId("ponto-do-tipo-a2")).toBeNull();
  });

  it("não aparece na ocupação do Google", () => {
    grade([{ ...base, origem: "google_sync", corDoTipo: "#0091ff" }]);
    expect(screen.queryByTestId("ponto-do-tipo-a1")).toBeNull();
  });

  it("o fundo continua sendo a cor da PESSOA, com ou sem ponto", () => {
    grade([
      { ...base, corDoTipo: "#cf3716" },
      { ...base, id: "a2", responsavelId: "bruno", corDoTipo: "#cf3716" },
    ]);
    expect(screen.getByTestId("agendamento-a1").getAttribute("data-trilha")).toBe("1");
    expect(screen.getByTestId("faixa-a1").style.backgroundColor).toBe("var(--agenda-pessoa-1)");
    expect(screen.getByTestId("agendamento-a2").getAttribute("data-trilha")).toBe("5");
    expect(screen.getByTestId("faixa-a2").style.backgroundColor).toBe("var(--agenda-pessoa-5)");
  });
});

describe("a legenda dos tipos", () => {
  it("lista os tipos com cor, com o nome ao lado", () => {
    render(
      <LegendaDosTipos
        tipos={[
          { id: "t1", nome: "Consulta", cor: "#0091ff" },
          { id: "t2", nome: "Retorno", cor: "#cf3716" },
        ]}
      />,
    );
    expect(screen.getByTestId("legenda-tipo-t1")).toHaveTextContent("Consulta");
    expect(screen.getByTestId("legenda-tipo-t2")).toHaveTextContent("Retorno");
  });

  it("deixa de fora o tipo sem cor, e não desenha nada quando nenhum tem", () => {
    const { rerender } = render(
      <LegendaDosTipos
        tipos={[
          { id: "t1", nome: "Consulta", cor: "#0091ff" },
          { id: "t3", nome: "Visita", cor: null },
        ]}
      />,
    );
    expect(screen.getByTestId("legenda-tipo-t1")).toBeInTheDocument();
    expect(screen.queryByTestId("legenda-tipo-t3")).toBeNull();

    rerender(<LegendaDosTipos tipos={[{ id: "t3", nome: "Visita", cor: null }]} />);
    expect(screen.queryByTestId("legenda-dos-tipos")).toBeNull();
  });
});
