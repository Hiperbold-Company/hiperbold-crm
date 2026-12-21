/**
 * D-261: a poda de `automacao_avisos_enviados` no cron `data-retention` corta
 * no prazo de 2 dias, anda em lotes, declara o resto quando o teto fecha e
 * nomeia a falha. O que o handler faz com o resultado (auditar só quando
 * apagou) é medido em `retencao-poda-em-lotes.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { RETENCAO_DOS_AVISOS_MS } from "@/lib/automacoes/aviso-na-ingestao";
import {
  LOTE_DOS_AVISOS_ENVIADOS,
  MAX_LOTES_DOS_AVISOS_ENVIADOS,
  podarAvisosEnviadosVencidos,
} from "@/lib/automacoes/avisos-enviados-retencao";

const AGORA = Date.parse("2026-12-21T12:00:00.000Z");

describe("poda das impressões dos avisos ao atendente", () => {
  it("corta em 2 dias e para no primeiro lote incompleto", async () => {
    const chamadas: Array<[string, number]> = [];
    const respostas = [LOTE_DOS_AVISOS_ENVIADOS, 3];
    const r = await podarAvisosEnviadosVencidos(
      {
        async apagar(antesDe, lote) {
          chamadas.push([antesDe, lote]);
          return { data: respostas.shift() ?? 0, error: null };
        },
      },
      AGORA,
    );
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]).toEqual([new Date(AGORA - RETENCAO_DOS_AVISOS_MS).toISOString(), LOTE_DOS_AVISOS_ENVIADOS]);
    expect(chamadas[0]![0]).toBe("2026-12-19T12:00:00.000Z");
    expect(r).toEqual({ avisos_enviados_apagados: LOTE_DOS_AVISOS_ENVIADOS + 3, avisos_enviados_tem_resto: false });
  });

  it("nada vencido: uma ida só e zero", async () => {
    let idas = 0;
    const r = await podarAvisosEnviadosVencidos({
      async apagar() {
        idas += 1;
        return { data: 0, error: null };
      },
    });
    expect(idas).toBe(1);
    expect(r).toEqual({ avisos_enviados_apagados: 0, avisos_enviados_tem_resto: false });
  });

  it("respeita o teto de lotes e DECLARA que sobrou trabalho", async () => {
    let idas = 0;
    const r = await podarAvisosEnviadosVencidos({
      async apagar(_antesDe, lote) {
        idas += 1;
        return { data: lote, error: null };
      },
    });
    expect(idas).toBe(MAX_LOTES_DOS_AVISOS_ENVIADOS);
    expect(r.avisos_enviados_tem_resto).toBe(true);
    expect(r.avisos_enviados_apagados).toBe(MAX_LOTES_DOS_AVISOS_ENVIADOS * LOTE_DOS_AVISOS_ENVIADOS);
  });

  it("erro do banco sobe nomeando a tabela", async () => {
    await expect(
      podarAvisosEnviadosVencidos({
        async apagar() {
          return { data: null, error: { message: "permission denied" } };
        },
      }),
    ).rejects.toThrow("automacao_avisos_enviados: permission denied");
  });
});
