/**
 * A projeção da meta até o fim do mês (portada do repositório oficial,
 * `lib/metrics/meta-em-valor.test.ts`), no ritmo medido até agora.
 */
import { describe, expect, it } from "vitest";

import { projetarFimDaJanela } from "./projecao";

const JANELA = { from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" };

describe("projetarFimDaJanela", () => {
  it("projeta pelo ritmo decorrido da janela", () => {
    // Metade de setembro decorrida (15 dias de 30) e 100 mil realizados.
    expect(
      projetarFimDaJanela({ realizado: 100_000, janela: JANELA, agora: new Date("2026-09-16T00:00:00.000Z") }),
    ).toBe(200_000);
  });

  it("zero realizado projeta zero (não some)", () => {
    expect(
      projetarFimDaJanela({ realizado: 0, janela: JANELA, agora: new Date("2026-09-10T00:00:00.000Z") }),
    ).toBe(0);
  });

  it("não projeta janela que já terminou nem a que ainda não começou", () => {
    expect(
      projetarFimDaJanela({ realizado: 100_000, janela: JANELA, agora: new Date("2026-10-02T00:00:00.000Z") }),
    ).toBeNull();
    expect(
      projetarFimDaJanela({ realizado: 100_000, janela: JANELA, agora: new Date("2026-08-20T00:00:00.000Z") }),
    ).toBeNull();
  });

  it("janela inválida não projeta", () => {
    expect(
      projetarFimDaJanela({
        realizado: 5,
        janela: { from: JANELA.to, to: JANELA.from },
        agora: new Date("2026-09-16T00:00:00.000Z"),
      }),
    ).toBeNull();
  });
});
