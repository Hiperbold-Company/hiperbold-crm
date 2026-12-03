import { describe, expect, it } from "vitest";

import { motivoDoNegocioDaExecucaoPg } from "./turn-bridge";

/**
 * A condição «Motivo da perda» pergunta pelo negócio QUE DISPAROU o fluxo (`vars._lead_id`) quando a
 * inscrição o conhece; só cai no card mais recente do contato quando não há, ou quando o id não é
 * deste contato/organização. Dublê só do Postgres (`pool.query`), que devolve a linha pedida.
 */
function poolCom(linhas: Record<string, { org: string; contato: string; status: string; lost_reason: string | null }>) {
  const consultas: unknown[][] = [];
  return {
    consultas,
    pool: {
      async query(_sql: string, params: unknown[]) {
        consultas.push(params);
        const [org, contato, id] = params as [string, string, string];
        const l = linhas[id];
        return { rows: l && l.org === org && l.contato === contato ? [{ status: l.status, lost_reason: l.lost_reason }] : [] };
      },
    } as never,
  };
}

const MAIS_RECENTE_ABERTO = { status: "open", lost_reason: null };

describe("motivoDoNegocioDaExecucaoPg", () => {
  it("o negócio da execução perdido vence o card mais recente aberto", async () => {
    const { pool, consultas } = poolCom({ n1: { org: "o", contato: "c", status: "lost", lost_reason: "price" } });
    expect(await motivoDoNegocioDaExecucaoPg(pool, "o", "c", "n1", MAIS_RECENTE_ABERTO)).toBe("price");
    expect(consultas[0]).toEqual(["o", "c", "n1"]);
  });

  it("negócio da execução reaberto não tem motivo, mesmo que o mais recente esteja perdido", async () => {
    const { pool } = poolCom({ n1: { org: "o", contato: "c", status: "open", lost_reason: "price" } });
    expect(await motivoDoNegocioDaExecucaoPg(pool, "o", "c", "n1", { status: "lost", lost_reason: "other" })).toBeNull();
  });

  it("id de outro contato ou organização não vale: cai no card mais recente", async () => {
    const { pool } = poolCom({ n1: { org: "outra", contato: "c", status: "lost", lost_reason: "price" } });
    expect(await motivoDoNegocioDaExecucaoPg(pool, "o", "c", "n1", { status: "lost", lost_reason: "other" })).toBe("other");
  });

  it("sem negócio da execução: o card mais recente, sem consultar de novo", async () => {
    const { pool, consultas } = poolCom({});
    expect(await motivoDoNegocioDaExecucaoPg(pool, "o", "c", null, { status: "lost", lost_reason: "other" })).toBe("other");
    expect(consultas).toHaveLength(0);
  });
});
