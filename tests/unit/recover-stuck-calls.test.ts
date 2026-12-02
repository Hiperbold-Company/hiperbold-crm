/**
 * A REGRA do cron `recover-stuck-calls`.
 *
 * Ligação SIP recebida que caía antes de o AudioSocket conectar ficava
 * `voice_calls.status='ringing'` para sempre, e o painel de voz a adotava no
 * boot como "ligação chegando" (medido numa VPS em 2026-11-04). Cada propriedade
 * abaixo existe porque errar nela recria um defeito:
 *
 *   1. só mexe em `starting`/`ringing` mais velha que o prazo, medida por
 *      `created_at` — encerrar cedo derruba toque de verdade;
 *   2. o UPDATE repete o filtro de status — sem esse claim, uma ligação
 *      atendida entre o SELECT e o UPDATE seria encerrada no meio da conversa;
 *   3. o UPDATE filtra `organization_id` — é service role, sem RLS;
 *   4. rodada que a corrida esvaziou não conta como encerramento.
 */
import { describe, expect, it } from "vitest";

import {
  STATUS_DE_TOQUE,
  STUCK_CALL_AFTER_MS,
  recoverStuckCalls,
  NAO_ATENDIDA_POR_NINGUEM,
  RECEBIDA_COM_DONO_PRESA_APOS_MS,
  filtroDeLigacaoPresa,
} from "@/app/api/v1/cron/recover-stuck-calls/route";

interface Chamada {
  op: string;
  tabela: string;
  filtros: Record<string, unknown>;
  valores?: Record<string, unknown>;
}

/**
 * Dublê mínimo: registra o que foi pedido e devolve o que a rodada encontraria.
 * Método não previsto estoura, para o teste não passar por um caminho que ele
 * não modela.
 */
function clientDuble(presas: { id: string; organization_id: string }[], atualizadas?: { id: string }[]) {
  const chamadas: Chamada[] = [];
  const client = {
    from(tabela: string) {
      const filtros: Record<string, unknown> = {};
      let valores: Record<string, unknown> | undefined;
      let op = "select";
      const cadeia = {
        select: () => cadeia,
        update(v: Record<string, unknown>) {
          op = "update";
          valores = v;
          return cadeia;
        },
        eq(col: string, val: unknown) {
          filtros[`eq:${col}`] = val;
          return cadeia;
        },
        in(col: string, val: unknown) {
          filtros[`in:${col}`] = val;
          return cadeia;
        },
        or(val: string) {
          filtros["or"] = val;
          return cadeia;
        },
        lt(col: string, val: unknown) {
          filtros[`lt:${col}`] = val;
          return cadeia;
        },
        limit: () => cadeia,
        then(resolve: (r: unknown) => void) {
          chamadas.push({ op, tabela, filtros, valores });
          if (op === "select") return resolve({ data: presas, error: null });
          const ids = (filtros["in:id"] as string[]) ?? [];
          return resolve({ data: atualizadas ?? ids.map((id) => ({ id })), error: null });
        },
      };
      return cadeia;
    },
  };
  return { client: client as never, chamadas };
}

const AGORA = new Date("2026-11-04T12:00:00.000Z");
const ORG_A = "00000000-0000-4000-8000-00000000000a";
const ORG_B = "00000000-0000-4000-8000-00000000000b";

describe("recover-stuck-calls", () => {
  it("procura só ligações em toque mais velhas que o prazo, por created_at", async () => {
    const { client, chamadas } = clientDuble([]);
    const r = await recoverStuckCalls(client, AGORA, "req");

    expect(r).toEqual({ scanned: 0, ended: 0, organizations: 0 });
    expect(chamadas).toHaveLength(1);
    const [busca] = chamadas;
    expect(busca!.tabela).toBe("voice_calls");
    expect(busca!.filtros["in:status"]).toEqual(["starting", "ringing"]);
    expect(busca!.filtros["lt:created_at"]).toBe(new Date(AGORA.getTime() - STUCK_CALL_AFTER_MS).toISOString());
  });

  it("não considera `connected` presa: ligação longa não tem prazo", () => {
    expect(STATUS_DE_TOQUE).not.toContain("connected");
    expect(STATUS_DE_TOQUE).not.toContain("ended");
  });

  it("encerra como timeout, por organização, repetindo o filtro de status no UPDATE", async () => {
    const { client, chamadas } = clientDuble([
      { id: "c1", organization_id: ORG_A },
      { id: "c2", organization_id: ORG_A },
      { id: "c3", organization_id: ORG_B },
    ]);
    const r = await recoverStuckCalls(client, AGORA, "req");

    expect(r).toEqual({ scanned: 3, ended: 3, organizations: 2 });
    const updates = chamadas.filter((c) => c.op === "update");
    expect(updates).toHaveLength(2);
    for (const u of updates) {
      expect(u.tabela).toBe("voice_calls");
      expect(u.valores).toEqual({ status: "ended", end_reason: "timeout", ended_at: AGORA.toISOString() });
      expect(u.filtros["in:status"]).toEqual(["starting", "ringing"]);
    }
    expect(updates.map((u) => [u.filtros["eq:organization_id"], u.filtros["in:id"]])).toEqual([
      [ORG_A, ["c1", "c2"]],
      [ORG_B, ["c3"]],
    ]);
  });

  it("a ligação que a corrida levou (atendida no meio) não conta como encerrada", async () => {
    const { client } = clientDuble([{ id: "c1", organization_id: ORG_A }], []);
    const r = await recoverStuckCalls(client, AGORA, "req");
    expect(r).toEqual({ scanned: 1, ended: 0, organizations: 0 });
  });

  it("não encerra a recebida que alguém já atendeu (dono gravado), nem na busca nem no UPDATE", async () => {
    expect(NAO_ATENDIDA_POR_NINGUEM).toBe("owner_user_id.is.null,direction.eq.outbound");
    const { client, chamadas } = clientDuble([{ id: "c1", organization_id: ORG_A }]);
    await recoverStuckCalls(client, AGORA, "req");
    const busca = chamadas.find((c) => c.op === "select");
    const update = chamadas.find((c) => c.op === "update");
    expect(busca!.filtros["or"]).toBe(filtroDeLigacaoPresa(AGORA));
    expect(update!.filtros["or"]).toBe(filtroDeLigacaoPresa(AGORA));
  });

  it("recebida com dono presa em toque é encerrada só depois de 4 h; sem dono e feita seguem em 5 min", () => {
    const min = 60 * 1000;
    const casos: Array<[string, Linha, boolean]> = [
      ["recebida sem dono, 6 min", { owner_user_id: null, direction: "inbound", idadeMs: 6 * min }, true],
      ["recebida sem dono, 4 min", { owner_user_id: null, direction: "inbound", idadeMs: 4 * min }, false],
      ["feita com dono, 6 min", { owner_user_id: "u1", direction: "outbound", idadeMs: 6 * min }, true],
      ["recebida com dono, 6 min", { owner_user_id: "u1", direction: "inbound", idadeMs: 6 * min }, false],
      ["recebida com dono, 3 h 59", { owner_user_id: "u1", direction: "inbound", idadeMs: 239 * min }, false],
      ["recebida com dono, 4 h 01", { owner_user_id: "u1", direction: "inbound", idadeMs: 241 * min }, true],
    ];
    expect(RECEBIDA_COM_DONO_PRESA_APOS_MS).toBe(240 * min);
    for (const [nome, linha, esperado] of casos) {
      expect(seriaEncerrada(linha), nome).toBe(esperado);
    }
  });
});

interface Linha {
  owner_user_id: string | null;
  direction: "inbound" | "outbound";
  idadeMs: number;
}

/**
 * Avalia o filtro que a rota manda ao PostgREST (`lt created_at` de 5 min E o
 * `.or()`) contra uma linha — o subconjunto da sintaxe que a rota usa.
 */
function seriaEncerrada(l: Linha): boolean {
  const criada = new Date(AGORA.getTime() - l.idadeMs).toISOString();
  if (!(criada < new Date(AGORA.getTime() - STUCK_CALL_AFTER_MS).toISOString())) return false;
  const termos = filtroDeLigacaoPresa(AGORA).match(/[a-z_]+\.[a-z]+\.(?:"[^"]*"|[^,]+)/g) ?? [];
  expect(termos).toHaveLength(3);
  return termos.some((termo) => {
    const [col, op, ...resto] = termo.split(".");
    const valor = resto.join(".").replace(/^"|"$/g, "");
    const atual = col === "created_at" ? criada : (l as unknown as Record<string, unknown>)[col!];
    if (op === "is" && valor === "null") return atual === null;
    if (op === "eq") return atual === valor;
    if (op === "lt") return String(atual) < valor;
    throw new Error(`operador inesperado: ${termo}`);
  });
}
