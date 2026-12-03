/**
 * Chave Ligar/Desligar, usos no mês e últimas execuções das ferramentas da IA (Leva 4,
 * migration 1050).
 *
 * Código real aqui: a PONTE (`pickToolsFromMcp`, campo `desligadas`), o leitor das desligadas,
 * o executor da aprovação, as rotas, o montador da tela (`lerFerramentasDaTela`) e a tela.
 * Dublês só nas bordas: o banco (Supabase), o handler da ferramenta no catálogo, a auditoria, o
 * token efêmero e os hooks de rede da tela.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  handler: vi.fn(async () => ({ ok: true, id: "nota-1" })),
  audit: vi.fn(async () => {}),
  role: vi.fn(),
  admin: vi.fn(),
  suporte: vi.fn(async (): Promise<Response | null> => null),
  mint: vi.fn(async () => ({ id: "tok-1", expiresAt: "x", plaintext: "p" })),
  revoke: vi.fn(async () => {}),
  warn: vi.fn(),
  ligarFerramenta: vi.fn(),
  ligarSkill: vi.fn(),
  marcar: vi.fn(),
  execucoes: vi.fn(),
}));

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
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn(async () => {}) }));
vi.mock("@/lib/audit", () => ({ audit: h.audit, isServiceRoleConfigured: () => false }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.suporte }));
vi.mock("@/lib/ai/runtime/mcp_token", () => ({ mintEphemeralToken: h.mint, revokeEphemeralToken: h.revoke }));
vi.mock("@/lib/logger", () => ({ logger: { warn: h.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
// Tela: só os hooks de rede são dublês.
vi.mock("@/hooks/ai/useSkills", () => ({
  useSkills: (estado: unknown) => ({ data: estado }),
  useInstallSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useUninstallSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useImportSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useLigarSkill: () => ({ mutate: h.ligarSkill, isPending: false }),
}));
vi.mock("@/hooks/ai/useConfirmacoesDeFerramenta", () => ({
  useFerramentasDeConfirmacao: (inicial?: unknown) => ({ data: inicial }),
  useMarcarConfirmacao: () => ({ mutate: h.marcar, isPending: false }),
  CHAVE_FERRAMENTAS: ["ai-confirmacao-de-ferramentas"],
}));
vi.mock("@/hooks/ai/useFerramentasDaIa", () => ({
  useLigarFerramenta: () => ({ mutate: h.ligarFerramenta, isPending: false }),
  useUltimasExecucoes: (nome: string) => h.execucoes(nome),
}));
vi.mock("@/app/app/ai/skills/_components/EditorDeSkill", () => ({ EditorDeSkill: () => null }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));
vi.mock("@/lib/redesign/contexto", () => ({ useRedesign: () => true }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { pickToolsFromMcp, type PickToolsInput } from "@/lib/ai/runtime/tools";
import { lerFerramentasDesligadas, podeSerDesligada } from "@/lib/ai/ferramentas/desligadas";
import { lerUltimasExecucoes, lerUsosDeFerramentasNoMes } from "@/lib/ai/ferramentas/uso";
import { executarFerramentaAprovada } from "@/lib/ai/confirmacao/executar";
import { lerFerramentasDaTela } from "@/lib/ai/confirmacao/tela";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";
import { SkillsClient } from "@/app/app/ai/skills/_client";
import type { SkillsState } from "@/hooks/ai/useSkills";
import type { FerramentaDaTela } from "@/hooks/ai/useConfirmacoesDeFerramenta";

/** A passagem para a equipe (`lib/ai/runtime/tools.ts`, constante interna). */
const HANDOFF_TOOL_NAME = "crm_request_human_handoff";
const ORG = "22222222-2222-4222-8222-222222222222";
const AGENTE = "66666666-6666-4666-8666-666666666666";
const USER = "77777777-7777-4777-8777-777777777777";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const ID = "88888888-8888-4888-8888-888888888888";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.suporte.mockImplementation(async () => null);
});

/** Falso do Supabase que registra cada chamada; `responder` decide o retorno por tabela/operação/rpc. */
type Chamada = { tabela: string; op: string; valores?: unknown; filtros: Array<[string, unknown]> };
type Resposta = { data: unknown; error: { code?: string; message?: string } | null };
function banco(responder: (c: Chamada) => Resposta) {
  const chamadas: Chamada[] = [];
  const from = (tabela: string) => {
    const c: Chamada = { tabela, op: "select", filtros: [] };
    chamadas.push(c);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q,
      insert: (v: unknown) => ((c.op = "insert"), (c.valores = v), q),
      delete: () => ((c.op = "delete"), q),
      eq: (k: string, v: unknown) => (c.filtros.push([k, v]), q),
      is: (k: string, v: unknown) => (c.filtros.push([k, v]), q),
      in: (k: string, v: unknown) => (c.filtros.push([k, v]), q),
      not: () => q,
      order: () => q,
      maybeSingle: async () => responder(c),
      then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
        Promise.resolve(responder(c)).then(ok, erro),
    };
    return q;
  };
  const rpcs: Array<[string, unknown]> = [];
  const rpc = async (nome: string, args: unknown) => {
    rpcs.push([nome, args]);
    return responder({ tabela: `rpc:${nome}`, op: "rpc", valores: args, filtros: [] });
  };
  return { cliente: { from, rpc }, chamadas, rpcs };
}
const nada = (): Resposta => ({ data: null, error: null });

function autorizar() {
  h.role.mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG, role: "manager", timezone: "America/Sao_Paulo" },
  });
}

// ─── (1) a ponte: desligada some, ligada volta ──────────────────────────────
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

describe("a ponte com ferramentas desligadas", () => {
  it("desligada não é montada (o modelo não a vê); as outras seguem", () => {
    const tools = pickToolsFromMcp(entrada({ desligadas: new Set(["crm_add_case_note"]) }));
    expect(Object.keys(tools)).toEqual(["crm_get_lead"]);
  });

  it("ligada de novo (fora do conjunto) volta, com os mesmos tool_ids do agente", () => {
    const toolIds = ["crm_add_case_note", "crm_get_lead"];
    expect(Object.keys(pickToolsFromMcp(entrada({ toolIds, desligadas: new Set(["crm_add_case_note"]) })))).toEqual([
      "crm_get_lead",
    ]);
    expect(Object.keys(pickToolsFromMcp(entrada({ toolIds, desligadas: new Set() }))).sort()).toEqual(toolIds.sort());
    expect(Object.keys(pickToolsFromMcp(entrada({ toolIds }))).sort()).toEqual(toolIds.sort());
  });

  it("vale também para o que a ponte acrescenta sozinha depois do laço (passada final)", () => {
    // A passagem para a equipe entra sozinha com a chave da versão, mesmo fora dos tool_ids.
    const comPassagem = pickToolsFromMcp(entrada({ toolIds: [], handoffToolEnabled: true }));
    expect(Object.keys(comPassagem)).toEqual([HANDOFF_TOOL_NAME]);
    const semPassagem = pickToolsFromMcp(
      entrada({ toolIds: [], handoffToolEnabled: true, desligadas: new Set([HANDOFF_TOOL_NAME]) }),
    );
    expect(Object.keys(semPassagem)).toEqual([]);
  });

  it("a desligada não executa nem por confirmação marcada: nem é montada", () => {
    const registrar = vi.fn();
    const tools = pickToolsFromMcp(
      entrada({
        desligadas: new Set(["crm_add_case_note"]),
        confirmacao: { marcadas: new Set(["crm_add_case_note"]), registrar },
      }),
    );
    expect(tools.crm_add_case_note).toBeUndefined();
    expect(registrar).not.toHaveBeenCalled();
    expect(h.handler).not.toHaveBeenCalled();
  });
});

// ─── (2) leitor das desligadas ──────────────────────────────────────────────
describe("lerFerramentasDesligadas", () => {
  it("filtra pela organização e descarta nome que a tela não lista (linha inerte)", async () => {
    const { cliente, chamadas } = banco(() => ({
      data: [{ tool_name: "crm_add_case_note" }, { tool_name: "crm_get_lead" }, { tool_name: "ferramenta_que_saiu" }],
      error: null,
    }));
    expect(await lerFerramentasDesligadas(cliente as never, ORG)).toEqual(new Set(["crm_add_case_note"]));
    expect(chamadas[0]).toMatchObject({ tabela: "ai_tools_desligadas", filtros: [["organization_id", ORG]] });
  });

  it("tabela ausente (clone sem a 1050) = nenhuma desligada; outro erro sobe", async () => {
    for (const code of ["42P01", "PGRST205"]) {
      const { cliente } = banco(() => ({ data: null, error: { code, message: "x" } }));
      expect(await lerFerramentasDesligadas(cliente as never, ORG)).toEqual(new Set());
    }
    const { cliente } = banco(() => ({ data: null, error: { code: "57014", message: "timeout" } }));
    await expect(lerFerramentasDesligadas(cliente as never, ORG)).rejects.toThrow(/ai_tools_desligadas/);
  });

  it("pode ser desligada: a mesma lista da tela (escrita do catálogo, fora agenda, harness e leitura)", () => {
    expect(podeSerDesligada("crm_move_lead_stage")).toBe(true);
    expect(podeSerDesligada("crm_get_lead")).toBe(false);
    expect(podeSerDesligada("crm_book_appointment")).toBe(false);
    expect(podeSerDesligada("crm_send_whatsapp_message")).toBe(false);
    expect(podeSerDesligada("send_message")).toBe(false);
  });
});

// ─── (3) confirmação antiga de ferramenta desligada ─────────────────────────
describe("executarFerramentaAprovada com a ferramenta desligada", () => {
  const confirmacao = {
    id: ID,
    organization_id: ORG,
    tool_name: "crm_add_case_note",
    args: { case_id: "c1", note: "n" },
    args_hash: "c".repeat(64),
    contact_id: CONTATO,
    proposed_by_agent_id: AGENTE,
  };
  const admin = (desligadas: string[]) =>
    banco((c) => {
      if (c.tabela === "ai_agents")
        return { data: { id: AGENTE, created_by: USER, published_version_id: "v1", archived_at: null }, error: null };
      if (c.tabela === "ai_agent_versions")
        return {
          data: {
            status: "published",
            tool_ids: ["crm_add_case_note"],
            operator_tool_ids: [],
            pipeline_ids: [],
            proposal_ai_draft_enabled: false,
            created_by: USER,
          },
          error: null,
        };
      if (c.tabela === "ai_tools_desligadas") return { data: desligadas.map((tool_name) => ({ tool_name })), error: null };
      return nada();
    });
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

  it("desligada depois do pedido: NÃO executa, código `ferramenta_desligada`, nem chega a mintar token", async () => {
    const { cliente, chamadas } = admin(["crm_add_case_note"]);
    const { d, execute } = deps();
    expect(await executarFerramentaAprovada(cliente as never, confirmacao, d as never)).toEqual({
      ok: false,
      codigo: "ferramenta_desligada",
    });
    expect(execute).not.toHaveBeenCalled();
    expect(d.montar).not.toHaveBeenCalled();
    expect(h.mint).not.toHaveBeenCalled();
    const leitura = chamadas.find((c) => c.tabela === "ai_tools_desligadas");
    expect(leitura?.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("ligada: executa como antes", async () => {
    const { cliente } = admin([]);
    const { d, execute } = deps();
    expect(await executarFerramentaAprovada(cliente as never, confirmacao, d as never)).toEqual({ ok: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("falha ao ler as desligadas: não executa (direção segura)", async () => {
    const { cliente } = admin([]);
    const { d, execute } = deps();
    const r = await executarFerramentaAprovada(cliente as never, confirmacao, {
      ...d,
      desligadas: vi.fn(async () => {
        throw new Error("timeout");
      }),
    } as never);
    expect(r).toEqual({ ok: false, codigo: "leitura_falhou" });
    expect(execute).not.toHaveBeenCalled();
  });
});

// ─── (4) PUT /api/v1/ai/ferramentas/[name]/ligada ───────────────────────────
describe("PUT /api/v1/ai/ferramentas/[name]/ligada", () => {
  const put = (nome: string, body: unknown) =>
    new NextRequest(`http://localhost/api/v1/ai/ferramentas/${nome}/ligada`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  const rota = async () => (await import("@/app/api/v1/ai/ferramentas/[name]/ligada/route")).PUT;
  const params = (name: string) => ({ params: Promise.resolve({ name }) });
  beforeEach(() => autorizar());

  it("exige papel manager", async () => {
    h.admin.mockReturnValue(banco(nada).cliente);
    await (await rota())(put("crm_add_case_note", { ligada: false }), params("crm_add_case_note"));
    expect(h.role.mock.calls[0]?.[0]).toBe("manager");
  });

  it("sem o papel: devolve a recusa do requireRole e não toca no banco", async () => {
    h.role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    const admin = banco(nada);
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(put("crm_add_case_note", { ligada: false }), params("crm_add_case_note"));
    expect(res.status).toBe(403);
    expect(admin.chamadas).toHaveLength(0);
  });

  it("suporte só-leitura: recusa antes do efeito, sem banco nem auditoria", async () => {
    h.suporte.mockResolvedValue(new Response(null, { status: 403 }));
    const admin = banco(nada);
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(put("crm_add_case_note", { ligada: false }), params("crm_add_case_note"));
    expect(res.status).toBe(403);
    expect(admin.chamadas).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.role).not.toHaveBeenCalled();
  });

  it("ferramenta inexistente, de leitura ou de agenda → 404 ao desligar, sem tocar no banco", async () => {
    for (const nome of ["crm_que_nao_existe", "crm_get_lead", "crm_book_appointment", "send_message"]) {
      const admin = banco(nada);
      h.admin.mockReturnValue(admin.cliente);
      const res = await (await rota())(put(nome, { ligada: false }), params(nome));
      expect(res.status).toBe(404);
      expect(admin.chamadas).toHaveLength(0);
    }
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("body inválido → 422 (Zod estrito: nada de organization_id no corpo)", async () => {
    const admin = banco(nada);
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(
      put("crm_add_case_note", { ligada: false, organization_id: "outra" }),
      params("crm_add_case_note"),
    );
    expect(res.status).toBe(422);
    expect(admin.chamadas).toHaveLength(0);
  });

  it("desligar grava na organização da SESSÃO e audita ai.tool_disabled; repetir (23505) não audita", async () => {
    const admin = banco(nada);
    h.admin.mockReturnValue(admin.cliente);
    const nome = "crm_add_case_note";
    const res = await (await rota())(put(nome, { ligada: false }), params(nome));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { name: nome, ligada: false } });
    expect(admin.chamadas[0]).toMatchObject({
      tabela: "ai_tools_desligadas",
      op: "insert",
      valores: { organization_id: ORG, tool_name: nome, desligada_por: USER },
    });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai.tool_disabled",
        organizationId: ORG,
        actorUserId: USER,
        resourceType: "ai_tools_desligadas",
        metadata: { tool_name: nome, ligada: false },
      }),
    );

    h.audit.mockClear();
    h.admin.mockReturnValue(banco(() => ({ data: null, error: { code: "23505" } })).cliente);
    const de_novo = await (await rota())(put(nome, { ligada: false }), params(nome));
    expect(de_novo.status).toBe(200);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("ligar apaga a linha da organização e audita ai.tool_enabled; ligar o que já está ligado não audita", async () => {
    const admin = banco(() => ({ data: [{ tool_name: "crm_add_case_note" }], error: null }));
    h.admin.mockReturnValue(admin.cliente);
    const res = await (await rota())(put("crm_add_case_note", { ligada: true }), params("crm_add_case_note"));
    expect(res.status).toBe(200);
    expect(admin.chamadas[0]).toMatchObject({
      tabela: "ai_tools_desligadas",
      op: "delete",
      filtros: [
        ["organization_id", ORG],
        ["tool_name", "crm_add_case_note"],
      ],
    });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "ai.tool_enabled" }));

    h.audit.mockClear();
    h.admin.mockReturnValue(banco(() => ({ data: [], error: null })).cliente);
    const ja = await (await rota())(put("crm_add_case_note", { ligada: true }), params("crm_add_case_note"));
    expect(ja.status).toBe(200);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("ferramenta que deixou de ser oferecida: ligar apaga a linha que existe (nunca fica presa); sem linha → 404", async () => {
    h.admin.mockReturnValue(banco(() => ({ data: [{ tool_name: "ferramenta_que_saiu" }], error: null })).cliente);
    const res = await (await rota())(put("ferramenta_que_saiu", { ligada: true }), params("ferramenta_que_saiu"));
    expect(res.status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "ai.tool_enabled" }));

    h.admin.mockReturnValue(banco(() => ({ data: [], error: null })).cliente);
    const sem = await (await rota())(put("ferramenta_que_saiu", { ligada: true }), params("ferramenta_que_saiu"));
    expect(sem.status).toBe(404);
  });

  it("clone sem a 1050 → 409 com explicação, nunca 500", async () => {
    h.admin.mockReturnValue(banco(() => ({ data: null, error: { code: "PGRST205" } })).cliente);
    const res = await (await rota())(put("crm_add_case_note", { ligada: false }), params("crm_add_case_note"));
    expect(res.status).toBe(409);
  });
});

// ─── (5) usos no mês e últimas execuções ────────────────────────────────────
describe("usos e últimas execuções", () => {
  it("usos no mês: pede o início do mês no fuso da organização e só a organização da sessão", async () => {
    const agora = new Date("2026-12-01T01:30:00Z"); // ainda 30/11 em São Paulo
    const { cliente, rpcs } = banco(() => ({ data: [{ tool_name: "crm_add_case_note", usos: "12" }], error: null }));
    const usos = await lerUsosDeFerramentasNoMes(cliente as never, ORG, "America/Sao_Paulo", agora);
    expect(rpcs).toEqual([
      [
        "fn_usos_de_ferramentas_no_mes",
        { p_org: ORG, p_desde: inicioDoMesNoFuso(agora, "America/Sao_Paulo").toISOString() },
      ],
    ]);
    expect(rpcs[0]?.[1]).toMatchObject({ p_desde: "2026-11-01T03:00:00.000Z" });
    expect(usos?.get("crm_add_case_note")).toBe(12);
  });

  it("usos: falha vira null + aviso (a tela mostra '—')", async () => {
    const { cliente } = banco(() => ({ data: null, error: { message: "fn ausente" } }));
    expect(await lerUsosDeFerramentasNoMes(cliente as never, ORG, null)).toBeNull();
    expect(h.warn).toHaveBeenCalled();
  });

  it("últimas execuções: organização e ferramenta pedidas, no máximo 5, estado desconhecido vira null", async () => {
    const linhas = Array.from({ length: 7 }, (_, i) => ({
      executada_em: `2026-11-2${i}T10:00:00Z`,
      agent_id: i === 0 ? null : AGENTE,
      agent_name: i === 0 ? null : "Sofia",
      estado: i === 1 ? "estranho" : "ok",
    }));
    const { cliente, rpcs } = banco(() => ({ data: linhas, error: null }));
    const r = await lerUltimasExecucoes(cliente as never, ORG, "crm_add_case_note", new Date("2026-12-01T00:00:00Z"));
    expect(rpcs[0]?.[0]).toBe("fn_execucoes_recentes_de_ferramenta");
    expect(rpcs[0]?.[1]).toMatchObject({ p_org: ORG, p_tool: "crm_add_case_note", p_limite: 5 });
    expect(r).toHaveLength(5);
    expect(r[0]).toEqual({ executada_em: linhas[0]!.executada_em, agente: null, estado: "ok", conversa: null });
    expect(r[1]).toMatchObject({ agente: { id: AGENTE, name: "Sofia" }, estado: null });
  });

  it("últimas execuções (1073): a conversa e o nome de exibição do contato; sem conversa, sem link", async () => {
    const { cliente } = banco(() => ({
      data: [
        { executada_em: "2026-11-30T10:00:00Z", agent_id: AGENTE, agent_name: "Sofia", estado: "ok", conversation_id: ID, contact_name: "Maria" },
        { executada_em: "2026-11-29T10:00:00Z", agent_id: AGENTE, agent_name: "Sofia", estado: "ok", conversation_id: ID, contact_name: null },
        { executada_em: "2026-11-28T10:00:00Z", agent_id: AGENTE, agent_name: "Sofia", estado: "falhou", conversation_id: null, contact_name: null },
      ],
      error: null,
    }));
    const r = await lerUltimasExecucoes(cliente as never, ORG, "crm_add_case_note");
    expect(r.map((e) => e.conversa)).toEqual([{ id: ID, contato: "Maria" }, { id: ID, contato: null }, null]);
  });

  it("últimas execuções: banco sem a 1073 cai na função da 1050 (conversa nula); outro erro sobe", async () => {
    const ausente = banco(({ tabela }) =>
      tabela === "rpc:fn_execucoes_recentes_de_ferramenta"
        ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } }
        : { data: [{ executada_em: "2026-11-30T10:00:00Z", agent_id: null, agent_name: null, estado: "ok" }], error: null },
    );
    const r = await lerUltimasExecucoes(ausente.cliente as never, ORG, "crm_add_case_note");
    expect(ausente.rpcs.map(([nome]) => nome)).toEqual([
      "fn_execucoes_recentes_de_ferramenta",
      "fn_ultimas_execucoes_de_ferramenta",
    ]);
    expect(ausente.rpcs[1]?.[1]).toMatchObject({ p_org: ORG, p_tool: "crm_add_case_note" });
    expect(r).toEqual([{ executada_em: "2026-11-30T10:00:00Z", agente: null, estado: "ok", conversa: null }]);

    const quebrado = banco(() => ({ data: null, error: { code: "57014", message: "statement timeout" } }));
    await expect(lerUltimasExecucoes(quebrado.cliente as never, ORG, "crm_add_case_note")).rejects.toThrow(/statement timeout/);
    expect(quebrado.rpcs).toHaveLength(1);
  });

  it("GET /execucoes: manager, 404 para ferramenta que a tela não lista, organização da sessão", async () => {
    autorizar();
    const { GET } = await import("@/app/api/v1/ai/ferramentas/[name]/execucoes/route");
    const admin = banco(() => ({ data: [], error: null }));
    h.admin.mockReturnValue(admin.cliente);
    const req = new NextRequest("http://localhost/api/v1/ai/ferramentas/x/execucoes");
    const nao = await GET(req, { params: Promise.resolve({ name: "crm_get_lead" }) });
    expect(nao.status).toBe(404);
    expect(admin.rpcs).toHaveLength(0);

    const sim = await GET(req, { params: Promise.resolve({ name: "crm_add_case_note" }) });
    expect(sim.status).toBe(200);
    expect(await sim.json()).toMatchObject({ data: { name: "crm_add_case_note", execucoes: [], janela_dias: 90 } });
    expect(admin.rpcs[0]?.[1]).toMatchObject({ p_org: ORG });
    expect(h.role.mock.calls[0]?.[0]).toBe("manager");
  });

  it("GET /execucoes: devolve a conversa de cada execução; sem o papel, nem lê o banco; erro de leitura é 500", async () => {
    const { GET } = await import("@/app/api/v1/ai/ferramentas/[name]/execucoes/route");
    const req = new NextRequest("http://localhost/api/v1/ai/ferramentas/x/execucoes");
    const params = { params: Promise.resolve({ name: "crm_add_case_note" }) };

    h.role.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
    const semPapel = banco(() => ({ data: [], error: null }));
    h.admin.mockReturnValue(semPapel.cliente);
    expect((await GET(req, params)).status).toBe(403);
    expect(semPapel.rpcs).toHaveLength(0);

    autorizar();
    const admin = banco(() => ({
      data: [{ executada_em: "2026-11-30T10:00:00Z", agent_id: AGENTE, agent_name: "Sofia", estado: "ok", conversation_id: ID, contact_name: "Maria" }],
      error: null,
    }));
    h.admin.mockReturnValue(admin.cliente);
    const res = await GET(req, params);
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { execucoes: Array<Record<string, unknown>> } };
    expect(corpo.data.execucoes[0]).toEqual({
      executada_em: "2026-11-30T10:00:00Z",
      agente: { id: AGENTE, name: "Sofia" },
      estado: "ok",
      conversa: { id: ID, contato: "Maria" },
    });
    expect(admin.rpcs[0]).toEqual([
      "fn_execucoes_recentes_de_ferramenta",
      expect.objectContaining({ p_org: ORG, p_tool: "crm_add_case_note" }),
    ]);

    autorizar();
    h.admin.mockReturnValue(banco(() => ({ data: null, error: { message: "boom" } })).cliente);
    expect((await GET(req, params)).status).toBe(500);
  });
});

// ─── (6) montador da tela ───────────────────────────────────────────────────
describe("lerFerramentasDaTela com a chave e os usos", () => {
  it("desligada aparece mesmo sem agente que a use, com ligada=false e agentes vazio; usos por ferramenta", async () => {
    const { cliente } = banco((c) => {
      if (c.tabela === "ai_agents")
        return { data: [{ id: AGENTE, name: "Sofia", published_version_id: "v1" }], error: null };
      if (c.tabela === "ai_agent_versions")
        return { data: [{ id: "v1", tool_ids: ["crm_move_lead_stage", "crm_add_case_note"], operator_tool_ids: [] }], error: null };
      if (c.tabela === "ai_tools_confirmacao") return { data: [], error: null };
      if (c.tabela === "ai_tools_desligadas")
        return { data: [{ tool_name: "crm_add_case_note" }, { tool_name: "crm_close_demand" }], error: null };
      if (c.tabela === "rpc:fn_usos_de_ferramentas_no_mes")
        return { data: [{ tool_name: "crm_move_lead_stage", usos: 3 }], error: null };
      return nada();
    });
    const linhas = await lerFerramentasDaTela(cliente as never, ORG, "America/Sao_Paulo");
    const porNome = Object.fromEntries(linhas.map((l) => [l.name, l]));
    expect(porNome.crm_move_lead_stage).toMatchObject({ ligada: true, usos_no_mes: 3, agentes: [{ id: AGENTE, name: "Sofia" }] });
    expect(porNome.crm_add_case_note).toMatchObject({ ligada: false, usos_no_mes: 0, agentes: [] });
    // Desligada que nenhum agente usa continua na tela (senão não daria para religar).
    expect(porNome.crm_close_demand).toMatchObject({ ligada: false, agentes: [] });
  });

  it("estado ilegível → ligada null (chave travada); clone sem a 1050 → todas ligadas", async () => {
    const montar = (erro: { code?: string; message: string }) =>
      banco((c) => {
        if (c.tabela === "ai_tools_confirmacao") return { data: [{ tool_name: "crm_add_case_note" }], error: null };
        if (c.tabela === "ai_tools_desligadas") return { data: null, error: erro };
        return { data: [], error: null };
      }).cliente;
    const ilegivel = await lerFerramentasDaTela(montar({ code: "57014", message: "timeout" }) as never, ORG, null);
    expect(ilegivel[0]).toMatchObject({ name: "crm_add_case_note", ligada: null });
    const semTabela = await lerFerramentasDaTela(montar({ code: "PGRST205", message: "x" }) as never, ORG, null);
    expect(semTabela[0]).toMatchObject({ name: "crm_add_case_note", ligada: true });
  });
});

// ─── (7) a tela ─────────────────────────────────────────────────────────────
const estado: SkillsState = { installed: [], catalog: [] };
const ferramentas: FerramentaDaTela[] = [
  {
    name: "crm_move_lead_stage",
    rotulo: "Mover oportunidade de etapa",
    explicacao: "Avança o negócio no funil.",
    agentes: [{ id: AGENTE, name: "Sofia" }],
    pede_confirmacao: false,
    ligada: true,
    usos_no_mes: 1234,
  },
  {
    name: "crm_add_case_note",
    rotulo: "Registrar o que aconteceu num chamado",
    explicacao: "Deixa escrito no chamado.",
    agentes: [],
    pede_confirmacao: false,
    ligada: false,
    usos_no_mes: 0,
  },
];

describe("tela IA › Ações — chave, usos e últimas execuções das ferramentas", () => {
  const linha = (titulo: string) => screen.getAllByText(titulo)[0]!.closest("tr") as HTMLElement;
  beforeEach(() => {
    h.execucoes.mockReturnValue({ data: { name: "x", execucoes: [], janela_dias: 90 }, isLoading: false, isError: false });
  });

  it("coluna Usos no mês e o selo de status vêm da chave da organização (não de ter agente)", () => {
    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    const mover = within(linha("Mover oportunidade de etapa")).getAllByRole("cell").map((c) => c.textContent);
    expect(mover[3]).toBe("1.234");
    expect(mover[4]).toContain("Ligada");
    const nota = within(linha("Registrar o que aconteceu num chamado")).getAllByRole("cell").map((c) => c.textContent);
    expect(nota[3]).toBe("0");
    expect(nota[4]).toContain("Desligada");
    // O total do topo soma as ferramentas.
    const rotuloUsos = screen.getAllByText("Usos no mês").find((el) => el.closest("th") === null);
    expect(rotuloUsos?.parentElement?.textContent).toContain("1.234");
    expect(screen.getByText("Ações ligadas").parentElement?.textContent).toContain("1");
  });

  it("o interruptor do painel desliga e liga a ferramenta pela rota das ferramentas (não a das skills)", () => {
    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    fireEvent.click(screen.getByRole("switch", { name: "Desligar a ação Mover oportunidade de etapa" }));
    expect(h.ligarFerramenta).toHaveBeenCalledWith({ name: "crm_move_lead_stage", ligada: false }, expect.anything());
    expect(h.ligarSkill).not.toHaveBeenCalled();
    cleanup();

    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    fireEvent.click(screen.getByText("Registrar o que aconteceu num chamado"));
    fireEvent.click(screen.getByRole("switch", { name: "Ligar a ação Registrar o que aconteceu num chamado" }));
    expect(h.ligarFerramenta).toHaveBeenCalledWith({ name: "crm_add_case_note", ligada: true }, expect.anything());
    expect(
      screen.getByText(
        "Desligada: nenhum agente usa esta ferramenta até ela ser ligada de novo. O que cada agente tem marcado continua guardado.",
      ),
    ).toBeTruthy();
  });

  it("estado não lido: interruptor travado e '—'", () => {
    render(
      <SkillsClient
        initialState={estado}
        ferramentasIniciais={[{ ...ferramentas[0]!, ligada: null, usos_no_mes: null }]}
      />,
    );
    const celulas = within(linha("Mover oportunidade de etapa")).getAllByRole("cell").map((c) => c.textContent);
    expect(celulas[3]).toBe("—");
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    const chave = screen.getByRole("switch", { name: "Desligar a ação Mover oportunidade de etapa" });
    expect((chave as HTMLButtonElement).disabled).toBe(true);
  });

  it("últimas execuções no painel: quando, agente e estado; lidas só para a ferramenta aberta", () => {
    h.execucoes.mockReturnValue({
      data: {
        name: "crm_move_lead_stage",
        janela_dias: 90,
        execucoes: [
          { executada_em: "2026-11-25T15:00:00Z", agente: { id: AGENTE, name: "Sofia" }, estado: "ok" },
          { executada_em: "2026-11-24T15:00:00Z", agente: { id: AGENTE, name: null }, estado: "falhou" },
          { executada_em: "2026-11-23T15:00:00Z", agente: null, estado: "bloqueada" },
        ],
      },
      isLoading: false,
      isError: false,
    });
    const { container } = render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    expect(h.execucoes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(h.execucoes).toHaveBeenCalledWith("crm_move_lead_stage");
    const secao = screen.getByRole("region", { name: "Últimas execuções" });
    const itens = container.querySelectorAll("[data-execucao]");
    expect(itens).toHaveLength(3);
    expect(itens[0]!.textContent).toContain("Sofia");
    expect(itens[0]!.textContent).toContain("Feita");
    expect(itens[0]!.textContent).toContain("25/11/2026");
    expect(itens[1]!.textContent).toContain("Agente removido");
    expect(itens[1]!.textContent).toContain("Falhou");
    expect(itens[2]!.textContent).toContain("Bloqueada");
    expect(secao).toBeTruthy();
  });

  it("o painel diz quantas vezes foi usada no mês (com plural) e o vazio do mês", () => {
    const comUsos = (usos: number | null): FerramentaDaTela[] => [{ ...ferramentas[0]!, usos_no_mes: usos }];
    const frase = (container: HTMLElement) => container.querySelector("[data-usos-no-mes]")?.textContent ?? null;

    let r = render(<SkillsClient initialState={estado} ferramentasIniciais={comUsos(1234)} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(frase(r.container)).toBe("Usada 1.234 vezes este mês.");
    cleanup();

    r = render(<SkillsClient initialState={estado} ferramentasIniciais={comUsos(1)} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(frase(r.container)).toBe("Usada 1 vez este mês.");
    cleanup();

    r = render(<SkillsClient initialState={estado} ferramentasIniciais={comUsos(0)} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(frase(r.container)).toBe("Ainda não foi usada este mês.");
    cleanup();

    // Contagem não lida: nenhuma frase (a tabela já mostra "—"), nunca "0".
    r = render(<SkillsClient initialState={estado} ferramentasIniciais={comUsos(null)} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(frase(r.container)).toBeNull();
  });

  it("cada execução: data relativa, contato e 'Abrir conversa' para a conversa certa; sem conversa, sem link", () => {
    const ontem = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();
    h.execucoes.mockReturnValue({
      data: {
        name: "crm_move_lead_stage",
        janela_dias: 90,
        execucoes: [
          { executada_em: ontem, agente: { id: AGENTE, name: "Sofia" }, estado: "ok", conversa: { id: ID, contato: "Maria" } },
          { executada_em: ontem, agente: { id: AGENTE, name: "Sofia" }, estado: "falhou", conversa: null },
        ],
      },
      isLoading: false,
      isError: false,
    });
    const { container } = render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    const itens = container.querySelectorAll("[data-execucao]");
    expect(itens[0]!.querySelector("time")?.textContent).toBe("ontem");
    expect(itens[0]!.textContent).toContain("Sofia · Maria");
    const link = itens[0]!.querySelector("a[data-abrir-conversa]");
    expect(link?.getAttribute("href")).toBe(`/app/inbox?id=${ID}`);
    expect(link?.textContent).toContain("Abrir conversa");
    expect(itens[1]!.querySelector("a[data-abrir-conversa]")).toBeNull();
  });

  it("carregando: mensagem própria no lugar da lista", () => {
    h.execucoes.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(within(screen.getByRole("region", { name: "Últimas execuções" })).getByText("Carregando…")).toBeTruthy();
  });

  it("sem execuções e com erro de leitura: mensagens próprias, sem quebrar o painel", () => {
    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(screen.getByText("Nenhuma execução nos últimos 90 dias.")).toBeTruthy();
    cleanup();

    h.execucoes.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    fireEvent.click(screen.getByText("Mover oportunidade de etapa"));
    expect(screen.getByText("Não foi possível carregar as últimas execuções.")).toBeTruthy();
  });
});

// ─── (8) migration × apêndice do baseline ───────────────────────────────────
describe("migration 1050 e o apêndice do baseline", () => {
  const raiz = process.cwd();
  const migration = readFileSync(
    join(raiz, "supabase/migrations/20261201130000_1050_ferramentas_da_ia_desligadas.sql"),
    "utf8",
  );
  const baseline = readFileSync(join(raiz, "supabase/baseline.sql"), "utf8");
  const rotulo = "-- ---- ferramentas da IA desligadas e usos (migration 1050) ----";

  it("o bloco existe uma vez, ANTES da varredura anon e do bloco final da 1008", () => {
    expect(baseline.split(rotulo).length - 1).toBe(1);
    const i = baseline.indexOf(rotulo);
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(baseline.indexOf("-- ---- VARREDURA anon:"));
    expect(i).toBeLessThan(baseline.indexOf("do $hb_1008_definer_pg_temp$"));
  });

  it("o apêndice é o corpo da migration (sem a linha de manifest)", () => {
    const corpo = migration.split("\n").slice(1).join("\n").trim();
    expect(baseline).toContain(corpo);
  });

  it("RLS, policy de tenant, grants próprios; funções revogadas das duas origens; sem begin/commit", () => {
    expect(migration).toContain("alter table public.ai_tools_desligadas enable row level security;");
    expect(migration).toContain("revoke all on public.ai_tools_desligadas from public, anon, authenticated, service_role;");
    expect(migration).toContain("grant select on public.ai_tools_desligadas to authenticated;");
    expect(migration).toMatch(/create policy tenant_isolation_ai_tools_desligadas_all on public\.ai_tools_desligadas/);
    expect(migration).toContain(
      "revoke execute on function public.fn_usos_de_ferramentas_no_mes(uuid, timestamptz) from public, anon, authenticated;",
    );
    expect(migration).toContain(
      "revoke execute on function public.fn_ultimas_execucoes_de_ferramenta(uuid, text, timestamptz, int) from public, anon, authenticated;",
    );
    expect(migration).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(migration.split("\n")[0]).toMatch(/^-- manifest: /);
  });
});
