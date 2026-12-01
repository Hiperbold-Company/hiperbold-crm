/**
 * LEVA 1 (C21/C23) — Webhooks: por entrada, chamadas dos últimos 30 dias e último erro.
 *
 * O banco aqui é um dublê que APLICA os filtros (eq/in/gte/order/range) sobre linhas de
 * duas organizações: o que se prova é o filtro de `organization_id` e da janela, não a
 * chamada do mock.
 */
import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import { MOTIVO_DA_RECUSA_LABEL } from "@/lib/webhooks/captacao";
import {
  FRASE_DE_ERRO_GENERICA,
  resumoPorEntrada,
} from "@/lib/webhooks/resumo-por-entrada";

type Linha = {
  id: string;
  organization_id: string;
  webhook_source_id: string | null;
  outcome: string;
  reject_reason: string | null;
  received_at: string;
};

const AGORA = new Date("2026-12-01T12:00:00Z");
const diasAtras = (n: number) => new Date(AGORA.getTime() - n * 86_400_000).toISOString();
const ORG = "org-a";
const OUTRA = "org-b";
const FONTE = "fonte-1";
const t = (x: string) => x;

let seq = 0;
const linha = (p: Partial<Linha>): Linha => ({
  id: `c${++seq}`,
  organization_id: ORG,
  webhook_source_id: FONTE,
  outcome: "criado",
  reject_reason: null,
  received_at: diasAtras(1),
  ...p,
});

function bancoDe(linhas: Linha[]) {
  const consultas: string[] = [];
  const supabase = {
    from(tabela: string) {
      consultas.push(tabela);
      let rows = [...linhas];
      let faixa: [number, number] | null = null;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (col: keyof Linha, v: string) => ((rows = rows.filter((r) => r[col] === v)), q),
        in: (col: keyof Linha, vs: string[]) => ((rows = rows.filter((r) => vs.includes(r[col] as string))), q),
        gte: (col: keyof Linha, v: string) => ((rows = rows.filter((r) => (r[col] as string) >= v)), q),
        order: (col: keyof Linha, o: { ascending: boolean }) => (
          rows.sort((a, b) => (a[col]! < b[col]! ? 1 : -1) * (o.ascending ? -1 : 1)), q
        ),
        range: (de: number, ate: number) => ((faixa = [de, ate]), q),
        then: (ok: (v: unknown) => unknown) =>
          ok({ data: faixa ? rows.slice(faixa[0], faixa[1] + 1) : rows, error: null }),
      };
      return q;
    },
  };
  return { supabase: supabase as never, consultas };
}

async function resumo(linhas: Linha[], ids = [FONTE]) {
  const { supabase, consultas } = bancoDe(linhas);
  const r = await resumoPorEntrada({ supabase, organizationId: ORG, ids, t, agora: AGORA });
  return { r, consultas };
}

describe("contador de chamadas (C21)", () => {
  it("ignora eventos com mais de 30 dias e os de outra organização", async () => {
    const { r } = await resumo([
      linha({ received_at: diasAtras(2) }),
      linha({ received_at: diasAtras(29) }),
      linha({ received_at: diasAtras(31) }),
      linha({ received_at: diasAtras(90) }),
      linha({ organization_id: OUTRA, received_at: diasAtras(1) }),
    ]);
    expect(r.get(FONTE)?.calls_30d).toBe(2);
  });

  it("conta cada entrada separada, com UMA consulta para todas", async () => {
    const { r, consultas } = await resumo(
      [
        linha({ webhook_source_id: "f1" }),
        linha({ webhook_source_id: "f1" }),
        linha({ webhook_source_id: "f2" }),
        linha({ webhook_source_id: "f3-de-outro", organization_id: OUTRA }),
      ],
      ["f1", "f2", "f3"],
    );
    expect(r.get("f1")?.calls_30d).toBe(2);
    expect(r.get("f2")?.calls_30d).toBe(1);
    expect(r.get("f3")?.calls_30d).toBe(0);
    expect(consultas).toEqual(["webhook_lead_captures"]);
  });

  it("entrada sem eventos: contador 0 e sem erro", async () => {
    const { r } = await resumo([]);
    expect(r.get(FONTE)).toEqual({ calls_30d: 0, last_error: null });
  });
});

describe("último erro (C23)", () => {
  it("aparece quando a chamada mais recente foi recusada (posterior ao último sucesso)", async () => {
    const { r } = await resumo([
      linha({ outcome: "criado", received_at: diasAtras(3) }),
      linha({ outcome: "recusado", reject_reason: "assinatura_invalida", received_at: diasAtras(1) }),
    ]);
    expect(r.get(FONTE)?.last_error).toEqual({
      message: MOTIVO_DA_RECUSA_LABEL.assinatura_invalida,
      at: diasAtras(1),
    });
  });

  it("some quando a chamada mais recente deu certo, mesmo com recusa antes", async () => {
    const { r } = await resumo([
      linha({ outcome: "recusado", reject_reason: "assinatura_invalida", received_at: diasAtras(3) }),
      linha({ outcome: "duplicado", received_at: diasAtras(1) }),
    ]);
    expect(r.get(FONTE)?.last_error).toBeNull();
  });

  it("recusa de outra organização ou fora dos 30 dias não vira erro", async () => {
    const { r } = await resumo([
      linha({ outcome: "criado", received_at: diasAtras(5) }),
      linha({ outcome: "recusado", reject_reason: "corpo_invalido", organization_id: OUTRA, received_at: diasAtras(1) }),
      linha({ outcome: "recusado", reject_reason: "corpo_invalido", received_at: diasAtras(40) }),
    ]);
    expect(r.get(FONTE)?.last_error).toBeNull();
  });

  it("motivo conhecido vira a frase do produto; desconhecido vira a frase genérica", async () => {
    const conhecido = await resumo([
      linha({ outcome: "recusado", reject_reason: "sem_campo_mapeavel" }),
    ]);
    expect(conhecido.r.get(FONTE)?.last_error?.message).toBe(MOTIVO_DA_RECUSA_LABEL.sem_campo_mapeavel);

    const desconhecido = await resumo([
      linha({ outcome: "recusado", reject_reason: "ECONNRESET: falha com 11999990000" }),
    ]);
    expect(desconhecido.r.get(FONTE)?.last_error?.message).toBe(FRASE_DE_ERRO_GENERICA);

    const semMotivo = await resumo([linha({ outcome: "recusado", reject_reason: null })]);
    expect(semMotivo.r.get(FONTE)?.last_error?.message).toBe(FRASE_DE_ERRO_GENERICA);
  });

  it("a frase sai traduzida no idioma de quem lê", async () => {
    const { supabase } = bancoDe([linha({ outcome: "recusado", reject_reason: "x_novo" })]);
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
