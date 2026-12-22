/**
 * Quem atende o dia inteiro (00:00 a 23:59, o máximo que o campo de hora grava)
 * não sai do plantão no último minuto do dia (oficial #6584). Só o fim 23:59 é
 * lido como meia-noite: os demais fins seguem exclusivos, e por isso o rodízio
 * entre as mesmas pessoas não muda em jornada comum.
 */
import { describe, expect, it } from "vitest";

import { isWithinSchedule } from "@/lib/routing/eligibility";
import { horariosLivres } from "@/lib/agenda/horarios-livres";
import { scheduleWindowSchema } from "@/lib/schemas/routing";

const janela = (start: string, end: string, dow = 1) => ({
  timezone: "UTC",
  windows: [{ dow, start, end }],
});
// 2027-01-04 é segunda-feira (dow 1).
const as = (hora: string) => new Date(`2027-01-04T${hora}Z`);

describe("fim de janela 23:59", () => {
  it("00:00–23:59 cobre o último minuto do dia", () => {
    expect(isWithinSchedule(janela("00:00", "23:59"), as("23:59:30"))).toBe(true);
  });

  it("24:00 também é o fim do dia, e a API o aceita", () => {
    expect(isWithinSchedule(janela("22:00", "24:00"), as("23:59:30"))).toBe(true);
    expect(scheduleWindowSchema.safeParse({ dow: 1, start: "22:00", end: "24:00" }).success).toBe(true);
    expect(scheduleWindowSchema.safeParse({ dow: 1, start: "24:00", end: "24:00" }).success).toBe(false);
  });

  it("os outros fins continuam exclusivos, como antes", () => {
    for (const [fim, hora, dentro] of [
      ["18:00", "17:59:59", true],
      ["18:00", "18:00:00", false],
      ["23:58", "23:58:00", false],
    ] as const) {
      expect(isWithinSchedule(janela("08:00", fim), as(hora))).toBe(dentro);
    }
    expect(isWithinSchedule(janela("08:00", "18:00"), as("07:59:00"))).toBe(false);
  });

  it("a agenda oferece o horário que termina à meia-noite", () => {
    const livres = horariosLivres({
      jornada: janela("22:00", "23:59") as never,
      excecoes: [],
      ocupados: [],
      tipo: { duracaoMin: 60, intervaloMin: null, avisoMinimoMin: 0, janelaDias: 30, bufferAntesMin: 0, bufferDepoisMin: 0 } as never,
      de: as("00:00:00"),
      ate: new Date("2027-01-05T00:00:00Z"),
      agora: new Date("2027-01-03T00:00:00Z"),
    });
    expect(livres.map((h) => h.inicio.toISOString())).toContain("2027-01-04T23:00:00.000Z");
  });
});
