import { describe, expect, it } from "vitest";

import { aplicarOrigemDoCalendly, idsDoCalendly, semOcupadoDoCalendly } from "./ocupado-do-calendly";

const bloco = (donoId: string, iniciaEm: string, terminaEm: string) => ({ id: `${donoId}-${iniciaEm}`, donoId, iniciaEm, terminaEm });

describe("grade: o Ocupado do Google que é a própria reunião do Calendly", () => {
  const reuniao = { owner_user_id: "ana", starts_at: "2027-01-10T17:00:00Z", ends_at: "2027-01-10T17:30:00Z", status: "confirmed", source: "calendly" };

  it("some o bloco do MESMO dono com início e fim iguais", () => {
    const externos = [bloco("ana", "2027-01-10T17:00:00.000Z", "2027-01-10T17:30:00.000Z")];
    expect(semOcupadoDoCalendly(externos, [reuniao])).toEqual([]);
  });

  it("fica o bloco de outro dono, de outro horário, e o de reunião cancelada ou que não veio do Calendly", () => {
    const externos = [
      bloco("bia", "2027-01-10T17:00:00Z", "2027-01-10T17:30:00Z"),
      bloco("ana", "2027-01-10T17:00:00Z", "2027-01-10T18:00:00Z"),
    ];
    expect(semOcupadoDoCalendly(externos, [reuniao])).toHaveLength(2);
    const igual = [bloco("ana", "2027-01-10T17:00:00Z", "2027-01-10T17:30:00Z")];
    expect(semOcupadoDoCalendly(igual, [{ ...reuniao, status: "cancelled" }])).toHaveLength(1);
    expect(semOcupadoDoCalendly(igual, [{ ...reuniao, source: "ui" }])).toHaveLength(1);
  });
});

describe("reunião do Calendly SEM dono", () => {
  it("esconde o bloco de qualquer dono com início e fim iguais, e só ele", () => {
    const semDono = { owner_user_id: null, starts_at: "2027-01-10T17:00:00Z", ends_at: "2027-01-10T17:30:00Z", status: "confirmed", source: "calendly" };
    const externos = [
      bloco("ana", "2027-01-10T17:00:00Z", "2027-01-10T17:30:00Z"),
      bloco("bia", "2027-01-10T17:00:00Z", "2027-01-10T18:00:00Z"),
    ];
    expect(semOcupadoDoCalendly(externos, [semDono]).map((e) => e.donoId)).toEqual(["bia"]);
  });
});

describe("o GET da agenda: origem e ocupação pelo caminho que a tela usa depois do refetch", () => {
  const item = (id: string, donoId: string | null) => ({
    id,
    donoId,
    iniciaEm: "2027-01-10T17:00:00Z",
    terminaEm: "2027-01-10T17:30:00Z",
    situacao: "confirmed",
  });

  it("marca origem calendly só nos ids do Calendly e tira o Ocupado igual", () => {
    const r = aplicarOrigemDoCalendly(
      [item("cal", "ana"), item("crm", "bia")],
      [bloco("ana", "2027-01-10T17:00:00Z", "2027-01-10T17:30:00Z"), bloco("bia", "2027-01-10T17:00:00Z", "2027-01-10T17:30:00Z")],
      new Set(["cal"]),
    );
    expect(r.agendamentos.map((a) => (a as { origem?: string }).origem)).toEqual(["calendly", undefined]);
    expect(r.externos.map((e) => e.donoId)).toEqual(["bia"]);
  });

  it("sem reunião do Calendly, nada muda", () => {
    const externos = [bloco("ana", "2027-01-10T17:00:00Z", "2027-01-10T17:30:00Z")];
    const r = aplicarOrigemDoCalendly([item("crm", "ana")], externos, new Set());
    expect(r.externos).toHaveLength(1);
    expect((r.agendamentos[0] as { origem?: string }).origem).toBeUndefined();
  });

  it("idsDoCalendly filtra organização e origem, e falha de leitura não derruba a grade", async () => {
    const filtros: Array<[string, unknown]> = [];
    const cadeia = (resposta: unknown) => {
      const c: Record<string, unknown> = {
        select: () => c,
        eq: (col: string, v: unknown) => (filtros.push([col, v]), c),
        in: (col: string, v: unknown) => (filtros.push([col, v]), Promise.resolve(resposta)),
      };
      return c;
    };
    const ok = { from: () => cadeia({ data: [{ id: "cal" }], error: null }) } as never;
    expect([...(await idsDoCalendly(ok, "org-1", ["cal", "crm"]))]).toEqual(["cal"]);
    expect(filtros).toContainEqual(["organization_id", "org-1"]);
    expect(filtros).toContainEqual(["source", "calendly"]);
    const falha = { from: () => cadeia({ data: null, error: { message: "x" } }) } as never;
    expect((await idsDoCalendly(falha, "org-1", ["cal"])).size).toBe(0);
  });
});
