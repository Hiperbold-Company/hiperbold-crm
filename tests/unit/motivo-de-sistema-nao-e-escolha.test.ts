// @vitest-environment node
//
// O MOTIVO DE SISTEMA DA TROCA DE FUNIL NÃO É ESCOLHA DE QUEM PERDE O NEGÓCIO.
//
// `moved_to_another_pipeline` sai das métricas de perda (0266) e, desde
// 07/12/2026, o Kanban esconde o perdido com ele. Escrito por `/move`, `/lose`,
// lote, MCP ou automação, ele sumia com uma perda comercial do quadro e do
// relatório. O servidor recusa nos dois pontos por onde toda perda passa —
// `decideMotivoDaPerda` (move, lote, handlers) e `encerraDemanda` (`/lose`,
// automação, MCP) — e só a troca de funil (`/clone`, `motivoDeSistema: true`)
// grava. Reabrir não limpa `lost_reason`: o motivo de sistema herdado por uma
// perda nova sem motivo conta como ausente.

import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api/types";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { decideMotivoDaPerda, MOTIVO_DA_TRANSFERENCIA, recusaMotivoDeSistema } from "@/lib/leads/motivo-da-perda";

const PERDA = { id: "etapa-perda", is_lost: true };
const ABERTA = { id: "etapa-aberta", is_lost: false };

describe("decideMotivoDaPerda — o motivo de sistema", () => {
  it("informado numa perda: 422 lost_reason_invalid", () => {
    expect(decideMotivoDaPerda({ etapaDeDestino: PERDA, motivo: MOTIVO_DA_TRANSFERENCIA })).toMatchObject({
      ok: false,
      codigo: "lost_reason_invalid",
    });
    expect(decideMotivoDaPerda({ etapaDeDestino: PERDA, motivo: `  ${MOTIVO_DA_TRANSFERENCIA} ` }).ok).toBe(false);
  });

  it("controle: motivo comercial passa e vai no patch", () => {
    expect(decideMotivoDaPerda({ etapaDeDestino: PERDA, motivo: "price" })).toEqual({
      ok: true,
      patch: { lost_reason: "price" },
    });
  });

  it("herdado por negócio REABERTO (não perdido) e perda nova sem motivo: exige motivo, não herda", () => {
    expect(
      decideMotivoDaPerda({ etapaDeDestino: PERDA, motivoAtual: MOTIVO_DA_TRANSFERENCIA, statusAtual: "open" }),
    ).toMatchObject({ ok: false, codigo: "lost_reason_required" });
    // Sem status informado: conta como não perdido (falha fechada).
    expect(decideMotivoDaPerda({ etapaDeDestino: PERDA, motivoAtual: MOTIVO_DA_TRANSFERENCIA }).ok).toBe(false);
  });

  it("negócio que JÁ está perdido com ele (reposicionar na coluna de perda): continua passando", () => {
    expect(
      decideMotivoDaPerda({ etapaDeDestino: PERDA, motivoAtual: MOTIVO_DA_TRANSFERENCIA, statusAtual: "lost" }),
    ).toEqual({ ok: true, patch: {} });
  });

  it("controle: motivo comercial herdado segue herdável; etapa que não é de perda não pergunta nada", () => {
    expect(decideMotivoDaPerda({ etapaDeDestino: PERDA, motivoAtual: "price", statusAtual: "open" }).ok).toBe(true);
    expect(decideMotivoDaPerda({ etapaDeDestino: ABERTA, motivo: MOTIVO_DA_TRANSFERENCIA }).ok).toBe(true);
  });

  it("recusaMotivoDeSistema: só o motivo de sistema", () => {
    expect(recusaMotivoDeSistema("price")).toBeNull();
    expect(recusaMotivoDeSistema(null)).toBeNull();
    expect(recusaMotivoDeSistema(MOTIVO_DA_TRANSFERENCIA)?.codigo).toBe("lost_reason_invalid");
  });
});

describe("encerraDemanda — /lose, automação e MCP passam por aqui", () => {
  /** Client que falha se for tocado: a recusa precisa vir ANTES de qualquer leitura. */
  const intocavel = new Proxy({}, {
    get() {
      throw new Error("o banco não devia ser tocado");
    },
  }) as never;
  const ctx = { organization_id: "org-1", actor: { type: "user" as const, id: "u1" }, requestId: "req-1" };

  it("perda com o motivo de sistema, sem a liberação: 422 lost_reason_invalid antes de ler o negócio", async () => {
    const err = await encerraDemanda(intocavel, ctx, {
      leadId: "lead-1",
      desfecho: "lost",
      motivo: MOTIVO_DA_TRANSFERENCIA,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, code: "lost_reason_invalid" });
  });

  it("com motivoDeSistema: true (só o /clone), a recusa não acontece — segue para a leitura", async () => {
    const err = await encerraDemanda(intocavel, ctx, {
      leadId: "lead-1",
      desfecho: "lost",
      motivo: MOTIVO_DA_TRANSFERENCIA,
      motivoDeSistema: true,
    }).catch((e: unknown) => e);
    // Chegou ao banco (o client intocável lançou): a guarda deixou passar.
    expect(String((err as Error).message)).toContain("o banco não devia ser tocado");
  });
});
