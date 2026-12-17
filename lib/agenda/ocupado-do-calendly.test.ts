import { describe, expect, it } from "vitest";

import { semOcupadoDoCalendly } from "./ocupado-do-calendly";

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
