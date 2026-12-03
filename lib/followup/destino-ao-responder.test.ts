import { describe, expect, it } from "vitest";

import { recusaDoDestinoAoResponder, type EtapaDoDestino } from "./destino-ao-responder";

const etapa = (extra: Partial<EtapaDoDestino> = {}): EtapaDoDestino => ({ id: "e", pipeline_id: "f1", ...extra });

describe("recusaDoDestinoAoResponder", () => {
  it("etapa comum do mesmo funil é aceita", () => {
    expect(recusaDoDestinoAoResponder(etapa(), "f1")).toBeNull();
  });
  it("inexistente, outro funil, arquivada, ganho e perda são recusados", () => {
    expect(recusaDoDestinoAoResponder(null, "f1")).toBe("inexistente");
    expect(recusaDoDestinoAoResponder(etapa({ pipeline_id: "f2" }), "f1")).toBe("de_outro_funil");
    expect(recusaDoDestinoAoResponder(etapa(), null)).toBe("de_outro_funil");
    expect(recusaDoDestinoAoResponder(etapa({ is_archived: true }), "f1")).toBe("arquivada");
    expect(recusaDoDestinoAoResponder(etapa({ is_won: true }), "f1")).toBe("de_ganho");
    expect(recusaDoDestinoAoResponder(etapa({ is_lost: true }), "f1")).toBe("de_perda");
  });
});
