/**
 * A trava do "sim" confere se o DIA e a HORA do preparo foram ditos na
 * leitura. Determinística e conservadora: o que não se reconhece com
 * segurança conta como NÃO lido.
 *
 * SABOTAGEM:
 * - aceitar número solto como dia derruba "às 10 horas não diz o dia 10";
 * - ler "14 e 30" sem âncora como hora, ou o "às 14" de "às 14 horas e 30"
 *   como 14:00, derruba "14:30 não é 14:00";
 * - somar 12 a "às duas" sem período derruba "às duas, sem período";
 * - aceitar qualquer data derruba "remarcação que lê só a data antiga".
 */
import { describe, expect, it } from "vitest";

import { falarQuando } from "./agenda-da-voz";
import { horarioDoQuando, resumoFoiLido, type HorarioDoResumo } from "./resumo-foi-lido";

/** Quarta-feira, 9 de dezembro, 14:00. */
const H: HorarioDoResumo = { dia: 9, mes: 12, hora: 14, minuto: 0, diaDaSemana: 3 };

describe("horarioDoQuando", () => {
  it("lê o rótulo da agenda", () => {
    expect(horarioDoQuando("quarta-feira 09/12 às 14:00")).toEqual(H);
    expect(horarioDoQuando("sábado 01/02 às 09:30")).toEqual({ dia: 1, mes: 2, hora: 9, minuto: 30, diaDaSemana: 6 });
  });
  it("rótulo fora do formato: null", () => {
    expect(horarioDoQuando("amanhã às 14h")).toBeNull();
    expect(horarioDoQuando("")).toBeNull();
  });
});

describe("resumoFoiLido — aceita", () => {
  it.each([
    // pt-BR
    "Consulta inicial, quarta-feira, 9 de dezembro, às 14 horas. Posso confirmar?",
    "Fica para o dia 9 de dezembro às 14h, pode ser?",
    "Quarta-feira, 9, às 14:00. Confirmo?",
    "Dia 9, às duas da tarde. Posso confirmar?",
    "Consulta no dia nove de dezembro, às quatorze horas.",
    "09/12 às 14h00, tudo certo?",
    "quarta, dia 9, 14h",
    // es
    "Consulta inicial, miércoles 9 de diciembre, a las dos de la tarde. ¿Puedo confirmar?",
    "El día 9 de diciembre a las 14:00, ¿le confirmo?",
    "miércoles 9, a las 14 horas",
    // en
    "Initial visit on Wednesday, December 9th at 2 pm. Shall I confirm?",
    "December 9 at 2:00 p.m.",
    "Wednesday the 9th at two o'clock in the afternoon.",
    "the ninth of December at 14:00",
  ])("%s", (texto) => {
    expect(resumoFoiLido(H, texto)).toBe(true);
  });

  it("o próprio falarQuando, com minuto 00 e não 00", () => {
    const quando = "terça-feira 10/11 às 09:30";
    const h = horarioDoQuando(quando)!;
    expect(resumoFoiLido(h, `Retorno, ${falarQuando(quando)}.`)).toBe(true);
    const cheio = "segunda-feira 10/11 às 14:00";
    expect(resumoFoiLido(horarioDoQuando(cheio)!, `Consulta inicial, ${falarQuando(cheio)}.`)).toBe(true);
  });

  it("minutos por extenso e meia hora", () => {
    const h = { dia: 9, mes: 12, hora: 9, minuto: 30, diaDaSemana: 3 };
    expect(resumoFoiLido(h, "dia 9, às nove e meia da manhã")).toBe(true);
    expect(resumoFoiLido(h, "el 9 de diciembre a las nueve y media")).toBe(true);
    expect(resumoFoiLido(h, "dia 9, às 9 horas e 30 minutos")).toBe(true);
  });

  it("meio-dia e meia não é meio-dia", () => {
    expect(resumoFoiLido({ ...H, hora: 12 }, "dia 9 ao meio-dia e meia")).toBe(false);
    expect(resumoFoiLido({ ...H, hora: 12 }, "el 9 de diciembre al mediodía y media")).toBe(false);
  });

  it("\"para as\" sem minutos antes continua valendo", () => {
    expect(resumoFoiLido(H, "Marquei para as 14 horas do dia 9 de dezembro.")).toBe(true);
    expect(resumoFoiLido(H, "Para o dia 9, para as duas da tarde.")).toBe(true);
  });

  it("meio-dia e meia-noite", () => {
    expect(resumoFoiLido({ ...H, hora: 12 }, "dia 9 ao meio-dia")).toBe(true);
    expect(resumoFoiLido({ ...H, hora: 12 }, "December 9 at noon")).toBe(true);
    expect(resumoFoiLido({ ...H, hora: 0 }, "dia 9 à meia-noite")).toBe(true);
  });
});

describe("resumoFoiLido — NÃO aceita", () => {
  it.each([
    ["sem horário nenhum", "Posso confirmar?"],
    ["vazio", ""],
    ["só a hora", "Às 14 horas, posso confirmar?"],
    ["só o dia", "Dia 9 de dezembro, posso confirmar?"],
    ["dia relativo", "Amanhã às 14 horas."],
    ["mês errado", "9 de novembro às 14 horas"],
    ["dia da semana errado", "terça-feira, 9, às 14 horas"],
    ["dia errado", "dia 10 de dezembro às 14 horas"],
    ["hora errada", "dia 9 de dezembro às 15 horas"],
    ["14:30 não é 14:00", "dia 9 de dezembro às 14 horas e 30"],
    ["14 e 30 sem âncora", "dia 9 de dezembro, 14 e 30"],
    ["às duas, sem período", "dia 9 de dezembro às duas"],
    ["2 am", "December 9 at 2 am"],
    ["número solto como dia", "às 14 horas, consulta 9"],
    ["quinze para as duas", "dia 9, quinze para as duas da tarde"],
    ["vinte pras duas", "dia 9, vinte pras duas da tarde"],
    ["half past", "December 9 at half past 2 pm"],
    ["quarter to", "December 9 at quarter to 2 pm"],
    ["menos cuarto", "el 9 de diciembre a las dos menos cuarto de la tarde"],
  ])("%s", (_nome, texto) => {
    expect(resumoFoiLido(H, texto)).toBe(false);
  });

  it("dia e hora com o mesmo número, só um dito", () => {
    const h = { dia: 10, mes: 12, hora: 10, minuto: 0, diaDaSemana: 4 };
    expect(resumoFoiLido(h, "Às 10 horas, posso confirmar?")).toBe(false);
    expect(resumoFoiLido(h, "Dia 10, posso confirmar?")).toBe(false);
    expect(resumoFoiLido(h, "Dia 10 às 10 horas, posso confirmar?")).toBe(true);
  });

  it("remarcação que lê só a data antiga", () => {
    const novo = horarioDoQuando("terça-feira 11/11 às 09:00")!;
    expect(resumoFoiLido(novo, "Remarcar a consulta de segunda-feira, 10 de novembro, às 14 horas. Posso?")).toBe(false);
    expect(
      resumoFoiLido(
        novo,
        "Remarcar a consulta de segunda-feira, 10 de novembro, às 14 horas, para terça-feira, 11 de novembro, às 9 horas.",
      ),
    ).toBe(true);
  });
});
