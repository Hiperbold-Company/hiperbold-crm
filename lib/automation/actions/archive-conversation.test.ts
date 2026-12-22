/**
 * #5619 — arquivar a conversa de quem foi dado como perdido.
 *
 * O problema (Discussion #5587): o fluxo de silêncio marca o card como perdido,
 * mas a conversa continua aberta e enche a Fila e a aba Todas. O pedido é uma
 * AÇÃO explícita de automação ("negócio perdido → arquivar a conversa"), que
 * ande pelo MESMO caminho do botão Arquivar (`fn_service_status`) e deixe
 * rastro no `event_log`.
 *
 * Os quatro elos que quebram separados e por isso são provados separados:
 *
 *   1. a ação existe, é aceita pelo schema e está registrada no motor;
 *   2. ela arquiva a conversa do contato pelo caminho único (`fn_service_status`)
 *      e grava o rastro `conversation.archived` no `event_log`;
 *   3. depois de arquivada, a conversa sai da FILA (o comando vira `encerrada`);
 *   4. a aba TODAS continua mostrando a arquivada (o recorte do porte foi
 *      revertido); ela fica em Arquivadas, de onde o botão Reabrir a devolve ao
 *      fluxo vivo (reversível).
 *
 * ⚠️ O vermelho deste arquivo, antes da correção, é o do PRIMEIRO import: o
 * módulo `archive-conversation` não existe. É a causa que a issue descreve —
 * nem o fluxo nem as ações de automação sabem arquivar conversa.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const auditFalso = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/audit", () => ({ audit: auditFalso }));

import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/archive-conversation";
import type { ActionCtx } from "@/lib/automation/types";
import { actionSchema } from "@/lib/schemas/webhooks";
import {
  STATUS_ENCERRADOS,
  comandosDaFila,
  comandoDaConversa,
} from "@/lib/inbox/comando-da-conversa";
import { tabToFilter } from "@/components/inbox/InboxLayout";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const LEAD = "44444444-4444-4444-8444-444444444444";
const REGRA = "55555555-5555-4555-8555-555555555555";

type Linha = {
  id: string;
  organization_id: string;
  contact_id: string;
  status: string;
  last_message_at: string | null;
  assigned_to_user_id?: string | null;
  is_group?: boolean;
  group_chat_id?: string | null;
};

/**
 * Banco de mentira com a parte que importa: `conversations` e `fn_service_status`.
 *
 * `fn_service_status` é a MESMA porta que o botão Arquivar usa, e o dublê
 * repete o contrato observável: muda o status, incrementa a revisão de serviço,
 * devolve a linha; status igual é idempotente. Sem isso o teste mediria uma
 * função inventada em vez do caminho do produto.
 */
function banco(
  inicial: Linha[],
  opcoes: {
    falhaNaRpc?: boolean;
    falhaNaLeitura?: boolean;
    jobs?: Array<Record<string, unknown>>;
    falhaNaFila?: boolean;
  } = {},
) {
  const linhas = inicial.map((l) => ({ ...l }));
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const eventos: Array<Record<string, unknown>> = [];
  const revisoes = new Map<string, number>(linhas.map((l) => [l.id, 0]));
  const jobs = opcoes.jobs ?? [];

  function consulta() {
    const filtros: Array<[string, unknown]> = [];
    const api: Record<string, unknown> = {};
    const encadear = (nome: string) =>
      ((...args: unknown[]) => {
        filtros.push([nome, args]);
        return api;
      }) as never;
    for (const metodo of ["select", "eq", "order", "limit", "maybeSingle", "neq", "in"]) {
      api[metodo] = encadear(metodo);
    }
    api.then = ((ok: (v: unknown) => unknown) => {
      if (opcoes.falhaNaLeitura) {
        return ok({ data: null, error: { code: "57014", message: "query canceled" } });
      }
      const filtradas = linhas.filter((l) =>
        filtros.every(([nome, args]) => {
          const a = args as unknown[];
          if (nome === "eq") return (l as unknown as Record<string, unknown>)[String(a[0])] === a[1];
          if (nome === "neq") return (l as unknown as Record<string, unknown>)[String(a[0])] !== a[1];
          return true;
        }),
      );
      const ordenadas = [...filtradas].sort((a, b) =>
        String(b.last_message_at ?? "").localeCompare(String(a.last_message_at ?? "")),
      );
      const limite = filtros.find(([nome]) => nome === "limit");
      const n = limite ? Number((limite[1] as unknown[])[0]) : 100;
      if (filtros.some(([nome]) => nome === "maybeSingle")) {
        return ok({ data: ordenadas[0] ?? null, error: null });
      }
      return ok({ data: ordenadas.slice(0, n), error: null });
    }) as never;
    return api;
  }

  const admin = {
    from(tabela: string) {
      if (tabela === "event_log") {
        return {
          insert: async (linha: Record<string, unknown>) => {
            eventos.push(linha);
            return { data: null, error: null };
          },
        };
      }
      // A FILA DO CONTATO (#6168): a ação pergunta se há job em curso antes de
      // arquivar. Só o recorte que ela usa — `eq` e `maybeSingle`.
      if (tabela === "job_queue") {
        const filtros: Array<[string, unknown]> = [];
        const api: Record<string, unknown> = {};
        const encadear = (nome: string) =>
          ((...args: unknown[]) => {
            if (nome === "eq") filtros.push([String(args[0]), args[1]]);
            return api;
          }) as never;
        for (const metodo of ["select", "eq", "limit"]) api[metodo] = encadear(metodo);
        api.maybeSingle = async () =>
          opcoes.falhaNaFila
            ? { data: null, error: { code: "57014", message: "query canceled" } }
            : {
                data:
                  jobs.find((j) => filtros.every(([coluna, valor]) => j[coluna] === valor)) ?? null,
                error: null,
              };
        return api;
      }
      if (tabela === "conversations") return consulta();
      throw new Error(`banco de mentira: tabela inesperada ${tabela}`);
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      rpcs.push({ fn, args });
      if (fn !== "fn_service_status") {
        throw new Error(`banco de mentira: rpc inesperada ${fn}`);
      }
      if (opcoes.falhaNaRpc) return { data: null, error: { code: "XX000", message: "indisponível" } };
      const alvo = linhas.find(
        (l) => l.id === args.p_conversation && l.organization_id === args.p_org,
      );
      if (!alvo) return { data: null, error: { code: "P0002", message: "service_not_found" } };
      if (alvo.status !== args.p_status) {
        alvo.status = String(args.p_status);
        revisoes.set(alvo.id, (revisoes.get(alvo.id) ?? 0) + 1);
      }
      return { data: { ...alvo, service_revision: revisoes.get(alvo.id) ?? 0 }, error: null };
    },
  } as unknown as ActionCtx["admin"];

  return { admin, linhas, rpcs, eventos, revisoes };
}

function ctx(admin: ActionCtx["admin"], contexto: Record<string, unknown>): ActionCtx {
  return {
    admin,
    organizationId: ORG,
    ruleId: REGRA,
    ruleName: "Negócio perdido arquiva a conversa",
    event: {
      id: "66666666-6666-4666-8666-666666666666",
      organization_id: ORG,
      event_type: "lead.lost",
      entity_kind: "lead",
      entity_id: LEAD,
      payload: { lead_id: LEAD, lost_reason: "Sem resposta" },
      metadata: {},
    } as never,
    context: contexto,
    requestId: "req-5619",
  };
}

const CONVERSA_ABERTA: Linha = {
  id: CONVERSA,
  organization_id: ORG,
  contact_id: CONTATO,
  status: "open",
  last_message_at: "2026-12-01T12:00:00.000Z",
};

/** O evento `lead.lost` chega com o NEGÓCIO hidratado; o contato vem dele. */
const CONTEXTO_DO_LEAD = {
  lead: { id: LEAD, contact_id: CONTATO, status: "lost" },
};

beforeEach(() => {
  auditFalso.mockClear();
});

describe("archive_conversation — a ação existe (#5619)", () => {
  it("está registrada no motor de automação", () => {
    expect(getAction("archive_conversation"), "a ação não foi registrada em register-all.ts").toBeTruthy();
  });

  it("o schema aceita a regra explícita, sem configuração de destino", () => {
    const ok = actionSchema.safeParse({ type: "archive_conversation", config: {} });
    expect(ok.success).toBe(true);
  });
});

describe("archive_conversation — arquiva pelo caminho do botão", () => {
  it("chama fn_service_status com status archived e grava o rastro no event_log", async () => {
    const b = banco([CONVERSA_ABERTA]);
    const acao = getAction("archive_conversation")!;

    const r = await acao.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("success");
    const chamada = b.rpcs.find((x) => x.fn === "fn_service_status");
    expect(chamada?.args).toMatchObject({
      p_org: ORG,
      p_conversation: CONVERSA,
      p_status: "archived",
    });
    // O MESMO caminho do botão: o status na linha virou arquivada.
    expect(b.linhas[0]!.status).toBe("archived");

    const rastro = b.eventos.find((e) => e.event_type === "conversation.archived");
    expect(rastro, "sem evento conversation.archived a conversa sumiu sem rastro").toBeTruthy();
    expect(rastro!.entity_kind).toBe("conversation");
    expect(rastro!.entity_id).toBe(CONVERSA);
    expect(rastro!.payload).toMatchObject({
      conversation_id: CONVERSA,
      contact_id: CONTATO,
      previous_status: "open",
      status: "archived",
    });
    expect((rastro!.metadata as Record<string, unknown>).caused_by_rule).toBe(REGRA);
  });

  it("grava a mesma auditoria do botão Arquivar (conversation.archived), com a regra como origem", async () => {
    const b = banco([CONVERSA_ABERTA]);
    await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(auditFalso).toHaveBeenCalledTimes(1);
    expect((auditFalso.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toMatchObject({
      action: "conversation.archived",
      organizationId: ORG,
      resourceType: "conversation",
      resourceId: CONVERSA,
      metadata: { status: "archived", previous_status: "open", origem: "automacao", regra_id: REGRA },
    });
  });

  it("contato com DUAS conversas paradas: arquiva as duas, cada uma com rastro e auditoria", async () => {
    const OUTRA = "77777777-7777-4777-8777-777777777777";
    const b = banco([
      CONVERSA_ABERTA,
      { ...CONVERSA_ABERTA, id: OUTRA, status: "closed", last_message_at: "2026-11-01T12:00:00.000Z" },
    ]);

    const r = await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("success");
    expect(b.linhas.map((l) => l.status)).toEqual(["archived", "archived"]);
    expect(r.detail?.conversation_ids).toEqual([CONVERSA, OUTRA]);
    expect(b.eventos.map((e) => e.entity_id)).toEqual([CONVERSA, OUTRA]);
    expect(auditFalso).toHaveBeenCalledTimes(2);
  });

  it("conversa em atendimento humano (claimed) NUNCA é arquivada; a parada do mesmo contato é", async () => {
    const PARADA = "77777777-7777-4777-8777-777777777777";
    const b = banco([
      { ...CONVERSA_ABERTA, status: "claimed", assigned_to_user_id: "88888888-8888-4888-8888-888888888888" },
      { ...CONVERSA_ABERTA, id: PARADA, status: "open", last_message_at: "2026-11-01T12:00:00.000Z" },
    ]);

    const r = await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("success");
    expect(b.linhas[0]!.status).toBe("claimed");
    expect(b.linhas[1]!.status).toBe("archived");
    expect(b.rpcs.map((x) => x.args.p_conversation)).toEqual([PARADA]);
  });

  it.each([
    ["claimed", { status: "claimed" }],
    ["aberta com atendente atribuído", { status: "open", assigned_to_user_id: "88888888-8888-4888-8888-888888888888" }],
  ])("só há conversa em atendimento humano (%s): pula com em_atendimento_humano e nada muda", async (_caso, extra) => {
    const b = banco([{ ...CONVERSA_ABERTA, ...extra }]);

    const r = await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("skipped");
    expect(r.detail?.reason).toBe("em_atendimento_humano");
    expect(b.rpcs).toHaveLength(0);
    expect(b.eventos).toHaveLength(0);
    expect(auditFalso).not.toHaveBeenCalled();
  });

  it("fechada que guardou o atendente (fica com quem atendeu) NÃO é atendimento em curso: é arquivada", async () => {
    const b = banco([{ ...CONVERSA_ABERTA, status: "closed", assigned_to_user_id: "88888888-8888-4888-8888-888888888888" }]);

    const r = await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("success");
    expect(b.linhas[0]!.status).toBe("archived");
  });

  it("o mesmo guarda vale quando o evento já traz o conversation_id", async () => {
    const b = banco([{ ...CONVERSA_ABERTA, status: "claimed" }]);
    const c = ctx(b.admin, {});
    c.event = { ...c.event, payload: { conversation_id: CONVERSA } } as never;

    const r = await getAction("archive_conversation")!.execute(c, {});

    expect(r.detail?.reason).toBe("em_atendimento_humano");
    expect(b.rpcs).toHaveLength(0);
  });

  it("conversa de GRUPO do contato não é arquivada (nem pela coluna, nem pelo id @g.us)", async () => {
    const GRUPO_ID = "77777777-7777-4777-8777-777777777777";
    const b = banco([
      { ...CONVERSA_ABERTA, is_group: true },
      { ...CONVERSA_ABERTA, id: GRUPO_ID, group_chat_id: "1203630@g.us" },
    ]);

    const r = await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("skipped");
    expect(r.detail?.reason).toBe("no_conversation");
    expect(b.linhas.map((l) => l.status)).toEqual(["open", "open"]);
    expect(b.rpcs).toHaveLength(0);
  });

  it("não arquiva duas vezes: conversa já arquivada é pulada sem evento novo", async () => {
    const b = banco([{ ...CONVERSA_ABERTA, status: "archived" }]);
    const acao = getAction("archive_conversation")!;

    const r = await acao.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("skipped");
    expect(r.detail?.reason).toBe("already_archived");
    expect(b.rpcs.filter((x) => x.fn === "fn_service_status")).toHaveLength(0);
    expect(b.eventos).toHaveLength(0);
  });

  it("sem conversa do contato, é pulada com o motivo — nunca inventa conversa", async () => {
    const b = banco([]);
    const acao = getAction("archive_conversation")!;

    const r = await acao.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("skipped");
    expect(r.detail?.reason).toBe("no_conversation");
    expect(b.rpcs).toHaveLength(0);
  });

  it("falha da RPC vira failed com a mensagem legível — não sucesso mudo", async () => {
    const b = banco([CONVERSA_ABERTA], { falhaNaRpc: true });
    const acao = getAction("archive_conversation")!;

    const r = await acao.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(r.status).toBe("failed");
    expect(r.error).toContain("indisponível");
    expect(b.eventos).toHaveLength(0);
  });
});

describe("a conversa arquivada sai da Fila e continua em Todas (#5619)", () => {
  it("na Fila, arquivada é 'encerrada' e não entra no conjunto da aba", async () => {
    const b = banco([CONVERSA_ABERTA]);
    await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});
    const status = b.linhas[0]!.status;

    expect(STATUS_ENCERRADOS.has(status)).toBe(true);
    const comando = comandoDaConversa({
      status,
      assigned_to_user_id: null,
      automaticoDaOrg: true,
    });
    expect(comando.comando.quem).toBe("encerrada");
    expect(comandosDaFila()).not.toContain("encerrada");
  });

  it("a aba Todas continua mostrando as arquivadas: arquivar tira só da Fila", () => {
    // Decisão: o recorte de Todas do porte foi revertido. Todas é tudo, como antes;
    // o que some é a Fila (a arquivada vira "encerrada", caso acima).
    expect(tabToFilter("all")).toEqual({});
  });

  it("é reversível: reabrir pela mesma porta devolve a conversa ao fluxo vivo", async () => {
    const b = banco([CONVERSA_ABERTA]);
    await getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {});
    expect(b.linhas[0]!.status).toBe("archived");

    // O botão Reabrir usa a MESMA `fn_service_status`, com status open.
    const { error } = await b.admin.rpc("fn_service_status", {
      p_org: ORG,
      p_conversation: CONVERSA,
      p_status: "open",
      p_expected: null,
    });
    expect(error).toBeNull();
    expect(b.linhas[0]!.status).toBe("open");
    expect(STATUS_ENCERRADOS.has(b.linhas[0]!.status)).toBe(false);
  });
});

/**
 * #6168 — O ARQUIVAMENTO ESPERA O TURNO EM CURSO.
 *
 * Arquivar com um turno rodando é o defeito da issue: a revisão de serviço
 * sobe, o turno morre de `StaleServiceBoundaryError` no envio e o cliente fica
 * sem resposta. A pré-checagem do motor (`postponeUntil`) devolve o instante da
 * rechecagem, e a conversa continua aberta até o atendimento acabar.
 */
describe("archive_conversation — a conversa não é arquivada por baixo do turno (#6168)", () => {
  const JOB_EM_CURSO = {
    id: "job-1",
    organization_id: ORG,
    contact_id: CONTATO,
    kind: "inbound_turn",
    status: "running",
  };

  it("com job em curso do contato, adia a rechecagem em vez de arquivar", async () => {
    const b = banco([CONVERSA_ABERTA], { jobs: [JOB_EM_CURSO] });
    const acao = getAction("archive_conversation")!;

    const ate = await acao.postponeUntil!(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(ate, "arquivar com o turno em curso derruba o turno e deixa o cliente sem resposta").not.toBeNull();
    const espera = new Date(ate!).getTime() - Date.now();
    expect(espera).toBeGreaterThan(10_000);
    expect(espera).toBeLessThanOrEqual(20_000);
  });

  it("a espera DIZ o motivo dela na Atividade — não a janela de envio", () => {
    // `ActionExecutor.espera`: sem isto o motor gravaria `fora_da_janela_de_envio`
    // para uma espera que não tem nada a ver com número/janela.
    expect(getAction("archive_conversation")!.espera).toMatchObject({ reason: "turno_em_curso" });
  });

  it("sem job em curso, não adia — arquiva na hora", async () => {
    const b = banco([CONVERSA_ABERTA], {
      jobs: [{ ...JOB_EM_CURSO, status: "done" }, { ...JOB_EM_CURSO, id: "job-2", status: "failed" }],
    });

    const ate = await getAction("archive_conversation")!.postponeUntil!(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(ate).toBeNull();
  });

  it("CONTROLE: job em curso de OUTRO contato não segura o arquivamento", async () => {
    const b = banco([CONVERSA_ABERTA], {
      jobs: [{ ...JOB_EM_CURSO, contact_id: "outro-contato" }],
    });

    const ate = await getAction("archive_conversation")!.postponeUntil!(ctx(b.admin, CONTEXTO_DO_LEAD), {});

    expect(ate).toBeNull();
  });

  it("CONTROLE: sem conversa, não há espera — o pulo é dito pelo execute", async () => {
    const b = banco([], { jobs: [JOB_EM_CURSO] });

    expect(await getAction("archive_conversation")!.postponeUntil!(ctx(b.admin, CONTEXTO_DO_LEAD), {})).toBeNull();
  });

  it("falha ao ler a fila NÃO arquiva às cegas — o evento volta pela escada do dreno", async () => {
    const b = banco([CONVERSA_ABERTA], { jobs: [JOB_EM_CURSO], falhaNaFila: true });

    await expect(
      getAction("archive_conversation")!.postponeUntil!(ctx(b.admin, CONTEXTO_DO_LEAD), {}),
    ).rejects.toMatchObject({ code: "57014" });
    expect(b.linhas[0]!.status).toBe("open");
    expect(b.rpcs).toHaveLength(0);
  });

  it("contato com VÁRIAS conversas: o turno em curso segura todas, e sem turno todas vão", async () => {
    const outra: Linha = { ...CONVERSA_ABERTA, id: "33333333-3333-4333-8333-3333333333b2" };
    const comTurno = banco([CONVERSA_ABERTA, outra], { jobs: [JOB_EM_CURSO] });
    const acao = getAction("archive_conversation")!;
    expect(await acao.postponeUntil!(ctx(comTurno.admin, CONTEXTO_DO_LEAD), {})).not.toBeNull();

    const livre = banco([CONVERSA_ABERTA, outra]);
    expect(await acao.postponeUntil!(ctx(livre.admin, CONTEXTO_DO_LEAD), {})).toBeNull();
    await acao.execute(ctx(livre.admin, CONTEXTO_DO_LEAD), {});
    expect(livre.linhas.map((l) => l.status)).toEqual(["archived", "archived"]);
  });

  it("CONTROLE: conversa com atendente humano não gera espera — nada será arquivado", async () => {
    const b = banco([{ ...CONVERSA_ABERTA, status: "claimed" }], { jobs: [JOB_EM_CURSO] });
    expect(await getAction("archive_conversation")!.postponeUntil!(ctx(b.admin, CONTEXTO_DO_LEAD), {})).toBeNull();
  });

  it("falha ao ler as conversas do contato é ERRO, não 'contato sem conversa'", async () => {
    const b = banco([CONVERSA_ABERTA], { falhaNaLeitura: true });
    await expect(
      getAction("archive_conversation")!.execute(ctx(b.admin, CONTEXTO_DO_LEAD), {}),
    ).rejects.toMatchObject({ code: "57014" });
    expect(b.rpcs).toHaveLength(0);
  });

  it("falha ao ler a conversa que o EVENTO traz também é erro", async () => {
    const b = banco([CONVERSA_ABERTA], { falhaNaLeitura: true });
    await expect(
      getAction("archive_conversation")!.execute(
        ctx(b.admin, { ...CONTEXTO_DO_LEAD, conversation: { id: CONVERSA } }),
        {},
      ),
    ).rejects.toMatchObject({ code: "57014" });
  });
});
