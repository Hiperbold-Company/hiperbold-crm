import { describe, expect, it } from "vitest";

/**
 * D-262 — a saudação automática do app WhatsApp Business
 * (`metadata.resposta_automatica_do_app = true`) não é resposta da empresa.
 *
 * Cada ponto que pergunta "a empresa já respondeu?" roda com o código real e uma
 * leitura de memória que APLICA os filtros. Todo caso tem o controle: a mesma
 * saída SEM a marca (uma pessoa) continua contando como resposta.
 */

import {
  lastInboundSinceLastOutbound,
  respostaAoEnvioDoFluxo,
} from "@/lib/agent-engine/agent/followup-turn";
import type { LeadContext } from "@/lib/agent-engine/edge/crm/get-lead-context";
import { contatosQueSoResponderamAAutomacao } from "@/lib/followup/resposta-a-automacao";
import { respondidosSoPelaSaudacao } from "@/lib/followup/silence-sweep";
import { mensagensPendentesDoTurno } from "@/lib/mcp/conferencia-de-campos";
import type { McpContext } from "@/lib/mcp/types";

const ORG = "org-1";
const MARCA = { resposta_automatica_do_app: true };

type Linha = Record<string, unknown>;

/** `coluna` ou `coluna->>chave`, com o NULL do SQL para chave ausente. */
function valor(linha: Linha, coluna: string): unknown {
  const [base, chave] = coluna.split("->>");
  const v = linha[base!];
  if (chave === undefined) return v;
  if (v === null || typeof v !== "object") return undefined;
  const dentro = (v as Linha)[chave];
  return dentro === undefined || dentro === null ? undefined : String(dentro);
}

/** Leitura do PostgREST que aplica eq/in/gte/lte/gt/order/limit/range; filtro não modelado estoura. */
function adminDeMemoria(tabelas: Record<string, Linha[]>) {
  const from = (tabela: string) => {
    let r = [...(tabelas[tabela] ?? [])];
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => ((r = r.filter((l) => valor(l, c) === v)), q),
      in: (c: string, v: unknown[]) => ((r = r.filter((l) => v.includes(valor(l, c)))), q),
      gte: (c: string, v: string) => ((r = r.filter((l) => String(valor(l, c)) >= v)), q),
      lte: (c: string, v: string) => ((r = r.filter((l) => String(valor(l, c)) <= v)), q),
      gt: (c: string, v: string) => ((r = r.filter((l) => String(valor(l, c)) > v)), q),
      order: (c: string, o?: { ascending?: boolean }) => {
        const asc = o?.ascending !== false;
        r.sort((a, b) => String(valor(a, c)).localeCompare(String(valor(b, c))) * (asc ? 1 : -1));
        return q;
      },
      limit: (n: number) => ((r = r.slice(0, n)), q),
      range: (de: number, ate: number) => ((r = r.slice(de, ate + 1)), q),
      maybeSingle: async () => ({ data: r[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: r, error: null }).then(ok),
    };
    return new Proxy(q, {
      get: (alvo, prop) => {
        if (prop in alvo) return alvo[prop as string];
        throw new Error(`filtro não modelado: ${String(prop)}`);
      },
    });
  };
  return { from } as never;
}

describe("follow-up: a saudação não é 'a última vez que falamos'", () => {
  const ctx = (messages: Array<Partial<LeadContext["messages"][number]>>) =>
    ({ messages }) as unknown as LeadContext;
  const entrada = (body: string, sent_at: string) => ({ direction: "inbound" as const, body, sent_at });
  const saida = (sent_at: string, marcada: boolean) => ({
    direction: "outbound" as const,
    body: "Olá! Já vamos te atender.",
    sent_at,
    ...(marcada ? { resposta_automatica_do_app: true as const } : {}),
  });

  it("lead escreveu, o fluxo falou, a saudação saiu e o lead respondeu: a resposta é vista", () => {
    // O lead respondeu ao fluxo às 10:05; a saudação (10:05:01) não é a última fala nossa.
    const historico = [
      saida("2026-12-20T10:00:00Z", false),
      entrada("sim, quero", "2026-12-20T10:05:00Z"),
      saida("2026-12-20T10:05:01Z", true),
    ];
    expect(lastInboundSinceLastOutbound(ctx(historico))?.body).toBe("sim, quero");
    // Controle: a mesma saída SEM a marca é uma pessoa, e quita a resposta.
    historico[2] = saida("2026-12-20T10:05:01Z", false);
    expect(lastInboundSinceLastOutbound(ctx(historico))).toBeNull();
  });

  it("a mensagem do fluxo não é a saudação: a resposta ao fluxo continua achada", () => {
    // Fluxo às 10:00; o lead respondeu às 10:15 e a saudação saiu 1 s depois.
    // O passo de envio fechou às 10:20.
    const historico = [
      saida("2026-12-20T10:00:00Z", false),
      entrada("tenho interesse", "2026-12-20T10:15:00Z"),
      saida("2026-12-20T10:15:01Z", true),
    ];
    const fechado = new Date("2026-12-20T10:20:00Z");
    expect(respostaAoEnvioDoFluxo(ctx(historico), fechado)?.body).toBe("tenho interesse");
    // Controle: sem a marca, a saída das 10:15:01 é tomada como a mensagem do
    // fluxo (a régua de sempre, pela posição), e nada veio depois dela.
    historico[2] = saida("2026-12-20T10:15:01Z", false);
    expect(respostaAoEnvioDoFluxo(ctx(historico), fechado)).toBeNull();
  });
});

describe("resposta a mensagem automática: a saudação não é o que o cliente respondeu", () => {
  const rodar = (marcada: boolean) =>
    contatosQueSoResponderamAAutomacao(
      adminDeMemoria({
        messages: [
          { conversation_id: "conv-1", organization_id: ORG, direction: "outbound", sent_via: "automation", sent_at: "2026-12-20T09:07:00.000Z", metadata: {} },
          // ❤️ ao parabéns às 09:20, a saudação 1 s depois e outro ❤️ às 09:21.
          { conversation_id: "conv-1", organization_id: ORG, direction: "inbound", type: "text", body: "❤️", sent_at: "2026-12-20T09:20:00.000Z" },
          { conversation_id: "conv-1", organization_id: ORG, direction: "outbound", sent_via: "external_device", sent_at: "2026-12-20T09:20:01.000Z", metadata: marcada ? MARCA : {} },
          { conversation_id: "conv-1", organization_id: ORG, direction: "inbound", type: "text", body: "❤️", sent_at: "2026-12-20T09:21:00.000Z" },
        ],
      }),
      ORG,
      [{ contactId: "contato-1", conversationId: "conv-1", inboundAt: "2026-12-20T09:21:00.000Z" }],
    );

  it("só reagiu ao parabéns, com a saudação no meio: fora do fluxo de silêncio", async () => {
    expect(await rodar(true)).toEqual(new Set(["contato-1"]));
  });

  it("controle: uma PESSOA escreveu no meio — ele respondeu a ela, e segue elegível", async () => {
    expect(await rodar(false)).toEqual(new Set());
  });
});

describe("silêncio com 'exige resposta da equipe': a saudação não quita a dívida", () => {
  const admin = (marcada: boolean) =>
    adminDeMemoria({
      messages: [
        { id: "m1", organization_id: ORG, conversation_id: "conv-1", direction: "outbound", sent_at: "2026-12-20T10:00:01.000Z", metadata: marcada ? MARCA : {} },
        { id: "m2", organization_id: ORG, conversation_id: "conv-2", direction: "outbound", sent_at: "2026-12-20T11:00:00.000Z", metadata: {} },
      ],
    });
  const candidatos = [
    { contactId: "c1", conversationId: "conv-1", saidaEm: "2026-12-20T10:00:01.000Z" },
    { contactId: "c2", conversationId: "conv-2", saidaEm: "2026-12-20T11:00:00.000Z" },
  ];

  it("a última saída é a saudação: não respondido; a de gente continua respondida", async () => {
    expect(await respondidosSoPelaSaudacao(admin(true), ORG, candidatos)).toEqual(new Set(["c1"]));
  });

  it("controle: sem a marca, ninguém sai dos respondidos", async () => {
    expect(await respondidosSoPelaSaudacao(admin(false), ORG, candidatos)).toEqual(new Set());
  });

  it("leitura que falha conta como não respondido (falha fechada)", async () => {
    const quebrado = {
      from: () =>
        new Proxy(
          {},
          {
            get: (_a, prop) =>
              prop === "then"
                ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "x" } }).then(ok)
                : () => quebrado.from(),
          },
        ),
    };
    expect(await respondidosSoPelaSaudacao(quebrado as never, ORG, candidatos)).toEqual(new Set(["c1", "c2"]));
  });
});

describe("conferência de campos: a saudação não separa as falas do cliente", () => {
  const conferir = (marcada: boolean) =>
    mensagensPendentesDoTurno({
      organizationId: ORG,
      contatoDoTurno: "contato-1",
      supabase: adminDeMemoria({
        conversations: [{ id: "conv-1", organization_id: ORG, contact_id: "contato-1", updated_at: "2026-12-20T10:00:00Z" }],
        messages: [
          { organization_id: ORG, conversation_id: "conv-1", direction: "inbound", body: "oi", media_derived_text: null, created_at: "2026-12-20T10:00:00.000Z", metadata: {} },
          { organization_id: ORG, conversation_id: "conv-1", direction: "outbound", body: "Olá!", media_derived_text: null, created_at: "2026-12-20T10:00:01.000Z", metadata: marcada ? MARCA : {} },
          { organization_id: ORG, conversation_id: "conv-1", direction: "inbound", body: "quero o plano Pro", media_derived_text: null, created_at: "2026-12-20T10:00:30.000Z", metadata: {} },
          { organization_id: ORG, conversation_id: "conv-1", direction: "outbound", body: "Perfeito!", media_derived_text: null, created_at: "2026-12-20T10:00:40.000Z", metadata: {} },
        ],
      }),
    } as unknown as McpContext);

  it("as duas falas do cliente, com a saudação no meio, entram no turno", async () => {
    expect((await conferir(true)).mensagens).toEqual(["oi", "quero o plano Pro"]);
  });

  it("controle: uma pessoa no meio fecha o turno anterior", async () => {
    expect((await conferir(false)).mensagens).toEqual(["quero o plano Pro"]);
  });
});
