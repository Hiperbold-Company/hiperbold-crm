import { describe, expect, it } from "vitest";

import { inicioDoDiaNoFuso, inicioDoMesNoFuso } from "./inicio-do-periodo";

describe("início do dia e do mês no fuso da organização", () => {
  // 01/12 01:30 UTC = 30/11 22:30 em São Paulo (UTC-3): ainda é novembro lá.
  const agora = new Date("2026-12-01T01:30:00Z");

  it("São Paulo: a virada do mês e do dia é a local, não a do UTC", () => {
    expect(inicioDoMesNoFuso(agora, "America/Sao_Paulo").toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(inicioDoDiaNoFuso(agora, "America/Sao_Paulo").toISOString()).toBe("2026-11-30T03:00:00.000Z");
  });

  it("UTC: a mesma hora já é dezembro", () => {
    expect(inicioDoMesNoFuso(agora, "UTC").toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(inicioDoDiaNoFuso(agora, "UTC").toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("fuso ausente ou inexistente cai no padrão do produto, sem lançar", () => {
    const padrao = inicioDoMesNoFuso(agora, null).toISOString();
    expect(inicioDoMesNoFuso(agora, "Mars/Olympus").toISOString()).toBe(padrao);
    expect(inicioDoMesNoFuso(agora, undefined).toISOString()).toBe(padrao);
  });
});
