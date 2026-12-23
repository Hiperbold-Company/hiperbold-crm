import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import {
  ehFalhaTransitoria,
  FalhaPermanenteDeIngestao,
  FalhaTransitoriaDeIngestao,
} from "@/lib/waha/falha-transitoria";
import { dispatchWahaEvent, type WahaEnvelope } from "@/lib/waha/ingest";

/**
 * A ingestão NÃO engole mais a falha do banco.
 *
 * Era `console.error` + `return` nos quatro pontos em que a mensagem do cliente
 * depende de uma escrita (contato, conversa, a mensagem recebida e a enviada pelo
 * celular), e a rota devolvia 200 — o WAHA riscava o evento e a mensagem sumia.
 * Medido em produção: três mensagens de cliente perdidas em 14/09/2026 num dia de
 * `statement timeout`.
 *
 * Aqui só se mede a FRONTEIRA: qual classe sai de `dispatchWahaEvent` para cada
 * tipo de erro do banco. O que a rota e o cron fazem com ela está em
 * `tests/unit/webhook-waha-pede-reentrega.test.ts`.
 */

type Falha = { code: string; message: string } | null;

function banco(opts: { contato?: Falha; conversa?: Falha; insert?: Falha }) {
  const consulta = () => {
    const q = {
      eq: () => q,
      in: () => q,
      is: () => q,
      limit: () => q,
      order: () => q,
      maybeSingle: async () => ({ data: null, error: null }),
    };
    return q;
  };
  return {
    from: () => ({
      select: () => consulta(),
      update: () => consulta(),
      insert: () => ({
        select: () => ({
          maybeSingle: async () =>
            opts.insert ? { data: null, error: opts.insert } : { data: { id: "msg-1" }, error: null },
        }),
      }),
    }),
    rpc: async (fn: string) => {
      if (fn === "fn_upsert_wa_contact") {
        return opts.contato ? { data: null, error: opts.contato } : { data: "contato-1", error: null };
      }
      if (fn === "fn_upsert_wa_conversation") {
        return opts.conversa ? { data: null, error: opts.conversa } : { data: "conversa-1", error: null };
      }
      return { data: null, error: null };
    },
  };
}

const SESSION = { id: "sessao-1", organization_id: "org-1" };

const recebida: WahaEnvelope = {
  event: "message.any",
  session: "default",
  payload: { id: "false_5531988887777@c.us_3EB0AAA", from: "5531988887777@c.us", fromMe: false, body: "oi" },
};
const doCelular: WahaEnvelope = {
  event: "message.any",
  session: "default",
  payload: {
    id: "true_5531988887777@c.us_3EB0BBB",
    from: "5531900000000@c.us",
    to: "5531988887777@c.us",
    fromMe: true,
    body: "respondi pelo celular",
  },
};

const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };
const NOT_NULL = { code: "23502", message: "null value in column violates not-null constraint" };

const despacha = (admin: unknown, env: WahaEnvelope) =>
  dispatchWahaEvent(admin as never, SESSION as never, env, "req-1");

describe("a régua: transitória ou permanente", () => {
  it.each([
    ["57014", true], // statement timeout — o caso medido
    ["08006", true], // conexão caiu
    ["53300", true], // conexões esgotadas
    ["40001", true], // serialização
    ["PGRST000", true], // PostgREST sem banco
    ["PGRST002", true], // PostgREST sem cache de schema
    ["", true], // fetch failed / 5xx do gateway: sem código
    ["23502", false], // not-null: o mesmo corpo falha sempre
    ["22P02", false], // tipo inválido
    ["42501", false], // permissão
    ["P0001", false], // raise exception de regra
    ["PGRST116", false], // pedido malformado
  ])("código %s → transitória=%s", (code, esperado) => {
    expect(ehFalhaTransitoria({ code, message: "x" })).toBe(esperado);
  });

  it("erro sem campo `code` nenhum é transitório (na dúvida, reentrega)", () => {
    expect(ehFalhaTransitoria({ message: "TypeError: fetch failed" })).toBe(true);
  });
});

describe("a ingestão lança em vez de engolir", () => {
  it("timeout no INSERT da mensagem recebida → FalhaTransitoriaDeIngestao", async () => {
    await expect(despacha(banco({ insert: TIMEOUT }), recebida)).rejects.toBeInstanceOf(
      FalhaTransitoriaDeIngestao,
    );
  });

  it("timeout no upsert do contato → FalhaTransitoriaDeIngestao", async () => {
    await expect(despacha(banco({ contato: TIMEOUT }), recebida)).rejects.toBeInstanceOf(
      FalhaTransitoriaDeIngestao,
    );
  });

  it("PostgREST sem banco no upsert da conversa → FalhaTransitoriaDeIngestao", async () => {
    await expect(
      despacha(banco({ conversa: { code: "PGRST000", message: "could not connect" } }), recebida),
    ).rejects.toBeInstanceOf(FalhaTransitoriaDeIngestao);
  });

  it("timeout no INSERT da mensagem enviada pelo celular → FalhaTransitoriaDeIngestao", async () => {
    await expect(despacha(banco({ insert: TIMEOUT }), doCelular)).rejects.toBeInstanceOf(
      FalhaTransitoriaDeIngestao,
    );
  });

  it("erro de dado no INSERT → FalhaPermanenteDeIngestao (a rota não pede reentrega)", async () => {
    await expect(despacha(banco({ insert: NOT_NULL }), recebida)).rejects.toBeInstanceOf(
      FalhaPermanenteDeIngestao,
    );
  });

  it("23505 continua sendo dedup: não lança", async () => {
    await expect(
      despacha(banco({ insert: { code: "23505", message: "duplicate key" } }), recebida),
    ).resolves.toBeUndefined();
  });

  it("controle: banco saudável não lança", async () => {
    await expect(despacha(banco({}), recebida)).resolves.toBeUndefined();
  });
});

/**
 * GRUPO LIGADO: a mesma régua. O `catch` de `ingerirMensagemDeGrupo` só registrava no
 * log, a rota devolvia 200, e a mensagem do grupo sumia.
 */
describe("mensagem de grupo: a falha do banco também sobe", () => {
  const doGrupo: WahaEnvelope = {
    event: "message.any",
    session: "default",
    payload: {
      id: "false_120363000000000001@g.us_3EB0CCC_5531988887777@c.us",
      from: "120363000000000001@g.us",
      fromMe: false,
      body: "oi, grupo",
    },
  };
  const doCelularNoGrupo: WahaEnvelope = {
    ...doGrupo,
    payload: { ...doGrupo.payload, id: "true_120363000000000001@g.us_3EB0DDD", to: "120363000000000001@g.us", fromMe: true },
  };

  function bancoComGrupo(o: { leitura?: Falha; insert?: Falha; ligado?: boolean; explode?: Error } = {}) {
    const inseridas: Array<Record<string, unknown>> = [];
    const grupo = { id: "g-1", subject: "Equipe", contact_id: "ct-1", conversation_id: "cv-1", ia_responde: false };
    const consulta = (tabela: string) => {
      const q = {
        eq: () => q,
        in: () => q,
        is: () => q,
        limit: () => q,
        order: () => q,
        select: () => q,
        maybeSingle: async () => {
          if (tabela !== "channel_session_groups") return { data: null, error: null };
          if (o.leitura) return { data: null, error: o.leitura };
          return { data: o.ligado === false ? null : grupo, error: null };
        },
      };
      return q;
    };
    const admin = {
      from: (tabela: string) => ({
        select: () => consulta(tabela),
        update: () => consulta(tabela),
        insert: (linha: Record<string, unknown>) => ({
          select: () => ({
            maybeSingle: async () => {
              if (o.explode) throw o.explode;
              if (o.insert) return { data: null, error: o.insert };
              inseridas.push(linha);
              return { data: { id: "msg-1" }, error: null };
            },
          }),
        }),
      }),
      rpc: async () => ({ data: null, error: null }),
    };
    return { admin, inseridas };
  }

  it("controle: grupo ligado e banco saudável, a mensagem entra", async () => {
    const { admin, inseridas } = bancoComGrupo();
    await despacha(admin, doGrupo);
    expect(inseridas).toEqual([
      expect.objectContaining({ organization_id: "org-1", conversation_id: "cv-1", external_id: doGrupo.payload!.id }),
    ]);
  });

  it.each([["recebida", doGrupo], ["enviada pelo celular", doCelularNoGrupo]])(
    "timeout ao gravar a %s → FalhaTransitoriaDeIngestao, e a reentrega grava uma vez",
    async (_nome, envelope) => {
      await expect(despacha(bancoComGrupo({ insert: TIMEOUT }).admin, envelope)).rejects.toBeInstanceOf(
        FalhaTransitoriaDeIngestao,
      );
      const depois = bancoComGrupo();
      await despacha(depois.admin, envelope);
      expect(depois.inseridas).toHaveLength(1);
    },
  );

  it("timeout ao ler se o grupo está ligado → transitória: não é o mesmo que desligado", async () => {
    await expect(despacha(bancoComGrupo({ leitura: TIMEOUT }).admin, doGrupo)).rejects.toBeInstanceOf(
      FalhaTransitoriaDeIngestao,
    );
  });

  it("5xx do gateway, que chega sem `code` → transitória", async () => {
    const gateway = { message: "<html>502 Bad Gateway</html>" } as unknown as Falha;
    await expect(despacha(bancoComGrupo({ insert: gateway }).admin, doGrupo)).rejects.toBeInstanceOf(
      FalhaTransitoriaDeIngestao,
    );
  });

  it("erro de dado → FalhaPermanenteDeIngestao: a rota não pede reentrega", async () => {
    await expect(despacha(bancoComGrupo({ insert: NOT_NULL }).admin, doGrupo)).rejects.toBeInstanceOf(
      FalhaPermanenteDeIngestao,
    );
  });

  it("defeito de código não vira pedido de reentrega", async () => {
    const defeito = new TypeError("x is not a function");
    await expect(despacha(bancoComGrupo({ explode: defeito }).admin, doGrupo)).rejects.toBe(defeito);
  });

  it("23505 (reentrega do que já entrou) e grupo desligado: não lançam nem gravam", async () => {
    const repetida = bancoComGrupo({ insert: { code: "23505", message: "duplicate key" } });
    await expect(despacha(repetida.admin, doGrupo)).resolves.toBeUndefined();
    const desligado = bancoComGrupo({ ligado: false });
    await expect(despacha(desligado.admin, doGrupo)).resolves.toBeUndefined();
    expect([...repetida.inseridas, ...desligado.inseridas]).toEqual([]);
  });
});
