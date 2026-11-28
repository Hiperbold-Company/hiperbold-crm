import { describe, expect, it } from "vitest";

import { variacaoPercentual } from "@/lib/metrics/desempenho";
import {
  periodoAnteriorDeDias,
  queryDoPeriodoAnterior,
  textoDaVariacao,
} from "@/lib/metrics/periodo-anterior";

describe("periodoAnteriorDeDias", () => {
  it("devolve o intervalo de mesma duração que termina na véspera", () => {
    // 1 a 17 de novembro = 17 dias → 15 a 31 de outubro (17 dias).
    expect(periodoAnteriorDeDias("2026-11-01", "2026-11-17")).toEqual({
      de: "2026-10-15",
      ate: "2026-10-31",
    });
  });

  it("um dia só tem como anterior a véspera", () => {
    expect(periodoAnteriorDeDias("2026-03-01", "2026-03-01")).toEqual({
      de: "2026-02-28",
      ate: "2026-02-28",
    });
  });

  it("atravessa virada de ano e ano bissexto", () => {
    expect(periodoAnteriorDeDias("2026-01-01", "2026-01-31")).toEqual({
      de: "2025-12-01",
      ate: "2025-12-31",
    });
    expect(periodoAnteriorDeDias("2024-03-01", "2024-03-10")).toEqual({
      de: "2024-02-20",
      ate: "2024-02-29",
    });
  });

  it("recusa data torta ou invertida", () => {
    expect(periodoAnteriorDeDias("2026-11-18", "2026-11-17")).toBeNull();
    expect(periodoAnteriorDeDias("amanhã", "2026-11-17")).toBeNull();
    expect(periodoAnteriorDeDias("2026-13-01", "2026-13-02")).toBeNull();
  });
});

describe("variação contra o período anterior", () => {
  const tag = "pt-BR";
  const sufixo = "vs. período anterior";

  it("calcula o percentual e marca bom quando sobe", () => {
    expect(textoDaVariacao(variacaoPercentual(150, 100), false, tag, sufixo)).toEqual({
      texto: `+50% ${sufixo}`,
      bom: true,
    });
  });

  it("queda é ruim; para perdas, queda é boa", () => {
    expect(textoDaVariacao(variacaoPercentual(50, 100), false, tag, sufixo)?.bom).toBe(false);
    expect(textoDaVariacao(variacaoPercentual(50, 100), true, tag, sufixo)?.bom).toBe(true);
  });

  it("período anterior ZERADO não vira 100%: não há variação", () => {
    expect(variacaoPercentual(500, 0)).toBeNull();
    expect(textoDaVariacao(variacaoPercentual(500, 0), false, tag, sufixo)).toBeNull();
    // Os dois zerados também é "sem base", não 0%.
    expect(textoDaVariacao(variacaoPercentual(0, 0), false, tag, sufixo)).toBeNull();
  });

  it("igual ao anterior é 0%, sem sinal", () => {
    expect(textoDaVariacao(variacaoPercentual(100, 100), false, tag, sufixo)?.texto).toBe(
      `0% ${sufixo}`,
    );
  });
});

describe("queryDoPeriodoAnterior", () => {
  it("troca só from/to e mantém funil e atendente", () => {
    const q = queryDoPeriodoAnterior(
      "from=2026-11-11T00%3A00%3A00.000Z&to=2026-11-21T00%3A00%3A00.000Z&pipeline_id=p1&owner_user_id=u1",
      { from: "2026-11-11T00:00:00.000Z", to: "2026-11-21T00:00:00.000Z" },
    );
    const p = new URLSearchParams(q);
    expect(p.get("from")).toBe("2026-11-01T00:00:00.000Z");
    expect(p.get("to")).toBe("2026-11-11T00:00:00.000Z");
    expect(p.get("pipeline_id")).toBe("p1");
    expect(p.get("owner_user_id")).toBe("u1");
  });
});
