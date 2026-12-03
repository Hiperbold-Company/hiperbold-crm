/**
 * Campanha com intervalo aleatório (aprovado pelo Filipe em 18/11; a faixa em MINUTOS, decisão de 03/12).
 *
 * A campanha guarda o mínimo em `intervalo_segundos` (como sempre) e a variação em
 * `intervalo_variacao_segundos` (migration 1091). Cada envio espera um tempo sorteado em
 * [mínimo, mínimo + variação].
 *
 * O que estes testes fixam:
 * - o sorteio é DETERMINÍSTICO pela chave: `podeMandarAgora` roda a cada rodada do cron (uma por
 *   minuto), e sortear de novo a cada chamada puxaria a espera para o mínimo — a primeira rodada
 *   que sorteasse um valor curto liberaria o envio;
 * - a chave é o instante do último envio: o mesmo "último envio" dá sempre a mesma espera, e um
 *   envio novo sorteia outra;
 * - nunca abaixo do mínimo nem acima do mínimo + variação;
 * - variação 0, nula ou ausente = intervalo fixo, exatamente o comportamento de antes.
 */
import { describe, expect, it } from "vitest";

import { intervaloSorteado, podeMandarAgora, type RitmoDaCampanha } from "@/lib/campanhas/ritmo";

const FUSO = "America/Sao_Paulo";

function ritmo(parcial: Partial<RitmoDaCampanha>): RitmoDaCampanha {
  return {
    intervaloSegundos: null,
    janelaInicioHora: null,
    janelaFimHora: null,
    tetoDiario: null,
    tetoHorario: null,
    ...parcial,
  };
}

const estado = (ultimoEnvio: Date | null) => ({ ultimoEnvio, enviadasHoje: 0, enviadasNaUltimaHora: 0 });

describe("intervaloSorteado", () => {
  it("⭐ determinístico: a mesma chave dá sempre o mesmo valor", () => {
    const chave = "2026-12-03T15:00:00.000Z";
    const primeiro = intervaloSorteado(60, 240, chave);
    for (let i = 0; i < 20; i++) expect(intervaloSorteado(60, 240, chave)).toBe(primeiro);
  });

  it("⭐ sempre inteiro dentro de [mínimo, mínimo + variação]", () => {
    for (let i = 0; i < 500; i++) {
      const v = intervaloSorteado(60, 240, `chave-${i}`);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(60);
      expect(v).toBeLessThanOrEqual(300);
    }
  });

  it("⭐ espalha pela faixa (não é constante nem preso numa ponta)", () => {
    const valores = Array.from({ length: 400 }, (_, i) =>
      intervaloSorteado(60, 240, new Date(Date.UTC(2026, 11, 3, 12, 0, i)).toISOString()),
    );
    expect(new Set(valores).size).toBeGreaterThan(50);
    expect(Math.min(...valores)).toBeLessThan(90);
    expect(Math.max(...valores)).toBeGreaterThan(270);
  });

  it("variação 0: devolve o mínimo", () => {
    expect(intervaloSorteado(120, 0, "qualquer")).toBe(120);
  });
});

describe("podeMandarAgora · com variação", () => {
  const ultimo = new Date("2026-12-03T15:00:00.000Z");
  const r = ritmo({ intervaloSegundos: 60, variacaoSegundos: 240 });
  const espera = intervaloSorteado(60, 240, ultimo.toISOString());

  it("⭐ veta antes do intervalo sorteado para aquele último envio", () => {
    const antes = new Date(ultimo.getTime() + (espera - 1) * 1000);
    const veto = podeMandarAgora(r, estado(ultimo), antes, FUSO);
    expect(veto).toMatchObject({ pode: false, motivo: "intervalo" });
  });

  it("⭐ libera depois do intervalo sorteado", () => {
    const depois = new Date(ultimo.getTime() + espera * 1000);
    expect(podeMandarAgora(r, estado(ultimo), depois, FUSO)).toEqual({ pode: true });
  });

  it("⭐ o veto é estável entre rodadas: chamar várias vezes no mesmo instante dá a mesma resposta", () => {
    const instante = new Date(ultimo.getTime() + 61_000);
    const respostas = Array.from({ length: 10 }, () => podeMandarAgora(r, estado(ultimo), instante, FUSO));
    for (const resposta of respostas) expect(resposta).toEqual(respostas[0]);
  });

  it("nunca libera antes do mínimo, qualquer que seja o último envio", () => {
    for (let i = 0; i < 200; i++) {
      const u = new Date(Date.UTC(2026, 11, 3, 10, 0, i));
      const cedo = new Date(u.getTime() + 59_000);
      expect(podeMandarAgora(r, estado(u), cedo, FUSO).pode).toBe(false);
    }
  });

  it("sem envio anterior: pode mandar já", () => {
    expect(podeMandarAgora(r, estado(null), ultimo, FUSO)).toEqual({ pode: true });
  });
});

describe("podeMandarAgora · sem variação (comportamento de antes)", () => {
  const ultimo = new Date("2026-12-03T15:00:00.000Z");
  for (const variacaoSegundos of [undefined, null, 0]) {
    it(`variação ${String(variacaoSegundos)}: intervalo fixo`, () => {
      const r = ritmo({ intervaloSegundos: 90, ...(variacaoSegundos === undefined ? {} : { variacaoSegundos }) });
      expect(podeMandarAgora(r, estado(ultimo), new Date(ultimo.getTime() + 89_000), FUSO).pode).toBe(false);
      expect(podeMandarAgora(r, estado(ultimo), new Date(ultimo.getTime() + 90_000), FUSO)).toEqual({ pode: true });
    });
  }
});
