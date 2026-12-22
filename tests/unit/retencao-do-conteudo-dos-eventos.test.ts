/**
 * O CRON ESVAZIA O CONTEÚDO DOS EVENTOS INTERNOS JÁ PROCESSADOS (migration 1299).
 *
 * No lado do TypeScript: o cron chama a função pelo mesmo laço das irmãs, com
 * lote próprio; o prazo vem de `EVENT_CONTENT_RETENTION_DAYS`, 90 dias de
 * fábrica e nunca menos de 14; rodada que só esvaziou evento deixa rastro; e o
 * corpo do baseline é o da migration.
 *
 * O que sai e o que fica, num Postgres de verdade:
 * `tests/invariants/conteudo-de-eventos-processados.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  type PodaDb,
  TAMANHO_DO_LOTE_DO_CONTEUDO_DE_EVENTOS as LOTE,
  houveEfeito,
  podarHistorico,
} from "@/app/api/v1/cron/data-retention/route";
import {
  conteudoDoEventoEsvaziado,
  RETENCAO_CONTEUDO_DE_EVENTOS_DIAS_PADRAO as PADRAO,
  RETENCAO_CONTEUDO_DE_EVENTOS_DIAS_PISO as PISO,
} from "@/lib/retencao/politica";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "segredo", INTERNAL_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const FN = "fn_esvaziar_conteudo_de_eventos_processados";
const ler = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");
const BASELINE = ler("supabase", "baseline.sql");
const MIGRATION = ler(
  "supabase",
  "migrations",
  "20261222122600_1299_conteudo_de_eventos_processados_tem_prazo.sql",
);

function banco(devolve: number[] = []) {
  const chamadas: { dias: number; limite: number }[] = [];
  const db: PodaDb = {
    async rpc(nome, args) {
      if (nome !== FN) return { data: 0, error: null };
      chamadas.push({ dias: args.p_retencao_dias, limite: args.p_limite });
      return { data: devolve.shift() ?? 0, error: null };
    },
    async apagarRascunhos() {
      return { data: 0, error: null };
    },
    async enfileirarMidia() {
      return { data: { vencidas: 0, orfas: 0 }, error: null };
    },
  };
  return { db, chamadas };
}

describe("o cron esvazia o conteúdo dos eventos processados", () => {
  it("sem configuração: 90 dias, e quem roda vazio não deixa rastro", async () => {
    const { db, chamadas } = banco();
    const r = await podarHistorico(db, {});
    expect(PADRAO).toBe(90);
    expect(chamadas).toEqual([{ dias: PADRAO, limite: LOTE }]);
    expect(r.retencao_conteudo_de_eventos_dias).toBe(PADRAO);
    expect(houveEfeito(r)).toBe(false);
  });

  it("o prazo configurado vale; abaixo do piso ele sobe e avisa a chave", async () => {
    const maior = banco();
    await podarHistorico(maior.db, { EVENT_CONTENT_RETENTION_DAYS: "365" });
    expect(maior.chamadas[0]?.dias).toBe(365);

    const menor = banco();
    const r = await podarHistorico(menor.db, { EVENT_CONTENT_RETENTION_DAYS: "1" });
    expect(menor.chamadas[0]?.dias).toBe(PISO);
    expect(r.avisos).toEqual([expect.stringContaining("EVENT_CONTENT_RETENTION_DAYS")]);
  });

  it("anda em lotes, e a rodada que esvaziou deixa rastro", async () => {
    const { db, chamadas } = banco([LOTE, 3]);
    const r = await podarHistorico(db, {});
    expect(chamadas).toHaveLength(2);
    expect(r.conteudo_de_eventos_esvaziado).toBe(LOTE + 3);
    expect(r.conteudo_de_eventos_tem_resto).toBe(false);
    expect(houveEfeito(r)).toBe(true);
  });

  it("ponta velha maior que a rodada: para no teto e diz que ficou resto", async () => {
    const { db } = banco(Array.from({ length: 50 }, () => LOTE));
    const r = await podarHistorico(db, {});
    expect(r.conteudo_de_eventos_tem_resto).toBe(true);
  });
});

describe("o SQL do conteúdo dos eventos", () => {
  const corpo = (fonte: string) => {
    const i = fonte.lastIndexOf(`create or replace function public.${FN}(`);
    expect(i, `${FN} ausente`).toBeGreaterThan(-1);
    return fonte.slice(i, fonte.indexOf("$$;", i));
  };

  it("baseline e migration têm o mesmo corpo, com o padrão e o piso do TypeScript", () => {
    expect(corpo(BASELINE)).toBe(corpo(MIGRATION));
    expect(corpo(BASELINE).replace(/\s+/g, " ")).toContain(
      `greatest(coalesce(p_retencao_dias, ${PADRAO}), ${PISO})`,
    );
  });

  it("nunca apaga linha do livro-razão", () => {
    expect(corpo(BASELINE).toLowerCase()).not.toContain("delete from");
  });
});

describe("conteudoDoEventoEsvaziado", () => {
  it("só reconhece o evento que leva a marca da função", () => {
    expect(conteudoDoEventoEsvaziado({ metadata: { conteudo_esvaziado_em: "2026-12-21" } })).toBe(true);
    expect(conteudoDoEventoEsvaziado({ metadata: {} })).toBe(false);
    expect(conteudoDoEventoEsvaziado({ metadata: null })).toBe(false);
    expect(conteudoDoEventoEsvaziado({})).toBe(false);
  });
});
