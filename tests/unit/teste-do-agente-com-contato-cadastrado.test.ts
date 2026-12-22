/**
 * Item 99 — testar o agente com um contato cadastrado.
 *
 * Duas provas, as duas pelo código real (o dublê é só do banco e das
 * ferramentas de fora):
 *
 *  1. A ROTA resolve o `contact_id` pela organização da SESSÃO: contato de
 *     outra empresa, bloqueado, anonimizado, pessoal ou grupo responde o mesmo
 *     404 e o teste nem começa; o contato válido chega à prévia só como ficha
 *     (nome, telefone, e-mail, etiquetas), a linha do run não o referencia e a
 *     auditoria registra a leitura.
 *  2. A PRÉVIA montada com contato real continua sem efeito: nenhuma
 *     ferramenta de escrita executa, nenhuma mensagem sai, e as consultas de
 *     dado de contato seguem fechadas — porque `contactId` fica `null`.
 *
 * No código anterior o schema era `.strict()` sem `contact_id` (422 para todo
 * pedido com contato) e `montarPreviaDoTeste` não existia.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod";

import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { audit } from "@/lib/audit";
import { testAgentVersion } from "@/lib/agent-engine/agent/sandbox";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { applyPreviewPolicy } from "@/lib/agent-engine/agent/preview";
import type { GateContext } from "@/lib/agent-engine/guardrails/before-send";
import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    organizationId: "22222222-2222-4222-8222-222222222222",
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
    supabase: {},
    idioma: "pt-BR",
    via: "session",
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/agent-engine/agent/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-engine/agent/sandbox")>()),
  testAgentVersion: vi.fn(async () => ({
    candidates: [{ body: "Oi, Ana!", citations: [], trace: [] }],
    proposals: [],
    impediments: [],
    warnings: [],
    restrictions: [],
    midia: [],
    materiais: [],
  })),
}));
vi.mock("@/lib/agent-engine/agent/request-deps", () => ({ requestTurnDeps: vi.fn(() => ({})) }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: vi.fn(() => ({})) }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA = "99999999-9999-4999-8999-999999999999";
const AGENT = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const C_OK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const C_OUTRA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C_BLOQ = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const C_ANON = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const C_PESSOAL = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const C_GRUPO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const C_HUMANO = "abababab-abab-4bab-8bab-abababababab";

function contato(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    organization_id: ORG,
    name: "Ana Souza",
    display_name: null,
    phone_number: "+5511987654321",
    email: "ana@example.com",
    tags: ["vip"],
    custom_fields: { renda: "10000" },
    kind: "person",
    is_blocked: false,
    is_anonymized: false,
    is_personal: false,
    is_merged_into: null,
    ai_opt_out: false,
    ...over,
  };
}
const CONTATOS = [
  contato(C_OK),
  contato(C_OUTRA, { organization_id: OUTRA }),
  contato(C_BLOQ, { is_blocked: true }),
  contato(C_ANON, { is_anonymized: true }),
  contato(C_PESSOAL, { is_personal: true }),
  contato(C_GRUPO, { kind: "whatsapp_group" }),
  contato(C_HUMANO, { ai_opt_out: true }),
];

const insercoes: Record<string, unknown>[] = [];
const atualizacoes: Record<string, unknown>[] = [];
const tabelas: string[] = [];

function stubAdmin() {
  return {
    from: (table: string) => {
      tabelas.push(table);
      if (table === "contacts") {
        let linhas = [...CONTATOS] as Record<string, unknown>[];
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), b);
        b.is = (c: string, v: unknown) => ((linhas = linhas.filter((l) => (l[c] ?? null) === v)), b);
        b.maybeSingle = async () => ({ data: linhas[0] ?? null, error: null });
        return b;
      }
      if (table === "ai_agent_versions") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({ data: { id: VERSION, channel_session_id: null }, error: null });
        return b;
      }
      if (table === "ai_agent_runs") {
        return {
          insert: (row: Record<string, unknown>) => {
            insercoes.push(row);
            return { select: () => ({ single: async () => ({ data: { id: "run-1" }, error: null }) }) };
          },
          update: (campos: Record<string, unknown>) => {
            atualizacoes.push(campos);
            const chain = {
              eq: () => chain,
              then: (ok: (v: { error: null }) => unknown) => Promise.resolve({ error: null }).then(ok),
            };
            return chain;
          },
        };
      }
      if (table === "ai_agents") {
        let linhas: Record<string, unknown>[] = [{ id: AGENT, organization_id: ORG }];
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), b);
        b.maybeSingle = async () => ({ data: linhas[0] ?? null, error: null });
        return b;
      }
      throw new Error(`tabela inesperada no teste com contato: ${table}`);
    },
  };
}

async function postar(body: unknown) {
  const { POST } = await import("@/app/api/v1/ai/agents/[id]/versions/[vid]/test/route");
  const req = new NextRequest("http://localhost/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return POST(req, { params: Promise.resolve({ id: AGENT, vid: VERSION }) });
}

describe("rota do teste com contato cadastrado", () => {
  beforeEach(() => {
    insercoes.length = 0;
    atualizacoes.length = 0;
    tabelas.length = 0;
    vi.mocked(testAgentVersion).mockClear();
    vi.mocked(audit).mockClear();
    vi.mocked(createAdminClient).mockReturnValue(stubAdmin() as never);
  });

  it.each([
    ["outra empresa", C_OUTRA],
    ["bloqueado", C_BLOQ],
    ["anonimizado", C_ANON],
    ["pessoal", C_PESSOAL],
    ["grupo", C_GRUPO],
    ["sempre atendimento humano (ai_opt_out)", C_HUMANO],
    ["inexistente", "12345678-1234-4234-8234-123456789012"],
  ])("contato %s: mesmo 404, e o teste não começa", async (_rotulo, id) => {
    const res = await postar({ sample_message: "oi", contact_id: id });
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    expect(res.status).toBe(404);
    expect(body.error).toEqual(expect.objectContaining({ code: "not_found", message: "Contato não encontrado." }));
    expect(testAgentVersion).not.toHaveBeenCalled();
    expect(insercoes).toEqual([]);
  });

  it("contato válido entra só como ficha; a linha do run não o referencia; a leitura é auditada", async () => {
    const res = await postar({ sample_message: "oi", contact_id: C_OK });
    expect(res.status).toBe(200);
    expect(testAgentVersion).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        organizationId: ORG,
        contatoCadastrado: {
          id: C_OK,
          name: "Ana Souza",
          phone: "+5511987654321",
          email: "ana@example.com",
          tags: ["vip"],
        },
      }),
    );
    const enviado = JSON.stringify(vi.mocked(testAgentVersion).mock.calls[0]?.[2]);
    expect(enviado).not.toContain("renda");
    expect(insercoes).toHaveLength(1);
    expect(insercoes[0]).toMatchObject({ contact_id: null, conversation_id: null, is_dry_run: true });
    // Só estas tabelas são tocadas: nada em conversa, mensagem, negócio ou memória.
    expect([...new Set(tabelas)].sort()).toEqual(["ai_agent_runs", "ai_agent_versions", "contacts"]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai_agent.tested",
        metadata: expect.objectContaining({ contact_id: C_OK, dry_run: true }),
      }),
    );
  });

  it("contato cadastrado e contato de exemplo juntos é pedido inválido", async () => {
    const res = await postar({ sample_message: "oi", contact_id: C_OK, sample_contact: { name: "X" } });
    expect(res.status).toBe(422);
    expect(testAgentVersion).not.toHaveBeenCalled();
  });

  it("token de integração com contact_id recebe 403 e não lê contato", async () => {
    vi.mocked(resolveAuthDual).mockResolvedValueOnce({
      ok: true,
      organizationId: ORG,
      actor: { type: "api_token", id: "tok" },
      supabase: {},
      idioma: "pt-BR",
      via: "token",
      scopes: ["config:write"],
      apiTokenId: "tok",
    } as never);
    const res = await postar({ sample_message: "oi", contact_id: C_OK });
    expect(res.status).toBe(403);
    expect(tabelas).not.toContain("contacts");
    expect(testAgentVersion).not.toHaveBeenCalled();
  });

  it("teste que falha com contato também é auditado", async () => {
    vi.mocked(testAgentVersion).mockRejectedValueOnce(new Error("modelo fora"));
    const res = await postar({ sample_message: "oi", contact_id: C_OK });
    expect(res.status).toBe(422);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai_agent.tested",
        metadata: expect.objectContaining({ contact_id: C_OK, status: "failed" }),
      }),
    );
  });

  it("com contato real a linha do run guarda as propostas sem argumentos", async () => {
    vi.mocked(testAgentVersion).mockResolvedValueOnce({
      candidates: [],
      proposals: [{ tool: "crm_update_contact", arguments: { name: "Ana Souza", phone: "+5511987654321" } }],
      impediments: [],
      warnings: [],
      restrictions: [],
      midia: [],
      materiais: [],
    } as never);
    await postar({ sample_message: "oi", contact_id: C_OK });
    const fechamento = atualizacoes.find((a) => a.status === "completed");
    expect(fechamento?.tool_calls).toEqual([{ tool: "crm_update_contact" }]);
    expect(JSON.stringify(atualizacoes)).not.toContain("987654321");
  });

  it("sem contato o teste segue como antes", async () => {
    const res = await postar({ sample_message: "oi", sample_contact: { name: "Maria" } });
    expect(res.status).toBe(200);
    expect(tabelas).not.toContain("contacts");
    expect(vi.mocked(testAgentVersion).mock.calls[0]?.[2]).toMatchObject({ contatoCadastrado: undefined });
  });
});

function gate(now: Date): GateContext {
  return {
    now,
    body: "",
    optedOut: false,
    provider: DEFAULT_CHANNEL_PROVIDER,
    messagingWindow: { lastInboundAt: now },
    pacing: {
      knobs: PACING_DEFAULTS,
      state: { lastSentAt: null, sentToday: 0, numberActivatedAt: null },
      crmDailyLimit: null,
    },
    spinning: { knobs: SPINNING_DEFAULTS, window: [] },
    promise: { table: null },
    semanticPromise: null,
    disclosure: { template: null, isFirstOutbound: true, mode: "inject" },
    lgpd: null,
    casesEnabled: false,
    hasOpenCase: false,
    openedCaseThisTurn: false,
    internalVocabularyEnforced: true,
  };
}

const definicao = (executar: (args: unknown) => unknown) =>
  tool({
    inputSchema: z.object({}).passthrough(),
    execute: async (args) => executar(args),
  });

describe("prévia com contato cadastrado não tem efeito", () => {
  it("monta cenário com a ficha, sem contato real, e nenhuma escrita ou envio executa", async () => {
    const { montarPreviaDoTeste } = await import("@/lib/agent-engine/agent/sandbox");
    const agora = new Date("2026-10-04T15:00:00Z");
    const p = montarPreviaDoTeste(
      {
        organizationId: ORG,
        runId: "run-1",
        sampleMessage: "Oi, tudo bem?",
        contatoCadastrado: { id: C_OK, name: "Ana Souza", phone: "+5511987654321", email: "ana@example.com", tags: ["vip"] },
        channelId: null,
        agora,
      },
      {} as never,
    );

    // A ficha é identidade do cenário — o id do contato real não entra.
    expect(p.contactId).toBeNull();
    expect(p.context.context.lead_id).toBe("");
    expect(p.context.context.conversation_id).toBeNull();
    expect(p.context.context.contact).toMatchObject({
      name: "Ana Souza",
      phone: "+5511987654321",
      email: "ana@example.com",
      tags: ["vip"],
    });
    expect(JSON.stringify(p)).not.toContain(C_OK);

    const originais = {
      send_message: vi.fn(),
      crm_update_contact: vi.fn(),
      crm_get_contact: vi.fn(),
      crm_get_conversation_history: vi.fn(),
      save_lead_note: vi.fn(),
      update_lead_state: vi.fn(),
      schedule_followup: vi.fn(),
    };
    const tools = applyPreviewPolicy(
      Object.fromEntries(Object.entries(originais).map(([n, f]) => [n, definicao(f)])),
      p,
      gate(agora),
      () => [],
    );
    const chamar = (nome: string, args: unknown) =>
      tools[nome]!.execute!(args, { toolCallId: "t", messages: [], context: undefined });

    const envio = await chamar("send_message", { body: "Oi, Ana! Como posso ajudar?" });
    await chamar("crm_update_contact", { contact_id: C_OK, name: "Outro" });
    await chamar("save_lead_note", { headline: "x", body: "y" });
    await chamar("update_lead_state", { stage: "x" });
    await chamar("schedule_followup", { when: "amanhã" });
    const leitura = await chamar("crm_get_contact", { contact_id: C_OK });
    const historico = await chamar("crm_get_conversation_history", { contact_id: C_OK });

    for (const f of Object.values(originais)) expect(f).not.toHaveBeenCalled();
    expect(envio).toMatchObject({ ok: true, status: "simulated" });
    expect(p.result.candidates.map((c) => c.body)).toEqual(["Oi, Ana! Como posso ajudar?"]);
    expect(p.result.proposals.map((x) => x.tool).sort()).toEqual(
      ["crm_update_contact", "save_lead_note", "schedule_followup", "update_lead_state"],
    );
    expect(leitura).toMatchObject({ ok: false, error: { code: "scenario_contact_unavailable" } });
    expect(historico).toMatchObject({ ok: false, error: { code: "scenario_contact_unavailable" } });
    expect(p.result.restrictions).toContain("preview_no_client_effects");
  });
});

describe("prévia com contato cadastrado não leva a identidade a dado externo (auditoria do item 99)", () => {
  async function montar(comContato: boolean) {
    const { montarPreviaDoTeste } = await import("@/lib/agent-engine/agent/sandbox");
    const agora = new Date("2026-10-04T15:00:00Z");
    const p = montarPreviaDoTeste(
      {
        organizationId: ORG,
        runId: "run-1",
        sampleMessage: "Oi, tudo bem?",
        ...(comContato
          ? { contatoCadastrado: { id: C_OK, name: "Ana Souza", phone: "+5511987654321", email: "ana@example.com", tags: ["vip"] } }
          : { sampleContact: { name: "Teste" } }),
        channelId: null,
        agora,
      },
      {} as never,
    );
    const originais = {
      mcp_erp__buscar_cliente: vi.fn(async () => ({ ok: true, dados: "ficha do ERP" })),
      crm_query_external_data: vi.fn(async () => ({ ok: true, linhas: [] })),
    };
    const tools = applyPreviewPolicy(
      Object.fromEntries(Object.entries(originais).map(([n, f]) => [n, definicao(f)])),
      p,
      gate(agora),
      () => [],
      undefined,
      undefined,
      undefined,
      undefined,
      new Set(["mcp_erp__buscar_cliente"]),
    );
    const chamar = (nome: string, args: unknown) =>
      tools[nome]!.execute!(args, { toolCallId: "t", messages: [], context: undefined });
    return { p, originais, chamar };
  }

  it("com contato cadastrado: MCP externa de consulta e crm_query_external_data não executam", async () => {
    const { p, originais, chamar } = await montar(true);
    const externa = await chamar("mcp_erp__buscar_cliente", { telefone: "+5511987654321" });
    const dados = await chamar("crm_query_external_data", { fonte: "x" });
    expect(originais.mcp_erp__buscar_cliente).not.toHaveBeenCalled();
    expect(originais.crm_query_external_data).not.toHaveBeenCalled();
    expect(externa).toMatchObject({ ok: false, error: { code: "scenario_contact_unavailable" } });
    expect(dados).toMatchObject({ ok: false, error: { code: "scenario_contact_unavailable" } });
    // A marca não carrega o id do contato real.
    expect(JSON.stringify(p)).not.toContain(C_OK);
  });

  it("controle: sem contato cadastrado as duas seguem executando como antes", async () => {
    const { originais, chamar } = await montar(false);
    await chamar("mcp_erp__buscar_cliente", { telefone: "1" });
    await chamar("crm_query_external_data", { fonte: "x" });
    expect(originais.mcp_erp__buscar_cliente).toHaveBeenCalledTimes(1);
    expect(originais.crm_query_external_data).toHaveBeenCalledTimes(1);
  });
});

describe("GET contatos-do-teste", () => {
  async function buscar(agente: string, q: string) {
    const { GET } = await import("@/app/api/v1/ai/agents/[id]/contatos-do-teste/route");
    const req = new NextRequest(`http://localhost/x?q=${encodeURIComponent(q)}`);
    return GET(req, { params: Promise.resolve({ id: agente }) });
  }

  beforeEach(() => {
    vi.mocked(createAdminClient).mockReturnValue(stubAdmin() as never);
  });

  it("token de integração recebe 403 e não lê agente nem contato (auditoria do item 99)", async () => {
    tabelas.length = 0;
    vi.mocked(resolveAuthDual).mockResolvedValueOnce({
      ok: true,
      organizationId: ORG,
      actor: { type: "api_token", id: "tok" },
      supabase: {},
      idioma: "pt-BR",
      via: "token",
      scopes: ["config:write"],
      apiTokenId: "tok",
    } as never);
    const res = await buscar(AGENT, "Ana");
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    expect(body.error).toEqual(
      expect.objectContaining({
        code: "forbidden",
        message: "O teste com contato cadastrado só pode ser feito pela tela, por um administrador.",
      }),
    );
    expect(tabelas).toEqual([]);
  });

  it("agente de outra organização: 404", async () => {
    const res = await buscar("12345678-1234-4234-8234-123456789012", "Ana");
    expect(res.status).toBe(404);
  });

  it("agente da organização com termo abaixo do piso: lista vazia sem consultar", async () => {
    const res = await buscar(AGENT, ", ,");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown[] }).data).toEqual([]);
  });
});
