/**
 * Confirmação nas ferramentas da IA (Leva 4, migration 1049).
 *
 * O que é código real aqui: a regra de quais ferramentas podem pedir confirmação, a PONTE
 * (`pickToolsFromMcp` → `wrapMcpTool`, onde a chamada marcada vira pendente), o leitor das marcadas,
 * o gravador da pendente, o executor da aprovação e as rotas. Dublês só nas bordas: o banco
 * (Supabase), o handler da ferramenta no catálogo, a auditoria e o token efêmero.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  handler: vi.fn(async () => ({ ok: true, id: "nota-1" })),
  auditMcp: vi.fn(async () => {}),
  audit: vi.fn(async () => {}),
  role: vi.fn(),
  client: vi.fn(),
  admin: vi.fn(),
  mint: vi.fn(async () => ({ id: "tok-1", expiresAt: "x", plaintext: "p" })),
  revoke: vi.fn(async () => {}),
}));

// O handler REAL do catálogo escreveria no banco: aqui ele é a borda observada.
vi.mock("@/lib/mcp/tools", async (orig) => {
  const real = (await orig()) as Record<string, unknown> & { getToolByName: (n: string) => unknown };
  return {
    ...real,
    getToolByName: (nome: string) => {
      const def = real.getToolByName(nome) as Record<string, unknown> | undefined;
      return def ? { ...def, handler: h.handler } : undefined;
    },
  };
});
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: h.auditMcp }));
vi.mock("@/lib/audit", () => ({ audit: h.audit, isServiceRoleConfigured: () => false }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.client }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/ai/runtime/mcp_token", () => ({ mintEphemeralToken: h.mint, revokeEphemeralToken: h.revoke }));

import { PRAZO_DA_PENDENTE_MS, pendenteVencida, podePedirConfirmacao } from "@/lib/ai/confirmacao/ferramentas";
import { argumentosSemIdentificadores } from "@/lib/ai/confirmacao/argumentos-para-o-titular";
import { idsPorTipo, rotulosDaLinha } from "@/lib/ai/confirmacao/rotulos";
import { lerFerramentasComConfirmacao, registrarConfirmacaoPendente } from "@/lib/ai/confirmacao/pendentes";
import { codigoDaRecusa, executarFerramentaAprovada } from "@/lib/ai/confirmacao/executar";
import { pickToolsFromMcp, type PickToolsInput } from "@/lib/ai/runtime/tools";
import { canonicalHash } from "@/lib/agent-engine/agent/tool-breaker";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const ID = "88888888-8888-4888-8888-888888888888";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const AGENTE = "66666666-6666-4666-8666-666666666666";
const USER = "77777777-7777-4777-8777-777777777777";

/** Falso do Supabase que registra cada chamada; `responder` decide o retorno por tabela/operação. */
type Chamada = { tabela: string; op: string; valores?: unknown; filtros: Array<[string, unknown]> };
function banco(
  responder: (c: Chamada) => { data: unknown; error: { code?: string; message?: string } | null; count?: number },
) {
  const chamadas: Chamada[] = [];
  const from = (tabela: string) => {
    const c: Chamada = { tabela, op: "select", filtros: [] };
    let registrada = false;
    const registrar = () => {
      if (!registrada) {
        chamadas.push(c);
        registrada = true;
      }
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q,
      insert: (v: unknown) => ((c.op = "insert"), (c.valores = v), q),
      update: (v: unknown) => ((c.op = "update"), (c.valores = v), q),
      delete: () => ((c.op = "delete"), q),
      eq: (k: string, v: unknown) => (c.filtros.push([k, v]), q),
      neq: (k: string, v: unknown) => (c.filtros.push([`!${k}`, v]), q),
      is: (k: string, v: unknown) => (c.filtros.push([k, v]), q),
      in: (k: string, v: unknown) => (c.filtros.push([k, v]), q),
      lt: (k: string, v: unknown) => (c.filtros.push([`<${k}`, v]), q),
      gte: (k: string, v: unknown) => (c.filtros.push([`>=${k}`, v]), q),
      not: () => q,
      or: (f: string) => (c.filtros.push(["or", f]), q),
      order: () => q,
      limit: () => q,
      range: () => q,
      single: async () => (registrar(), responder(c)),
      maybeSingle: async () => (registrar(), responder(c)),
      then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => {
        registrar();
        return Promise.resolve(responder(c)).then(ok, erro);
      },
    };
    return q;
  };
  return { cliente: { from, rpc: async () => ({ data: [], error: null }) }, chamadas };
}

const nada = () => ({ data: null, error: null });

// ─── (1) quais ferramentas podem pedir confirmação ──────────────────────────
describe("podePedirConfirmacao", () => {
  it("escrita do catálogo pode; leitura, harness, administração, agenda e ferramenta nativa não", () => {
    expect(podePedirConfirmacao("crm_add_case_note")).toBe(true);
    expect(podePedirConfirmacao("crm_move_lead_stage")).toBe(true);
    expect(podePedirConfirmacao("crm_get_lead")).toBe(false); // leitura
    expect(podePedirConfirmacao("crm_send_whatsapp_message")).toBe(false); // harness
    expect(podePedirConfirmacao("crm_request_human_handoff")).toBe(false); // passagem
    expect(podePedirConfirmacao("crm_update_organization_settings")).toBe(false); // administração
    expect(podePedirConfirmacao("crm_book_appointment")).toBe(false); // agenda
    expect(podePedirConfirmacao("crm_create_message_template")).toBe(false); // apenasHumano
    expect(podePedirConfirmacao("send_message")).toBe(false); // nativa do motor
    expect(podePedirConfirmacao("mcp_erp__criar_pedido")).toBe(false); // servidor externo
  });
});

// ─── (2) a ponte: marcada não executa e grava; não marcada executa ──────────
function entrada(extra: Partial<PickToolsInput> = {}): PickToolsInput {
  return {
    supabase: banco(nada).cliente as never,
    ctx: { organizationId: ORG, role: "ai_operator", actor: { type: "ai_agent", id: AGENTE }, requestId: "r1" } as never,
    auth: { organizationId: ORG, role: "ai_operator", scopes: ["mcp:read", "mcp:write", "actor:ai_agent"] } as never,
    toolIds: ["crm_add_case_note", "crm_get_lead"],
    handoffToolEnabled: false,
    handoffSignal: { triggered: false },
    pipelineIds: [],
    ...extra,
  };
}

describe("a ponte com confirmação", () => {
  beforeEach(() => {
    h.handler.mockClear();
    h.auditMcp.mockClear();
  });

  it("ferramenta marcada NÃO executa: grava a pendente com os argumentos e devolve a resposta dela", async () => {
    const registrar = vi.fn(async () => ({ ok: true, status: "aguardando_aprovacao", confirmacao_id: ID, mensagem: "m" }));
    const tools = pickToolsFromMcp(entrada({ confirmacao: { marcadas: new Set(["crm_add_case_note"]), registrar } }));
    const args = { case_id: "11111111-1111-4111-8111-111111111111", note: "cliente pediu boleto" };
    const r = await tools.crm_add_case_note!.execute!(args, { toolCallId: "t", messages: [], context: {} });
    expect(h.handler).not.toHaveBeenCalled();
    expect(registrar).toHaveBeenCalledWith("crm_add_case_note", args);
    expect(r).toMatchObject({ status: "aguardando_aprovacao", confirmacao_id: ID });
  });

  it("ferramenta não marcada executa como antes", async () => {
    const registrar = vi.fn();
    const tools = pickToolsFromMcp(entrada({ confirmacao: { marcadas: new Set(["crm_move_lead_stage"]), registrar } }));
    await tools.crm_add_case_note!.execute!(
      { case_id: "11111111-1111-4111-8111-111111111111", note: "x" },
      { toolCallId: "t", messages: [], context: {} },
    );
    expect(h.handler).toHaveBeenCalledTimes(1);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("leitura nunca vira pendente, mesmo se o nome estiver no conjunto", async () => {
    const registrar = vi.fn();
    const tools = pickToolsFromMcp(entrada({ confirmacao: { marcadas: new Set(["crm_get_lead"]), registrar } }));
    await tools.crm_get_lead!.execute!({ lead_id: "11111111-1111-4111-8111-111111111111" }, { toolCallId: "t", messages: [], context: {} });
    expect(registrar).not.toHaveBeenCalled();
    expect(h.handler).toHaveBeenCalledTimes(1);
  });

  it("APROVAÇÃO: argumentos finais diferentes dos aprovados NÃO executam (argumentos_mudaram); iguais executam", async () => {
    const args = { case_id: "11111111-1111-4111-8111-111111111111", note: "x" };
    const outra = pickToolsFromMcp(entrada({ aprovacaoDeConfirmacao: { argsHash: canonicalHash({ ...args, note: "y" }) } }));
    const r = await outra.crm_add_case_note!.execute!(args, { toolCallId: "t", messages: [], context: {} });
    expect(r).toMatchObject({ permitido: false, motivo: "argumentos_mudaram" });
    expect(h.handler).not.toHaveBeenCalled();
    expect(codigoDaRecusa(r)).toBe("argumentos_mudaram");

    const mesma = pickToolsFromMcp(entrada({ aprovacaoDeConfirmacao: { argsHash: canonicalHash(args) } }));
    await mesma.crm_add_case_note!.execute!(args, { toolCallId: "t", messages: [], context: {} });
    expect(h.handler).toHaveBeenCalledTimes(1);
  });

  it("sem o campo (prévia, aprovação, clone sem a 1049) tudo executa", async () => {
    const tools = pickToolsFromMcp(entrada());
    await tools.crm_add_case_note!.execute!(
      { case_id: "11111111-1111-4111-8111-111111111111", note: "x" },
      { toolCallId: "t", messages: [], context: {} },
    );
    expect(h.handler).toHaveBeenCalledTimes(1);
  });
});

// ─── (3) leitor das marcadas e gravador da pendente ─────────────────────────
describe("lerFerramentasComConfirmacao", () => {
  it("tabela ausente (42P01 ou PGRST205) = nenhuma marcada; o atendimento segue", async () => {
    for (const code of ["42P01", "PGRST205"]) {
      const { cliente } = banco(() => ({ data: null, error: { code, message: "x" } }));
      expect(await lerFerramentasComConfirmacao(cliente as never, ORG)).toEqual(new Set());
    }
  });

  it("outro erro sobe (nunca executa sem a confirmação pedida)", async () => {
    const { cliente } = banco(() => ({ data: null, error: { code: "57014", message: "timeout" } }));
    await expect(lerFerramentasComConfirmacao(cliente as never, ORG)).rejects.toThrow();
  });

  it("filtra pela organização e descarta nome que não pode pedir confirmação", async () => {
    const { cliente, chamadas } = banco(() => ({
      data: [{ tool_name: "crm_add_case_note" }, { tool_name: "crm_get_lead" }, { tool_name: "send_message" }],
      error: null,
    }));
    expect(await lerFerramentasComConfirmacao(cliente as never, ORG)).toEqual(new Set(["crm_add_case_note"]));
    expect(chamadas[0]?.filtros).toContainEqual(["organization_id", ORG]);
  });
});

describe("registrarConfirmacaoPendente", () => {
  const ctx = { organizationId: ORG, contactId: CONTATO, conversationId: null, agentId: AGENTE, apiTokenId: "tok", requestId: "r" };
  beforeEach(() => h.audit.mockClear());

  it("grava org, ferramenta, argumentos, hash canônico e contato; audita sem os argumentos; resposta sem ok:false", async () => {
    const { cliente, chamadas } = banco(() => ({ data: { id: ID }, error: null }));
    const args = { b: 2, a: "texto sobre a pessoa" };
    const r = await registrarConfirmacaoPendente(cliente as never, ctx, "crm_add_case_note", args);
    expect(r).toMatchObject({ ok: true, status: "aguardando_aprovacao", confirmacao_id: ID });
    expect(chamadas.find((c) => c.op === "insert")).toMatchObject({
      tabela: "ai_tool_confirmations",
      op: "insert",
      valores: {
        organization_id: ORG,
        tool_name: "crm_add_case_note",
        args,
        args_hash: canonicalHash({ a: "texto sobre a pessoa", b: 2 }),
        contact_id: CONTATO,
        proposed_by_agent_id: AGENTE,
      },
    });
    const meta = (h.audit.mock.calls[0] as unknown as [{ metadata: unknown; action: string }])[0];
    expect(meta.action).toBe("ai_tool_confirmation.created");
    expect(JSON.stringify(meta.metadata)).not.toContain("texto sobre a pessoa");
  });

  it("antes de gravar, as vencidas (7 dias) deste contato e desta ferramenta viram failed `vencida`", async () => {
    const { cliente, chamadas } = banco(() => ({ data: { id: ID }, error: null }));
    const antes = Date.now();
    await registrarConfirmacaoPendente(cliente as never, ctx, "crm_add_case_note", {});
    const vencer = chamadas[0]!;
    expect(vencer).toMatchObject({ tabela: "ai_tool_confirmations", op: "update", valores: { status: "failed", resultado_codigo: "vencida" } });
    expect(vencer.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["tool_name", "crm_add_case_note"],
        ["status", "pending"],
        ["or", `contact_id.eq.${CONTATO}`],
      ]),
    );
    const limite = Date.parse(String(vencer.filtros.find(([k]) => k === "<proposed_at")?.[1]));
    expect(Math.abs(antes - PRAZO_DA_PENDENTE_MS - limite)).toBeLessThan(5_000);
  });

  it("no teto (5 pendentes do contato + ferramenta) não grava e avisa o modelo, sem ok:false", async () => {
    const { cliente, chamadas } = banco((c) =>
      c.op === "select" ? { data: null, error: null, count: 5 } : { data: { id: ID }, error: null },
    );
    const r = await registrarConfirmacaoPendente(cliente as never, ctx, "crm_add_case_note", {});
    expect(r).toMatchObject({ ok: true, status: "pedidos_aguardando" });
    expect(chamadas.some((c) => c.op === "insert")).toBe(false);
    expect(h.audit).not.toHaveBeenCalled();
    // abaixo do teto grava
    const abaixo = banco((c) => (c.op === "select" ? { data: null, error: null, count: 4 } : { data: { id: ID }, error: null }));
    expect(await registrarConfirmacaoPendente(abaixo.cliente as never, ctx, "crm_add_case_note", {})).toMatchObject({
      status: "aguardando_aprovacao",
    });
  });

  it("a mesma chamada já pendente (23505) devolve a que existe, sem duplicar nem auditar", async () => {
    const { cliente } = banco((c) =>
      c.op === "insert" ? { data: null, error: { code: "23505" } } : { data: { id: "existente" }, error: null },
    );
    const r = await registrarConfirmacaoPendente(cliente as never, ctx, "crm_add_case_note", {});
    expect(r).toMatchObject({ ok: true, confirmacao_id: "existente" });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("falha ao gravar devolve erro ao modelo (a ferramenta NÃO roda) sem ok:false", async () => {
    const { cliente } = banco(() => ({ data: null, error: { code: "57014", message: "x" } }));
    const r = await registrarConfirmacaoPendente(cliente as never, ctx, "crm_add_case_note", {});
    expect(r).toMatchObject({ error: "confirmacao_nao_registrada" });
    expect((r as { ok?: unknown }).ok).toBeUndefined();
  });
});

// ─── (4) o executor da aprovação ────────────────────────────────────────────
function adminDoAgente(versao: Record<string, unknown> | null, agente: Record<string, unknown> | null = {}) {
  return banco((c) => {
    if (c.tabela === "ai_agents")
      return {
        data: agente === null ? null : { id: AGENTE, created_by: USER, published_version_id: "v1", archived_at: null, ...agente },
        error: null,
      };
    if (c.tabela === "ai_agent_versions") return { data: versao, error: null };
    return nada();
  });
}
const versaoPublicada = {
  status: "published",
  tool_ids: ["crm_add_case_note"],
  operator_tool_ids: [],
  pipeline_ids: ["p1"],
  proposal_ai_draft_enabled: false,
  created_by: USER,
};
const confirmacao = {
  id: ID,
  organization_id: ORG,
  tool_name: "crm_add_case_note",
  args: { case_id: "c1", note: "n" },
  args_hash: "c".repeat(64),
  contact_id: CONTATO,
  proposed_by_agent_id: AGENTE,
};

describe("executarFerramentaAprovada", () => {
  const deps = () => {
    const execute = vi.fn(async () => ({ ok: true }));
    return {
      execute,
      d: {
        montar: vi.fn(() => ({ crm_add_case_note: { execute } }) as never),
        mint: h.mint,
        revogar: h.revoke,
        modulos: vi.fn(async () => []),
        capacidades: vi.fn(async () => []),
      },
    };
  };
  beforeEach(() => {
    h.mint.mockClear();
    h.revoke.mockClear();
  });

  it("roda pela ponte com os argumentos gravados, o contato do turno e SEM confirmação; revoga o token", async () => {
    const { cliente, chamadas } = adminDoAgente(versaoPublicada);
    const { d, execute } = deps();
    expect(await executarFerramentaAprovada(cliente as never, confirmacao, d as never)).toEqual({ ok: true });
    const montagem = (d.montar.mock.calls as unknown as Array<[PickToolsInput]>)[0]![0];
    expect(montagem.toolIds).toEqual(["crm_add_case_note"]);
    expect(montagem.contatoDoTurno).toBe(CONTATO);
    expect(montagem.pipelineIds).toEqual(["p1"]);
    expect(montagem.confirmacao).toBeUndefined();
    // A ponte confere que os argumentos finais são os aprovados.
    expect(montagem.aprovacaoDeConfirmacao).toEqual({ argsHash: "c".repeat(64) });
    expect(montagem.ctx.organizationId).toBe(ORG);
    expect(execute).toHaveBeenCalledWith(confirmacao.args, expect.anything());
    expect(h.revoke).toHaveBeenCalledWith("tok-1", ORG);
    for (const c of chamadas) expect(c.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("ferramenta que saiu do agente publicado não roda", async () => {
    const { cliente } = adminDoAgente({ ...versaoPublicada, tool_ids: ["crm_move_lead_stage"] });
    const { d, execute } = deps();
    expect(await executarFerramentaAprovada(cliente as never, confirmacao, d as never)).toEqual({
      ok: false,
      codigo: "ferramenta_fora_do_agente",
    });
    expect(execute).not.toHaveBeenCalled();
    expect(h.mint).not.toHaveBeenCalled();
  });

  it("agente arquivado ou sem versão publicada não roda", async () => {
    for (const [versao, agente] of [
      [versaoPublicada, { archived_at: "2026-11-01" }],
      [versaoPublicada, null],
      [{ ...versaoPublicada, status: "superseded" }, {}],
    ] as const) {
      const { cliente } = adminDoAgente(versao, agente);
      const { d } = deps();
      expect(await executarFerramentaAprovada(cliente as never, confirmacao, d as never)).toEqual({
        ok: false,
        codigo: "agente_sem_versao_publicada",
      });
    }
  });

  it("recusa da ponte vira código e o token é revogado mesmo assim", async () => {
    const { cliente } = adminDoAgente(versaoPublicada);
    const { d, execute } = deps();
    execute.mockResolvedValueOnce({ permitido: false, motivo: "fora_do_funil" } as never);
    expect(await executarFerramentaAprovada(cliente as never, confirmacao, d as never)).toEqual({
      ok: false,
      codigo: "recusada:fora_do_funil",
    });
    expect(h.revoke).toHaveBeenCalledTimes(1);
  });

  it("codigoDaRecusa reconhece as convenções da ponte", () => {
    expect(codigoDaRecusa({ ok: true })).toBeNull();
    expect(codigoDaRecusa({ id: "x" })).toBeNull();
    expect(codigoDaRecusa({ ok: false, error: { code: "invalid" } })).toBe("falhou:invalid");
    expect(codigoDaRecusa({ error: "boom" })).toBe("erro_da_ferramenta");
    expect(codigoDaRecusa({ resultado_incerto: true, error: "x" })).toBe("resultado_incerto");
  });
});

// ─── (5) a rota de decisão ──────────────────────────────────────────────────
const linhaPendente = {
  id: ID,
  organization_id: ORG,
  tool_name: "crm_add_case_note",
  args: { case_id: "c1", note: "n" },
  args_hash: "a".repeat(64),
  contact_id: CONTATO,
  conversation_id: null,
  status: "pending",
  proposed_by_agent_id: AGENTE,
  proposed_at: new Date().toISOString(),
};
const pedido = (body: unknown) =>
  new NextRequest(`http://localhost/api/v1/ai/tool-confirmations/${ID}`, { method: "POST", body: JSON.stringify(body) });
const ctxRota = { params: Promise.resolve({ id: ID }) };
function autorizar() {
  h.role.mockResolvedValue({ ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: ORG, role: "manager" } });
}
function sessao(linha: Record<string, unknown> | null, contatoVisivel = true) {
  return banco((c) => {
    const org = c.filtros.find(([k]) => k === "organization_id")?.[1];
    if (org !== ORG) return nada();
    if (c.tabela === "ai_tool_confirmations") return { data: linha, error: null };
    if (c.tabela === "contacts") return { data: contatoVisivel ? { id: CONTATO } : null, error: null };
    return nada();
  });
}
/** Admin da rota: a trava devolve `travou`; o agente lido pelo executor não existe (desfecho falho real). */
function adminDaRota(travou: boolean) {
  return banco((c) => {
    if (c.tabela === "ai_tool_confirmations" && c.op === "update" && c.filtros.some(([k, v]) => k === "status" && v === "pending"))
      return { data: travou ? [{ id: ID }] : [], error: null };
    if (c.tabela === "ai_agents") return { data: null, error: null };
    return nada();
  });
}

describe("POST /api/v1/ai/tool-confirmations/[id]", () => {
  beforeEach(() => {
    h.audit.mockClear();
    h.role.mockReset();
  });
  const rota = async () => (await import("@/app/api/v1/ai/tool-confirmations/[id]/route")).POST;

  it("exige papel manager", async () => {
    h.role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    const res = await (await rota())(pedido({ decision: "dismiss", revisao: "a".repeat(64) }), ctxRota);
    expect(res.status).toBe(403);
    expect(h.role.mock.calls[0]?.[0]).toBe("manager");
  });

  it("chamada de outra organização → 404 (a leitura filtra pela organização da SESSÃO)", async () => {
    h.role.mockResolvedValue({ ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: OUTRA_ORG, role: "manager" } });
    h.client.mockResolvedValue(sessao(linhaPendente).cliente);
    const res = await (await rota())(pedido({ decision: "approve", revisao: "a".repeat(64) }), ctxRota);
    expect(res.status).toBe(404);
  });

  it("revisão diferente da que a tela viu → 409, sem travar nem executar", async () => {
    autorizar();
    h.client.mockResolvedValue(sessao(linhaPendente).cliente);
    const admin = adminDaRota(true);
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(pedido({ decision: "approve", revisao: "b".repeat(64) }), ctxRota);
    expect(res.status).toBe(409);
    expect(admin.chamadas).toHaveLength(0);
  });

  it("já decidida → 409", async () => {
    autorizar();
    h.client.mockResolvedValue(sessao({ ...linhaPendente, status: "approved" }).cliente);
    const res = await (await rota())(pedido({ decision: "approve", revisao: "a".repeat(64) }), ctxRota);
    expect(res.status).toBe(409);
  });

  it("contato que a sessão não enxerga → 404", async () => {
    autorizar();
    h.client.mockResolvedValue(sessao(linhaPendente, false).cliente);
    const res = await (await rota())(pedido({ decision: "dismiss", revisao: "a".repeat(64) }), ctxRota);
    expect(res.status).toBe(404);
  });

  it("perdeu a corrida (trava devolve zero linhas) → 409 e a ferramenta não roda", async () => {
    autorizar();
    h.client.mockResolvedValue(sessao(linhaPendente).cliente);
    const admin = adminDaRota(false);
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(pedido({ decision: "approve", revisao: "a".repeat(64) }), ctxRota);
    expect(res.status).toBe(409);
    const trava = admin.chamadas[0]!;
    expect(trava.filtros).toEqual([
      ["id", ID],
      ["organization_id", ORG],
      ["status", "pending"],
      ["args_hash", "a".repeat(64)],
    ]);
    expect(admin.chamadas.some((c) => c.tabela === "ai_agents")).toBe(false);
  });

  it("recusar grava o motivo na tabela e audita sem ele", async () => {
    autorizar();
    h.client.mockResolvedValue(sessao(linhaPendente).cliente);
    const admin = adminDaRota(true);
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(
      pedido({ decision: "dismiss", revisao: "a".repeat(64), motivo: "cliente desistiu" }),
      ctxRota,
    );
    expect(res.status).toBe(200);
    expect(admin.chamadas[0]?.valores).toMatchObject({ status: "dismissed", decided_by_user_id: USER, motivo_recusa: "cliente desistiu" });
    const entrada = (h.audit.mock.calls[0] as unknown as [{ action: string; metadata: unknown }])[0];
    expect(entrada.action).toBe("ai_tool_confirmation.dismissed");
    expect(JSON.stringify(entrada.metadata)).not.toContain("cliente desistiu");
  });

  it("aprovar e a ferramenta não rodar vira failed (terminal) com o código, e audita failed", async () => {
    autorizar();
    h.client.mockResolvedValue(sessao(linhaPendente).cliente);
    const admin = adminDaRota(true);
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(pedido({ decision: "approve", revisao: "a".repeat(64) }), ctxRota);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { status: "failed", resultado_codigo: "agente_sem_versao_publicada" } });
    const desfecho = admin.chamadas.find(
      (c) => c.op === "update" && c.filtros.some(([k, v]) => k === "status" && v === "approved"),
    );
    expect(desfecho?.valores).toEqual({ status: "failed", resultado_codigo: "agente_sem_versao_publicada" });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "ai_tool_confirmation.failed" }));
  });
});

describe("POST: pendente vencida", () => {
  beforeEach(() => {
    h.audit.mockClear();
    h.role.mockReset();
  });
  it("aprovar a pendente de mais de 7 dias grava failed `vencida` na própria trava e NÃO executa", async () => {
    autorizar();
    const velha = new Date(Date.now() - PRAZO_DA_PENDENTE_MS - 60_000).toISOString();
    h.client.mockResolvedValue(sessao({ ...linhaPendente, proposed_at: velha }).cliente);
    const admin = adminDaRota(true);
    h.admin.mockReturnValue(admin.cliente);
    const { POST } = await import("@/app/api/v1/ai/tool-confirmations/[id]/route");
    const res = await POST(pedido({ decision: "approve", revisao: "a".repeat(64) }), ctxRota);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { status: "failed", resultado_codigo: "vencida" } });
    expect(admin.chamadas[0]?.valores).toMatchObject({ status: "failed", resultado_codigo: "vencida", decided_by_user_id: USER });
    expect(admin.chamadas[0]?.filtros).toContainEqual(["status", "pending"]);
    expect(admin.chamadas.some((c) => c.tabela === "ai_agents")).toBe(false);
    expect(h.mint).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "ai_tool_confirmation.failed", metadata: expect.objectContaining({ resultado: "vencida" }) }),
    );
  });
  it("pendenteVencida: 7 dias é o limite", () => {
    const agora = new Date("2026-12-10T12:00:00Z");
    expect(pendenteVencida("2026-12-03T12:00:01Z", agora)).toBe(false);
    expect(pendenteVencida("2026-12-03T11:59:59Z", agora)).toBe(true);
  });
});

// ─── (5b) a lista: ordem, visibilidade na consulta, rótulos ──────────────────
describe("GET /api/v1/ai/tool-confirmations", () => {
  beforeEach(() => h.role.mockReset());
  const LEAD = "99999999-9999-4999-8999-999999999999";
  const ETAPA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  it("mais novas primeiro, sem filtrar depois do limite, com os ids rotulados e a vencida marcada", async () => {
    h.role.mockResolvedValue({ ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: ORG, role: "manager" } });
    const velha = new Date(Date.now() - PRAZO_DA_PENDENTE_MS - 60_000).toISOString();
    const ordens: Array<[string, unknown]> = [];
    const { cliente, chamadas } = banco((c) => {
      if (c.tabela === "ai_tool_confirmations" && c.filtros.some(([k]) => k === "status"))
        return {
          data: [
            { ...linhaPendente, args: { lead_id: LEAD, to_stage_id: ETAPA, note: "n" }, contact_id: null, resultado_codigo: null, decided_at: null, decided_by_user_id: null, proposed_at: velha },
          ],
          error: null,
        };
      if (c.tabela === "crm_leads") return { data: [{ id: LEAD, title: "Maria — Proposta" }], error: null };
      if (c.tabela === "crm_stages") return { data: [{ id: ETAPA, name: "Fechamento" }], error: null };
      return { data: [], error: null };
    });
    const original = cliente.from;
    cliente.from = ((tabela: string) => {
      const q = original(tabela);
      const ord = q.order;
      q.order = (col: string, o: unknown) => (ordens.push([col, o]), ord(col, o));
      return q;
    }) as typeof cliente.from;
    h.client.mockResolvedValue(cliente);
    const { GET } = await import("@/app/api/v1/ai/tool-confirmations/route");
    const res = await GET();
    const corpo = (await res.json()) as { data: { pending: Array<Record<string, unknown>> } };
    expect(ordens).toContainEqual(["proposed_at", { ascending: false }]);
    expect(corpo.data.pending[0]).toMatchObject({
      rotulos: { lead_id: "Maria — Proposta", to_stage_id: "Fechamento" },
      vencida: true,
    });
    // Os rótulos são lidos NA organização da sessão.
    for (const c of chamadas.filter((x) => x.tabela === "crm_leads" || x.tabela === "crm_stages"))
      expect(c.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("aprovadas_no_mes: contagem exata das aprovadas da organização desde o início do mês; falha vira null", async () => {
    h.role.mockResolvedValue({ ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: ORG, role: "manager", timezone: "America/Sao_Paulo" } });
    const { GET } = await import("@/app/api/v1/ai/tool-confirmations/route");

    const ok = banco((c) =>
      c.tabela === "ai_tool_confirmations" && c.filtros.some(([k]) => k === ">=decided_at")
        ? { data: null, error: null, count: 7 }
        : { data: [], error: null },
    );
    h.client.mockResolvedValue(ok.cliente);
    const corpo = (await (await GET()).json()) as { data: { aprovadas_no_mes: number | null } };
    expect(corpo.data.aprovadas_no_mes).toBe(7);
    const contagem = ok.chamadas.find((c) => c.filtros.some(([k]) => k === ">=decided_at"))!;
    expect(contagem.filtros).toContainEqual(["organization_id", ORG]);
    expect(contagem.filtros).toContainEqual(["status", "approved"]);
    const desde = new Date(String(contagem.filtros.find(([k]) => k === ">=decided_at")![1]));
    expect(desde.getTime()).toBeLessThanOrEqual(Date.now());
    expect(Date.now() - desde.getTime()).toBeLessThan(32 * 24 * 3600 * 1000);

    const falha = banco((c) =>
      c.tabela === "ai_tool_confirmations" && c.filtros.some(([k]) => k === ">=decided_at")
        ? { data: null, error: { code: "XX000", message: "boom" } }
        : { data: [], error: null },
    );
    h.client.mockResolvedValue(falha.cliente);
    const corpo2 = (await (await GET()).json()) as { data: { aprovadas_no_mes: number | null } };
    expect(corpo2.data.aprovadas_no_mes).toBeNull();
  });

  it("idsPorTipo/rotulosDaLinha: só nomes conhecidos com forma de UUID", () => {
    const args = { lead_id: LEAD, owner_user_id: USER, note: LEAD, stage_id: "não-é-uuid" };
    const tipos = idsPorTipo([args]);
    expect([...(tipos.get("negocio") ?? [])]).toEqual([LEAD]);
    expect([...(tipos.get("pessoa") ?? [])]).toEqual([USER]);
    expect(tipos.has("etapa")).toBe(false);
    expect(rotulosDaLinha(args, new Map([[LEAD, "Negócio X"]]))).toEqual({ lead_id: "Negócio X" });
  });
});

// ─── (5c) cópia do titular sem ids internos ─────────────────────────────────
describe("argumentosSemIdentificadores (export LGPD)", () => {
  it("tira todo UUID, em qualquer profundidade, e mantém o resto", () => {
    expect(
      argumentosSemIdentificadores({
        lead_id: "99999999-9999-4999-8999-999999999999",
        title: "Ligar para a Maria",
        value_cents: 1500,
        campos: { owner_user_id: "77777777-7777-4777-8777-777777777777", cidade: "Guaxupé" },
        tags: ["vip", "88888888-8888-4888-8888-888888888888"],
      }),
    ).toEqual({ title: "Ligar para a Maria", value_cents: 1500, campos: { cidade: "Guaxupé" }, tags: ["vip"] });
    expect(argumentosSemIdentificadores(null)).toEqual({});
  });
});

// ─── (6) a chave "pede confirmação" ─────────────────────────────────────────
describe("PUT /api/v1/ai/confirmacao-de-ferramentas/[name]", () => {
  const put = (nome: string, body: unknown) =>
    new NextRequest(`http://localhost/api/v1/ai/confirmacao-de-ferramentas/${nome}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  const rota = async () => (await import("@/app/api/v1/ai/confirmacao-de-ferramentas/[name]/route")).PUT;
  beforeEach(() => {
    h.audit.mockClear();
    autorizar();
  });

  it("leitura, ferramenta nativa ou de agenda → 404, sem tocar no banco", async () => {
    for (const nome of ["crm_get_lead", "send_message", "crm_book_appointment"]) {
      const admin = banco(nada);
      h.admin.mockReturnValue(admin.cliente);
      const res = await (await rota())(put(nome, { pede_confirmacao: true }), { params: Promise.resolve({ name: nome }) });
      expect(res.status).toBe(404);
      expect(admin.chamadas).toHaveLength(0);
    }
  });

  it("marcar grava na organização da sessão e audita; marcar de novo (23505) não audita", async () => {
    const admin = banco(nada);
    h.admin.mockReturnValue(admin.cliente);
    const nome = "crm_add_case_note";
    const res = await (await rota())(put(nome, { pede_confirmacao: true }), { params: Promise.resolve({ name: nome }) });
    expect(res.status).toBe(200);
    expect(admin.chamadas[0]).toMatchObject({
      tabela: "ai_tools_confirmacao",
      op: "insert",
      valores: { organization_id: ORG, tool_name: nome, marcada_por: USER },
    });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "ai.tool_confirmation_enabled" }));

    h.audit.mockClear();
    h.admin.mockReturnValue(banco(() => ({ data: null, error: { code: "23505" } })).cliente);
    const de_novo = await (await rota())(put(nome, { pede_confirmacao: true }), { params: Promise.resolve({ name: nome }) });
    expect(de_novo.status).toBe(200);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("clone sem a 1049 → 409 com explicação, nunca 500", async () => {
    h.admin.mockReturnValue(banco(() => ({ data: null, error: { code: "PGRST205" } })).cliente);
    const nome = "crm_add_case_note";
    const res = await (await rota())(put(nome, { pede_confirmacao: true }), { params: Promise.resolve({ name: nome }) });
    expect(res.status).toBe(409);
  });
});

// ─── (7) migration × apêndice do baseline ───────────────────────────────────
describe("migration 1049 e o apêndice do baseline", () => {
  const raiz = process.cwd();
  const migration = readFileSync(
    join(raiz, "supabase/migrations/20261201123000_1049_confirmacao_nas_ferramentas.sql"),
    "utf8",
  );
  const baseline = readFileSync(join(raiz, "supabase/baseline.sql"), "utf8");
  const rotulo = "-- ---- confirmação nas ferramentas da IA (migration 1049) ----";

  it("o bloco existe uma vez, ANTES da varredura anon e do bloco final da 1008", () => {
    expect(baseline.split(rotulo).length - 1).toBe(1);
    const i = baseline.indexOf(rotulo);
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(baseline.indexOf("-- ---- VARREDURA anon:"));
    expect(i).toBeLessThan(baseline.indexOf("do $hb_1008_definer_pg_temp$"));
  });

  it("o apêndice é o corpo da migration (sem a linha de manifest)", () => {
    const corpo = migration.split("\n").slice(2).join("\n").trim();
    expect(baseline).toContain(corpo);
  });

  it("tabelas com RLS, policy de tenant e grants próprios; função revogada; sem begin/commit", () => {
    for (const t of ["ai_tools_confirmacao", "ai_tool_confirmations"]) {
      expect(migration).toContain(`alter table public.${t} enable row level security;`);
      expect(migration).toContain(`revoke all on public.${t} from public, anon, authenticated, service_role;`);
      expect(migration).toContain(`grant select on public.${t} to authenticated;`);
      expect(migration).toMatch(new RegExp(`create policy tenant_isolation_${t}_\\w+ on public\\.${t}`));
    }
    expect(migration).toContain(
      "revoke execute on function public.fn_apaga_confirmacoes_de_ferramenta_de_contato_anonimizado() from public, anon, authenticated;",
    );
    expect(migration).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(migration.split("\n")[0]).toMatch(/^-- manifest: /);
  });
});
