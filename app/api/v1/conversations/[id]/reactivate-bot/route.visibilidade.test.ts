/**
 * "Devolver ao automático" em empresa "SÓ OS MEUS" (`visibility_mode = 'own'`).
 *
 * O defeito: `devolverAtendimentoAoAgente` fazia TUDO pela sessão. O release
 * (`fn_conversation_assign`, security definer) soltava o dono e voltava com
 * recibo — e, no mesmo instante, a conversa sem dono saía da visão do atendente
 * (`conversations_select` e a policy restritiva de UPDATE só deixam o `agent`
 * ver conversa SEM dono em `own_and_unassigned`/`all`). O UPDATE que devolve à
 * IA voltava 0 linhas e a rota respondia 409 antes de `fn_passagem_devolvida` e
 * `emit_event ai.handoff_resolved` — que, pelas 1076/1078, também recusariam
 * (42501). Sobrava a conversa sem dono e invisível a quem clicou.
 *
 * O conserto: a autorização segue pela sessão (leitura + release com recibo);
 * os passos depois do release vão pelo client de serviço, com `organization_id`
 * explícito. Banco no lugar: o defeito no SQL de verdade está em
 * `tests/invariants/eventos-restantes-e-passagem-exigem-visibilidade.test.ts`
 * ("na ordem real, a rota já para no passo (2)") e o caminho de serviço em
 * `tests/invariants/devolver-ao-automatico-em-own.test.ts`.
 *
 * Dois dublês sobre o MESMO estado: o da sessão aplica a régua de
 * `fn_can_view_conversation` (modo, papel, uid) nas leituras, no UPDATE e nas
 * RPCs; o de serviço não tem régua (como o service role), só os filtros que a
 * função manda. Cada chamada registra QUEM a fez.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * - Tirar `servico: createAdminClient` da rota: o caso `own` volta a 409.
 * - Trocar `if (recibo && deps.servico)` por `if (deps.servico)` e chamar o
 *   serviço antes do release: "conversa de colega" ainda recusa (404/403 vêm
 *   antes), mas "sem release" acusa — o serviço passa a ser chamado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { createClient } from "@/lib/supabase/server";

import { POST } from "./route";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteDeServico() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = "aaaaaaaa-0000-4000-8000-0000000000a1";
const EU = "aaaaaaaa-3333-4000-8000-0000000000a1";
const COLEGA = "aaaaaaaa-3333-4000-8000-0000000000a2";
const CONV = "aaaaaaaa-1111-4000-8000-0000000000a1";
const CONTATO = "aaaaaaaa-5555-4000-8000-0000000000a1";
const SILENCIO = "2026-12-01T12:00:00.000Z";

type Modo = "own" | "own_and_unassigned" | "all";
type Linha = Record<string, unknown>;
type Quem = "sessao" | "servico";

const sess = vi.hoisted(() => ({ role: "agent", userId: "", modo: "own" as string }));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: sess.userId, idioma: "pt-BR" },
    org: { orgId: "aaaaaaaa-0000-4000-8000-0000000000a1", role: sess.role },
  })),
}));

interface Estado {
  tabelas: Record<string, Linha[]>;
  chamadas: Array<{ quem: Quem; oque: string; params?: Linha }>;
  eventos: Linha[];
}

let estado: Estado;

/** `fn_can_view_conversation` (última definição do baseline), para a sessão. */
function sessaoVe(conv: Linha): boolean {
  if (sess.role !== "agent") return true;
  if (conv.assigned_to_user_id === sess.userId) return true;
  if (sess.modo === "all") return true;
  if (sess.modo === "own_and_unassigned") return (conv.assigned_to_user_id ?? null) === null;
  return false;
}

function cliente(quem: Quem) {
  function builder(tabela: string) {
    const filtros: Array<(l: Linha) => boolean> = [];
    let patch: Linha | null = null;
    let inserida: Linha | null = null;
    const linhas = () => (estado.tabelas[tabela] ??= []);
    // RLS da sessão em `conversations`: SELECT e a policy restritiva de UPDATE
    // avaliam a linha ANTES do patch.
    if (quem === "sessao" && tabela === "conversations") filtros.push(sessaoVe);
    const aplica = () => {
      const alvos = linhas().filter((l) => filtros.every((f) => f(l)));
      if (patch) {
        estado.chamadas.push({ quem, oque: `update:${tabela}` });
        for (const l of alvos) Object.assign(l, patch);
      }
      return alvos.map((l) => ({ ...l }));
    };
    const inserir = () => {
      estado.chamadas.push({ quem, oque: `insert:${tabela}` });
      const row = { ...inserida! };
      linhas().push(row);
      return row;
    };
    const q = {
      select: () => q,
      update: (v: Linha) => {
        patch = v;
        return q;
      },
      insert: (v: Linha) => {
        inserida = v;
        return q;
      },
      eq: (c: string, v: unknown) => {
        filtros.push((l) => l[c] === v);
        return q;
      },
      is: (c: string, v: unknown) => {
        filtros.push((l) => (l[c] ?? null) === v);
        return q;
      },
      in: (c: string, vs: unknown[]) => {
        filtros.push((l) => vs.includes(l[c]));
        return q;
      },
      or: () => q,
      gte: () => q,
      gt: () => q,
      order: () => q,
      limit: () => q,
      range: () => q,
      maybeSingle: async () => ({ data: inserida ? inserir() : (aplica()[0] ?? null), error: null }),
      single: async () => ({ data: inserida ? inserir() : (aplica()[0] ?? null), error: null }),
      then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
        Promise.resolve({ data: inserida ? inserir() : aplica(), error: null }).then(ok, erro),
    };
    return q;
  }

  const conversa = (params: Linha) =>
    (estado.tabelas.conversations ?? []).find(
      (c) => c.id === params.p_conversation_id && c.organization_id === params.p_organization_id,
    );

  return {
    from: builder,
    rpc: async (nome: string, params: Linha) => {
      estado.chamadas.push({ quem, oque: `rpc:${nome}`, params });
      if (nome === "fn_conversation_assign") {
        const conv = conversa(params);
        // security definer: a sessão só alcança conversa que vê (zero linhas, sem erro).
        if (!conv || (quem === "sessao" && !sessaoVe(conv))) return { data: [], error: null };
        if (params.p_enforce_expected && conv.assigned_to_user_id !== params.p_expected_assignee) {
          return { data: [], error: null };
        }
        conv.assigned_to_user_id = (params.p_to_user_id as string | null) ?? null;
        conv.assignee_kind = params.p_to_user_id ? "user" : null;
        conv.status = "open";
        return { data: [{ ...conv }], error: null };
      }
      if (nome === "fn_conversa_marcar_retomada" || nome === "fn_conversa_gravar_chave_do_metadata") {
        // Migration 1274: a marca antes da trava, e a volta dela quando não devolveu.
        const conv = conversa(params);
        if (!conv || (quem === "sessao" && !sessaoVe(conv))) return { data: null, error: null };
        const meta = { ...((conv.metadata as Linha | undefined) ?? {}) };
        const anterior = meta.ia_retomada ?? null;
        if (nome === "fn_conversa_marcar_retomada") {
          const marca = { em: "marca", por: params.p_por };
          conv.metadata = { ...meta, ia_retomada: marca };
          return { data: { marca, anterior }, error: null };
        }
        if (JSON.stringify(anterior) !== JSON.stringify(params.p_atual ?? null)) return { data: false, error: null };
        if (params.p_valor === undefined) delete meta.ia_retomada;
        else meta.ia_retomada = params.p_valor;
        conv.metadata = meta;
        return { data: true, error: null };
      }
      if (nome === "fn_conversa_devolvida_ao_agente") {
        // Migration 1267: a escrita que devolve o comando. Com sessão, a régua de
        // visibilidade; fora dela, nenhuma linha (null) — como o UPDATE sob a RLS.
        const conv = conversa(params);
        if (!conv || (conv.assigned_to_user_id ?? null) !== null) return { data: null, error: null };
        if (quem === "sessao" && !sessaoVe(conv)) return { data: null, error: null };
        Object.assign(conv, {
          bot_silenced_until: null,
          last_handoff_at: null,
          last_handoff_reason: null,
          assignee_kind: "ai",
          status: params.p_status,
          metadata: { ...((conv.metadata as Linha | undefined) ?? {}), ia_retomada: { em: "agora", por: params.p_por } },
        });
        return { data: conv.id, error: null };
      }
      if (nome === "fn_passagem_devolvida") {
        const conv = conversa(params);
        if (quem === "sessao" && (!conv || !sessaoVe(conv))) {
          return { data: null, error: { code: "42501", message: "conversation_not_visible" } };
        }
        let fechadas = 0;
        for (const p of estado.tabelas.passagens_de_atendimento ?? []) {
          if (p.organization_id === params.p_organization_id && p.conversation_id === params.p_conversation_id
            && p.reconhecido_em === null) {
            p.reconhecido_em = "agora";
            fechadas++;
          }
        }
        return { data: fechadas, error: null };
      }
      if (nome === "emit_event") {
        const conv = (estado.tabelas.conversations ?? []).find(
          (c) => c.id === params.p_entity_id && c.organization_id === params.p_organization_id,
        );
        if (quem === "sessao" && (!conv || !sessaoVe(conv))) {
          return { data: null, error: { code: "42501", message: "conversation_event_not_visible" } };
        }
        estado.eventos.push({ ...params });
        return { data: "evento", error: null };
      }
      return { data: null, error: null };
    },
  };
}

function clienteDeServico() {
  return cliente("servico");
}

function semear(opcoes: { modo: Modo; role?: string; dono: string | null }) {
  sess.modo = opcoes.modo;
  sess.role = opcoes.role ?? "agent";
  sess.userId = EU;
  estado = {
    tabelas: {
      conversations: [
        {
          id: CONV,
          organization_id: ORG,
          contact_id: CONTATO,
          status: opcoes.dono ? "claimed" : "open",
          assigned_to_user_id: opcoes.dono,
          assignee_kind: opcoes.dono ? "user" : "ai",
          bot_silenced_until: opcoes.dono ? SILENCIO : null,
          last_handoff_at: opcoes.dono ? SILENCIO : null,
        },
      ],
      contacts: [{ id: CONTATO, organization_id: ORG, ai_opt_out: false, force_human: opcoes.dono !== null }],
      passagens_de_atendimento: [{ organization_id: ORG, conversation_id: CONV, reconhecido_em: null }],
    },
    chamadas: [],
    eventos: [],
  };
  vi.mocked(createClient).mockResolvedValue(cliente("sessao") as unknown as SupabaseClient);
}

const chamar = () =>
  POST(new NextRequest(`http://localhost/api/v1/conversations/${CONV}/reactivate-bot`, { method: "POST" }), {
    params: Promise.resolve({ id: CONV }),
  });

const conversa = () => estado.tabelas.conversations![0]!;
const doServico = () => estado.chamadas.filter((c) => c.quem === "servico");
const rpcsDe = (nome: string) => estado.chamadas.filter((c) => c.oque === `rpc:${nome}`);

/** O estado de "devolvida à IA", o mesmo em todos os modos. */
function esperarDevolvida() {
  expect(conversa()).toMatchObject({
    assigned_to_user_id: null,
    assignee_kind: "ai",
    status: "ai_handling",
    bot_silenced_until: null,
    last_handoff_at: null,
  });
  expect(estado.tabelas.contacts![0]!.force_human).toBe(false);
  expect(estado.tabelas.passagens_de_atendimento![0]!.reconhecido_em).toBe("agora");
  const resolvidos = estado.eventos.filter((e) => e.p_event_type === "ai.handoff_resolved");
  expect(resolvidos).toHaveLength(1);
  expect(resolvidos[0]!.p_organization_id).toBe(ORG);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("empresa 'só os meus' — o atendente devolve a PRÓPRIA conversa", () => {
  it("200: conversa com a IA, passagem fechada, evento uma vez — os passos depois do release pelo serviço", async () => {
    semear({ modo: "own", dono: EU });

    const res = await chamar();

    expect(res.status).toBe(200);
    esperarDevolvida();
    // A autorização foi da sessão: a leitura e o release.
    expect(rpcsDe("fn_conversation_assign").map((c) => c.quem)).toEqual(["sessao"]);
    // E o que vem depois de soltar o dono, do serviço.
    expect(rpcsDe("fn_passagem_devolvida").map((c) => c.quem)).toEqual(["servico"]);
    expect(rpcsDe("emit_event").map((c) => c.quem)).toEqual(["servico"]);
    // A escrita que devolve o comando (migration 1267), também pelo serviço.
    expect(rpcsDe("fn_conversa_devolvida_ao_agente").map((c) => c.quem)).toEqual(["servico"]);
    // Toda RPC do serviço leva a organização da SESSÃO.
    for (const c of doServico().filter((c) => c.params)) {
      expect(c.params!.p_organization_id).toBe(ORG);
    }
  });

  it("PROVA DO DEFEITO: a mesma devolução só pela sessão (sem `servico`) para em assignment_conflict", async () => {
    semear({ modo: "own", dono: EU });

    const r = await devolverAtendimentoAoAgente(
      {
        supabase: cliente("sessao") as unknown as SupabaseClient,
        organizationId: ORG,
        actor: { type: "user", id: EU, role: "agent" },
        requestId: "req",
      },
      { conversationId: CONV, expectedAssignee: EU },
    );

    expect(r).toEqual({ ok: false, erro: "assignment_conflict" });
    // O que sobrava: dono solto, conversa ainda com humano no comando e
    // invisível a quem clicou; a trava do contato é reposta; nada de passagem nem evento.
    expect(conversa()).toMatchObject({ assigned_to_user_id: null, bot_silenced_until: SILENCIO });
    expect(sessaoVe(conversa())).toBe(false);
    expect(estado.tabelas.contacts![0]!.force_human).toBe(true);
    expect(rpcsDe("fn_passagem_devolvida")).toHaveLength(0);
    expect(estado.eventos).toHaveLength(0);
  });

  it("conversa de COLEGA: 404 antes de qualquer efeito, e o serviço nunca é chamado", async () => {
    semear({ modo: "own", dono: COLEGA });
    const antes = { ...conversa() };

    const res = await chamar();

    expect(res.status).toBe(404);
    expect(conversa()).toEqual(antes);
    expect(doServico()).toHaveLength(0);
    expect(rpcsDe("fn_conversation_assign")).toHaveLength(0);
    expect(estado.tabelas.contacts![0]!.force_human).toBe(true);
  });

  it("gerente na conversa de um colega: devolve, mesmo estado final", async () => {
    semear({ modo: "own", role: "manager", dono: COLEGA });

    const res = await chamar();

    expect(res.status).toBe(200);
    esperarDevolvida();
  });
});

describe("os outros modos continuam iguais", () => {
  for (const modo of ["own_and_unassigned", "all"] as const) {
    it(`${modo}: a própria conversa volta à IA com o mesmo estado final`, async () => {
      semear({ modo, dono: EU });

      const res = await chamar();

      expect(res.status).toBe(200);
      esperarDevolvida();
    });
  }

  it("all: conversa de colega é 403 para o agent, e o serviço nunca é chamado", async () => {
    semear({ modo: "all", dono: COLEGA });
    const antes = { ...conversa() };

    const res = await chamar();

    expect(res.status).toBe(403);
    expect(conversa()).toEqual(antes);
    expect(doServico()).toHaveLength(0);
  });

  it("sem release (conversa já sem dono, own_and_unassigned): tudo pela sessão, como antes", async () => {
    semear({ modo: "own_and_unassigned", dono: null });

    const res = await chamar();

    expect(res.status).toBe(200);
    expect(doServico()).toHaveLength(0);
    expect(rpcsDe("fn_passagem_devolvida").map((c) => c.quem)).toEqual(["sessao"]);
    expect(rpcsDe("emit_event").map((c) => c.quem)).toEqual(["sessao"]);
  });
});
