import { describe, expect, it } from "vitest";

import { listConversationsHandler } from "@/app/api/v1/conversations/_handler";
import { aguardaResposta } from "@/lib/inbox/aguardando-resposta";
import { julgarAtualizacao } from "@/lib/inbox/atualizacao-da-lista";
import { filtrosAuxiliaresAtivos } from "@/lib/inbox/filtros-ativos";
import { listConversationsQuerySchema } from "@/lib/schemas";
import type { ConversationsFilters } from "@/hooks/inbox/useConversationsRealtime";

/**
 * "AGUARDANDO RESPOSTA" — A ÚLTIMA MENSAGEM É DO CLIENTE (migration 1027).
 *
 * O filtro atravessa as mesmas peças do "Não lidos": schema, rota, handler (no
 * BANCO, sobre a consulta que já filtra a organização), contagem, julgamento do
 * evento em tempo real e o rótulo do vazio por filtro. A semântica da coluna
 * gerada é provada no Postgres em `tests/invariants/conversa-aguardando-resposta.test.ts`;
 * aqui se mede que o handler EMITE o predicado e que a régua do cliente é a mesma.
 */

interface Chamada {
  tabela: string;
  metodo: string;
  args: unknown[];
}

/** Dublê que registra a cadeia por tabela — o padrão de `nao-lidos-filtra-no-banco`. */
function fakeSupabase() {
  const chamadas: Chamada[] = [];
  const client = {
    from: (tabela: string) => {
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === "then") {
              return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
            }
            return (...args: unknown[]) => {
              chamadas.push({ tabela, metodo: String(prop), args });
              return proxy;
            };
          },
        },
      );
      return proxy;
    },
  };
  return { client: client as never, chamadas };
}

const ctx = {
  organization_id: "org-1",
  requestId: "req-1",
  actor: { type: "user" as const, id: "user-1" },
} as never;

async function listar(query: Record<string, unknown>) {
  const { client, chamadas } = fakeSupabase();
  await listConversationsHandler(client, ctx, { limit: 50, ...query } as never);
  return chamadas
    .filter((x) => x.tabela === "conversations" && x.metodo === "eq")
    .map((x) => x.args.join(":"));
}

describe("a lista filtra \"Aguardando resposta\" no banco", () => {
  it("com `awaiting_reply=true`, pede a coluna gerada e exclui grupos", async () => {
    const eqs = await listar({ awaiting_reply: "true" });
    expect(eqs).toContain("awaiting_reply:true");
    expect(eqs).toContain("is_group:false");
  });

  it("⛔ compõe sobre a consulta que já filtra a organização (admin client)", async () => {
    const eqs = await listar({ awaiting_reply: "true" });
    expect(eqs).toContain("organization_id:org-1");
  });

  it("CONTROLE: sem o filtro (ou com `false`), nenhum predicado é emitido", async () => {
    for (const q of [{}, { awaiting_reply: "false" }]) {
      const eqs = await listar(q);
      expect(eqs).not.toContain("awaiting_reply:true");
      expect(eqs).not.toContain("is_group:false");
    }
  });

  it("o schema aceita só \"true\"/\"false\" — `coerce` leria \"false\" como verdadeiro", () => {
    expect(listConversationsQuerySchema.safeParse({ awaiting_reply: "true" }).success).toBe(true);
    expect(listConversationsQuerySchema.safeParse({ awaiting_reply: "false" }).success).toBe(true);
    expect(listConversationsQuerySchema.safeParse({ awaiting_reply: "sim" }).success).toBe(false);
  });
});

describe("a régua do cliente é a da coluna", () => {
  const T1 = "2026-11-30T10:00:00.000Z";
  const T2 = "2026-11-30T10:05:00.000Z";

  it("inbound depois do outbound aguarda; outbound depois não", () => {
    expect(aguardaResposta({ last_inbound_at: T2, last_outbound_at: T1 })).toBe(true);
    expect(aguardaResposta({ last_inbound_at: T1, last_outbound_at: T2 })).toBe(false);
  });

  it("sem mensagem nossa aguarda; sem mensagem do cliente não", () => {
    expect(aguardaResposta({ last_inbound_at: T1, last_outbound_at: null })).toBe(true);
    expect(aguardaResposta({ last_inbound_at: null, last_outbound_at: T1 })).toBe(false);
    expect(aguardaResposta({})).toBe(false);
  });

  it("empate não é espera (`>` estrito, como a coluna)", () => {
    expect(aguardaResposta({ last_inbound_at: T1, last_outbound_at: T1 })).toBe(false);
  });

  it("grupo nunca aguarda resposta", () => {
    expect(aguardaResposta({ last_inbound_at: T2, last_outbound_at: T1, is_group: true })).toBe(false);
  });
});

describe("o evento em tempo real tira da lista quem foi respondido", () => {
  const anterior = {
    id: "c-1",
    status: "open",
    is_group: false,
    last_inbound_at: "2026-11-30T10:05:00.000Z",
    last_outbound_at: "2026-11-30T10:00:00.000Z",
    unread_count_for_assignee: 1,
  } as never;
  const filtros: ConversationsFilters = { awaiting_reply: true };

  it("resposta nossa (outbound mais novo) ⇒ sai", () => {
    expect(
      julgarAtualizacao(anterior, { last_outbound_at: "2026-11-30T10:06:00.000Z" }, filtros),
    ).toBe("sai");
  });

  it("nova mensagem do cliente ⇒ fica", () => {
    expect(
      julgarAtualizacao(anterior, { last_inbound_at: "2026-11-30T10:07:00.000Z" }, filtros),
    ).toBe("fica");
  });

  it("abrir a conversa (zerar não lidas) NÃO a tira do filtro", () => {
    expect(julgarAtualizacao(anterior, { unread_count_for_assignee: 0 }, filtros)).toBe("fica");
  });
});

describe("o vazio por filtro nomeia o filtro", () => {
  it("\"Aguardando resposta\" aparece entre os ativos", () => {
    expect(filtrosAuxiliaresAtivos({ awaiting_reply: true })).toEqual(["Aguardando resposta"]);
    expect(filtrosAuxiliaresAtivos({ unread: true, awaiting_reply: true })).toEqual([
      "Não lidos",
      "Aguardando resposta",
    ]);
    expect(filtrosAuxiliaresAtivos({})).toEqual([]);
  });
});
