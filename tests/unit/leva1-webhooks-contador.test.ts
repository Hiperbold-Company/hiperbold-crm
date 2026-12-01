/**
 * LEVA 1 (C21/C23) — Webhooks: por entrada, chamadas dos últimos 30 dias e último erro.
 */
import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import { MOTIVO_DA_RECUSA_LABEL } from "@/lib/webhooks/captacao";
import {
  FRASE_DE_ERRO_GENERICA,
  resumoPorEntrada,
} from "@/lib/webhooks/resumo-por-entrada";

const AGORA = new Date("2026-12-01T12:00:00Z");
const diasAtras = (n: number) => new Date(AGORA.getTime() - n * 86_400_000).toISOString();
const ORG = "org-a";
const FONTE = "fonte-1";
const t = (x: string) => x;

type LinhaRpc = {
  webhook_source_id: string;
  chamadas: number | string;
  ultimo_outcome: string;
  ultimo_motivo: string | null;
  ultimo_em: string;
};
const linha = (p: Partial<LinhaRpc> = {}): LinhaRpc => ({
  webhook_source_id: FONTE,
  chamadas: 1,
  ultimo_outcome: "criado",
  ultimo_motivo: null,
  ultimo_em: diasAtras(1),
  ...p,
});

/**
 * A agregação é a RPC `fn_resumo_webhooks_por_entrada` (migration 1037). A prova da janela de 30 dias,
 * do isolamento entre organizações e da "chamada mais recente" está em
 * `tests/invariants/leva2-rpcs-de-contagem.test.ts` (Postgres real). Aqui: o contrato com a RPC e o
 * mapeamento para o que a lista mostra.
 */
function bancoDe(data: LinhaRpc[], error: { message: string } | null = null) {
  const chamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const supabase = {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chamadas.push({ nome, args });
      return { data, error };
    },
  };
  return { supabase: supabase as never, chamadas };
}

async function resumo(linhas: LinhaRpc[], ids = [FONTE]) {
  const { supabase, chamadas } = bancoDe(linhas);
  const r = await resumoPorEntrada({ supabase, organizationId: ORG, ids, t, agora: AGORA });
  return { r, chamadas };
}

describe("contador de chamadas (C21)", () => {
  it("UMA chamada à RPC para todas as entradas, com a organização e a janela de 30 dias", async () => {
    const { r, chamadas } = await resumo(
      [linha({ webhook_source_id: "f1", chamadas: "2" }), linha({ webhook_source_id: "f2" })],
      ["f1", "f2", "f3"],
    );
    expect(chamadas).toEqual([
      {
        nome: "fn_resumo_webhooks_por_entrada",
        args: { p_org: ORG, p_desde: diasAtras(30), p_ids: ["f1", "f2", "f3"] },
      },
    ]);
    expect(r.get("f1")?.calls_30d).toBe(2);
    expect(r.get("f2")?.calls_30d).toBe(1);
    expect(r.get("f3")?.calls_30d).toBe(0);
  });

  it("linha de entrada que não foi pedida é ignorada", async () => {
    const { r } = await resumo([linha({ webhook_source_id: "intrusa" })]);
    expect(r.has("intrusa")).toBe(false);
  });

  it("entrada sem eventos: contador 0 e sem erro", async () => {
    const { r } = await resumo([]);
    expect(r.get(FONTE)).toEqual({ calls_30d: 0, last_error: null });
  });

  it("sem entradas, não consulta", async () => {
    const { r, chamadas } = await resumo([], []);
    expect(r.size).toBe(0);
    expect(chamadas).toEqual([]);
  });

  it("falha da RPC lança (a rota a trata e devolve null)", async () => {
    const { supabase } = bancoDe([], { message: "boom" });
    await expect(resumoPorEntrada({ supabase, organizationId: ORG, ids: [FONTE], t })).rejects.toThrow("boom");
  });
});

describe("último erro (C23)", () => {
  it("aparece quando a chamada mais recente foi recusada", async () => {
    const { r } = await resumo([
      linha({ ultimo_outcome: "recusado", ultimo_motivo: "assinatura_invalida", ultimo_em: diasAtras(1) }),
    ]);
    expect(r.get(FONTE)?.last_error).toEqual({
      message: MOTIVO_DA_RECUSA_LABEL.assinatura_invalida,
      at: diasAtras(1),
    });
  });

  it("some quando a chamada mais recente deu certo", async () => {
    const { r } = await resumo([linha({ ultimo_outcome: "duplicado" })]);
    expect(r.get(FONTE)?.last_error).toBeNull();
  });

  it("motivo conhecido vira a frase do produto; desconhecido vira a frase genérica", async () => {
    const conhecido = await resumo([
      linha({ ultimo_outcome: "recusado", ultimo_motivo: "sem_campo_mapeavel" }),
    ]);
    expect(conhecido.r.get(FONTE)?.last_error?.message).toBe(MOTIVO_DA_RECUSA_LABEL.sem_campo_mapeavel);

    const desconhecido = await resumo([
      linha({ ultimo_outcome: "recusado", ultimo_motivo: "ECONNRESET: falha com 11999990000" }),
    ]);
    expect(desconhecido.r.get(FONTE)?.last_error?.message).toBe(FRASE_DE_ERRO_GENERICA);

    const semMotivo = await resumo([linha({ ultimo_outcome: "recusado", ultimo_motivo: null })]);
    expect(semMotivo.r.get(FONTE)?.last_error?.message).toBe(FRASE_DE_ERRO_GENERICA);
  });

  it("a frase sai traduzida no idioma de quem lê", async () => {
    const { supabase } = bancoDe([linha({ ultimo_outcome: "recusado", ultimo_motivo: "x_novo" })]);
    const r = await resumoPorEntrada({
      supabase,
      organizationId: ORG,
      ids: [FONTE],
      t: (x) => traduzir(x, "es"),
      agora: AGORA,
    });
    expect(r.get(FONTE)?.last_error?.message).toBe(
      "La última llamada fue rechazada por un motivo que el CRM no identificó.",
    );
  });
});
