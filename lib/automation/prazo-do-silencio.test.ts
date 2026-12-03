import { describe, expect, it } from "vitest";

import { GATILHO_ETAPA_PARADA, GATILHO_SILENCIO } from "@/lib/automation/gatilhos-de-tempo";
import {
  horasForaDaFaixa,
  janelaDaTela,
  prazoAoTrocarDirecao,
  prazoAoTrocarUnidade,
  prazoEmHorasInvalido,
  unidadeEfetiva,
  unidadeEscolhivel,
} from "@/lib/automation/prazo-do-silencio";

describe("prazo dos gatilhos de tempo na tela (fase 15)", () => {
  it("só o silêncio do cliente escolhe a unidade", () => {
    expect(unidadeEscolhivel(GATILHO_SILENCIO, "do_cliente")).toBe(true);
    expect(unidadeEscolhivel(GATILHO_SILENCIO, "da_equipe")).toBe(false);
    expect(unidadeEscolhivel(GATILHO_SILENCIO, "qualquer")).toBe(false);
    expect(unidadeEscolhivel(GATILHO_ETAPA_PARADA, "do_cliente")).toBe(false);
  });

  it("horas guardadas numa direção que não aceita horas valem como dias", () => {
    expect(unidadeEfetiva(GATILHO_SILENCIO, "do_cliente", "horas")).toBe("horas");
    expect(unidadeEfetiva(GATILHO_SILENCIO, "da_equipe", "horas")).toBe("dias");
    expect(unidadeEfetiva(GATILHO_ETAPA_PARADA, "do_cliente", "horas")).toBe("dias");
    expect(unidadeEfetiva(GATILHO_SILENCIO, "do_cliente", undefined)).toBe("dias");
  });

  it("horas aceitas: inteiro de 12 a 72", () => {
    expect(horasForaDaFaixa("12")).toBe(false);
    expect(horasForaDaFaixa("72")).toBe(false);
    expect(horasForaDaFaixa("11")).toBe(true);
    expect(horasForaDaFaixa("73")).toBe(true);
    expect(horasForaDaFaixa("12.5")).toBe(true);
    expect(horasForaDaFaixa("")).toBe(true);
  });

  it("trocar para a equipe com o prazo em horas converte para dias arredondando para cima", () => {
    expect(prazoAoTrocarDirecao({ valor: "12", unidade: "horas" }, GATILHO_SILENCIO, "da_equipe")).toEqual({
      valor: "1",
      unidade: "dias",
      convertido: true,
    });
    expect(prazoAoTrocarDirecao({ valor: "30", unidade: "horas" }, GATILHO_SILENCIO, "qualquer")).toEqual({
      valor: "2",
      unidade: "dias",
      convertido: true,
    });
  });

  it("sem horas, ou indo para o cliente, nada muda", () => {
    expect(prazoAoTrocarDirecao({ valor: "3", unidade: "dias" }, GATILHO_SILENCIO, "da_equipe")).toEqual({
      valor: "3",
      unidade: "dias",
      convertido: false,
    });
    expect(prazoAoTrocarDirecao({ valor: "24", unidade: "horas" }, GATILHO_SILENCIO, "do_cliente")).toEqual({
      valor: "24",
      unidade: "horas",
      convertido: false,
    });
    // Campo vazio não inventa número: só a unidade vira dias.
    expect(prazoAoTrocarDirecao({ valor: "", unidade: "horas" }, GATILHO_SILENCIO, "da_equipe")).toEqual({
      valor: "",
      unidade: "dias",
      convertido: false,
    });
  });

  it("trocar a unidade converte o número: horas → dias para cima, dias → horas × 24", () => {
    expect(prazoAoTrocarUnidade("24", "horas", "dias")).toEqual({ valor: "1", unidade: "dias", convertido: true });
    expect(prazoAoTrocarUnidade("30", "horas", "dias")).toEqual({ valor: "2", unidade: "dias", convertido: true });
    expect(prazoAoTrocarUnidade("2", "dias", "horas")).toEqual({ valor: "48", unidade: "horas", convertido: false });
    // Acima de 72 fica na tela (o erro da faixa trava o Salvar), não é cortado.
    expect(prazoAoTrocarUnidade("4", "dias", "horas")).toEqual({ valor: "96", unidade: "horas", convertido: false });
    expect(prazoAoTrocarUnidade("", "dias", "horas")).toEqual({ valor: "", unidade: "horas", convertido: false });
    expect(prazoAoTrocarUnidade("3", "dias", "dias")).toEqual({ valor: "3", unidade: "dias", convertido: false });
  });

  it("o Salvar trava só com o prazo EM VIGOR em horas fora da faixa", () => {
    expect(prazoEmHorasInvalido(GATILHO_SILENCIO, "do_cliente", "horas", "96")).toBe(true);
    expect(prazoEmHorasInvalido(GATILHO_SILENCIO, "do_cliente", "horas", "")).toBe(true);
    expect(prazoEmHorasInvalido(GATILHO_SILENCIO, "do_cliente", "horas", "24")).toBe(false);
    expect(prazoEmHorasInvalido(GATILHO_SILENCIO, "do_cliente", "dias", "96")).toBe(false);
    expect(prazoEmHorasInvalido(GATILHO_SILENCIO, "da_equipe", "horas", "96")).toBe(false);
  });

  it("a janela da tela sai em horas ou em dias, e vazio vira NaN", () => {
    expect(janelaDaTela("24", "horas")).toEqual({ dias: Number.NaN, horas: 24 });
    expect(janelaDaTela("3", "dias")).toEqual({ dias: 3, horas: null });
    expect(janelaDaTela("", "dias").dias).toBeNaN();
  });
});
