import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EntradaDeMensagem } from "@/lib/channels/pos-entrada";

/**
 * A CHAVE "CRIAR NEGÓCIO NO FUNIL" DA CONEXÃO (`channel_sessions.cria_negocio`).
 *
 * Desligada, a mensagem entra no chat e segue por TODOS os outros efeitos
 * (opt-out, despacho do agente) — só o nascimento do negócio é pulado. Só
 * `false` explícito desliga: leitura com erro, linha ausente ou conversa sem
 * conexão criam o negócio como sempre.
 */

const garantirLeadDaConversa = vi.fn(async () => ({ criado: true, leadId: "lead-1" }) as never);
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/encerramento", () => ({ encerraDemanda: vi.fn(async () => ({}) as never) }));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: (...a: unknown[]) => garantirLeadDaConversa(...(a as [])),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/leads/origem-por-horario", () => ({ casarOrigemPorHorario: vi.fn(async () => {}) }));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({
  acelerarFollowupDoInbound: vi.fn(async () => {}),
  drenarEventosDoInbound: vi.fn(async () => {}),
  acelerarPipelineDeEventos: vi.fn(async () => {}),
  kickLocalPipeline: vi.fn(async () => {}),
}));

let chave: { data: { cria_negocio: boolean } | null; error: { message: string } | null } = { data: null, error: null };
let filtrosDaChave: Array<[string, unknown]> = [];
let sequencia: string[] = [];
let updates: Array<Record<string, unknown>> = [];

/** Builder encadeável e aguardável; só `channel_sessions.select("cria_negocio")` responde com a chave. */
function builder(tabela: string, colunas?: string): Record<string, unknown> {
  const ehChave = tabela === "channel_sessions" && colunas === "cria_negocio";
  const b: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") {
          return (ok: (v: unknown) => void) => Promise.resolve({ data: null, error: null }).then(ok);
        }
        if (prop === "eq") {
          return (col: string, val: unknown) => {
            if (ehChave) filtrosDaChave.push([col, val]);
            return b;
          };
        }
        if (prop === "maybeSingle") {
          return async () => (ehChave ? chave : { data: null, count: null, error: null });
        }
        return () => b;
      },
    },
  );
  return b;
}

const admin = {
  from(tabela: string) {
    return {
      select: (colunas: string) => builder(tabela, colunas),
      update: (p: Record<string, unknown>) => {
        updates.push(p);
        return builder(tabela);
      },
    };
  },
  async rpc(nome: string, args: Record<string, unknown>) {
    sequencia.push(`rpc:${args.p_event_type ?? nome}`);
    return { error: null };
  },
} as never;

const ENTRADA: EntradaDeMensagem = {
  organizationId: "org-1",
  contactId: "contato-1",
  conversationId: "conversa-1",
  messageId: "msg-1",
  channelSessionId: "sessao-1",
  texto: "oi, tudo bem?",
  nomeDoContato: "Cliente",
  requestId: "req-1",
  origem: "canal_de_teste",
};

async function rodar(over: Partial<EntradaDeMensagem> = {}) {
  const { aplicarEfeitosPosEntrada } = await import("@/lib/channels/pos-entrada");
  await aplicarEfeitosPosEntrada(admin, { ...ENTRADA, ...over });
}

beforeEach(() => {
  chave = { data: null, error: null };
  filtrosDaChave = [];
  sequencia = [];
  updates = [];
  garantirLeadDaConversa.mockClear();
});

describe("chave cria_negocio da conexão", () => {
  it("false: o negócio NÃO nasce, e o opt-out e o despacho do agente seguem", async () => {
    chave = { data: { cria_negocio: false }, error: null };
    await rodar({ texto: "PARAR" });
    expect(garantirLeadDaConversa).not.toHaveBeenCalled();
    expect(updates.some((u) => u.is_blocked === true)).toBe(true); // opt-out gravado
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested"); // despacho preservado
  });

  it("false: lê com a organização e a conexão da entrada", async () => {
    chave = { data: { cria_negocio: false }, error: null };
    await rodar();
    expect(filtrosDaChave).toEqual([
      ["organization_id", "org-1"],
      ["id", "sessao-1"],
    ]);
  });

  it("true: o negócio nasce", async () => {
    chave = { data: { cria_negocio: true }, error: null };
    await rodar();
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
  });

  it("erro na leitura: o negócio nasce (fail-open)", async () => {
    chave = { data: null, error: { message: "boom" } };
    await rodar();
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
  });

  it("sem channelSessionId: o negócio nasce e a chave nem é lida", async () => {
    chave = { data: { cria_negocio: false }, error: null };
    await rodar({ channelSessionId: "" });
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(filtrosDaChave).toEqual([]);
  });
});
