import { describe, expect, it } from "vitest";

import { motivoRegraInvalida, paredeDe, proximaOcorrenciaDepois, regraDaLinha, type RegraDaSerie } from "./recorrencia";

const SP = "America/Sao_Paulo";
const regra = (extra: Partial<RegraDaSerie>): RegraDaSerie => ({
  recorrencia: "semanal",
  intervalo_dias: null,
  inicio_local: "2026-11-17T09:00",
  termino_local: null,
  tz: SP,
  ...extra,
});

describe("proximaOcorrenciaDepois", () => {
  it("semanal: a próxima depois da primeira é a mesma hora de parede uma semana depois", () => {
    expect(proximaOcorrenciaDepois(regra({}), new Date("2026-11-17T12:00:00Z"))?.toISOString()).toBe(
      "2026-11-24T12:00:00.000Z",
    );
  });

  it("antes do início, a próxima é o próprio início", () => {
    expect(proximaOcorrenciaDepois(regra({}), new Date("2026-11-10T00:00:00Z"))?.toISOString()).toBe(
      "2026-11-17T12:00:00.000Z",
    );
  });

  it("mensal ancorada no dia 31: fevereiro cai no último dia e março volta ao 31 (sem desvio)", () => {
    const r = regra({ recorrencia: "mensal", inicio_local: "2027-01-31T09:00" });
    const fev = proximaOcorrenciaDepois(r, new Date("2027-01-31T12:00:00Z"))!;
    expect(paredeDe(fev, SP)).toBe("2027-02-28T09:00");
    expect(paredeDe(proximaOcorrenciaDepois(r, fev)!, SP)).toBe("2027-03-31T09:00");
  });

  it("a cada N dias usa o intervalo", () => {
    const r = regra({ recorrencia: "a_cada_n_dias", intervalo_dias: 10 });
    expect(paredeDe(proximaOcorrenciaDepois(r, new Date("2026-11-17T12:00:00Z"))!, SP)).toBe("2026-11-27T09:00");
  });

  it("depois do término não há próxima", () => {
    const r = regra({ termino_local: "2026-11-23T23:59" });
    expect(proximaOcorrenciaDepois(r, new Date("2026-11-17T12:00:00Z"))).toBeNull();
  });

  it("envio único nunca tem próxima", () => {
    expect(proximaOcorrenciaDepois(regra({ recorrencia: "nenhuma" }), new Date("2026-01-01T00:00:00Z"))).toBeNull();
  });

  it("a hora é a do fuso da série, não a do servidor", () => {
    const r = regra({ tz: "America/Manaus" });
    expect(proximaOcorrenciaDepois(r, new Date("2026-11-10T00:00:00Z"))?.toISOString()).toBe(
      "2026-11-17T13:00:00.000Z",
    );
  });
});

describe("motivoRegraInvalida", () => {
  it("aceita a regra válida e recusa intervalo fora de 1–365, data torta e término antes do início", () => {
    expect(motivoRegraInvalida(regra({}))).toBeNull();
    expect(motivoRegraInvalida(regra({ recorrencia: "a_cada_n_dias", intervalo_dias: 0 }))).toBe("intervalo_dias_invalido");
    expect(motivoRegraInvalida(regra({ recorrencia: "a_cada_n_dias", intervalo_dias: 366 }))).toBe("intervalo_dias_invalido");
    expect(motivoRegraInvalida(regra({ inicio_local: "17/11/2026" }))).toBe("data_local_invalida");
    expect(motivoRegraInvalida(regra({ termino_local: "2026-11-16T23:59" }))).toBe("termino_antes_do_inicio");
  });
});

describe("regraDaLinha", () => {
  it("linha de envio único ou sem início não é série", () => {
    expect(regraDaLinha({ recorrencia: "nenhuma" })).toBeNull();
    expect(regraDaLinha({ recorrencia: "semanal", inicio_local: null, tz: SP })).toBeNull();
    expect(regraDaLinha({ recorrencia: "semanal", inicio_local: "2026-11-17T09:00", tz: SP })).toMatchObject({
      recorrencia: "semanal",
    });
  });
});
