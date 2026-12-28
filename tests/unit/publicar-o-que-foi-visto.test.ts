/**
 * PUBLICA-SE O QUE FOI VISTO: a impressão é conferida no SERVIDOR, na linha de
 * agora. Pela tela ela é obrigatória; pela API e pelo MCP é opcional, e validada
 * quando vem. O dublê é o banco; o caminho de publicar é o de verdade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/ai/modelos-da-instalacao-leitura", () => ({ modelosDaInstalacao: vi.fn(async () => {
    ordem.push("modelos");
    return [];
  }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: "user-1", email: "u@example.com" })),
  resolveActiveOrg: vi.fn(async () => ({
    orgId: "33333333-3333-4333-8333-333333333333",
    name: "Org",
    role: "admin",
  })),
  mfaEmDivida: vi.fn(async () => false),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { publishAgentAction } from "@/app/app/ai/agents/[id]/_actions";
import { lerAgenteComVersoes, publicarVersaoDoAgente } from "@/lib/ai/agents/administracao";
import { impressaoDaVersao } from "@/lib/ai/agents/impressao-da-versao";
import { publishSchema } from "@/lib/ai/agents/validation";
import { allTools } from "@/lib/mcp/tools";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG = "33333333-3333-4333-8333-333333333333";
const AGENTE = "44444444-4444-4444-8444-444444444444";
const VERSAO = "99999999-9999-4999-8999-999999999999";

type Linha = Record<string, unknown>;
let versao: Linha;
let publicacoes: Linha[];
let noAr: string | null;
/** O que acontece no banco, em ordem: prova que nada lento fica entre conferir e publicar. */
let ordem: string[];

function banco() {
  const tabelas: Record<string, () => Linha[]> = {
    ai_agents: () => [{ id: AGENTE, organization_id: ORG, name: "Sofia", archived_at: null, published_version_id: noAr }],
    ai_agent_versions: () => [versao],
  };
  return {
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      let colunas: string[] = [];
      const ler = () =>
        (tabelas[tabela]?.() ?? [])
          .filter((l) => filtros.every((f) => f(l)))
          .map((l) => Object.fromEntries(colunas.map((c) => [c, l[c]])));
      const q = {
        select(c: string) { colunas = c.split(",").map((x) => x.trim()); return q; },
        eq(c: string, v: unknown) { filtros.push((l) => l[c] === v); return q; },
        in() { return q; },
        is() { return q; },
        order() { return q; },
        limit() { return q; },
        insert: async () => ({ error: null }),
        maybeSingle: async () => {
          ordem.push(`le:${tabela}`);
          return { data: ler()[0] ?? null, error: null };
        },
        then: (r: (v: unknown) => unknown) => Promise.resolve({ data: ler(), error: null }).then(r),
      };
      return q;
    },
    rpc: async (_nome: string, args: Linha) => {
      ordem.push("publica");
      publicacoes.push(args);
      return {
        data: [{ agent_id: AGENTE, version_id: VERSAO, previous_version_id: null, published_at: "2026-12-28T00:00:00Z" }],
        error: null,
      };
    },
  };
}

const deps = () => ({
  supabase: banco() as never,
  admin: banco() as never,
  organizationId: ORG,
  actor: { type: "api_token", id: "tok", role: "admin" } as never,
  responsavel: "user-1",
  requestId: "req-1",
});

beforeEach(() => {
  vi.clearAllMocks();
  publicacoes = [];
  noAr = null;
  ordem = [];
  versao = {
    id: VERSAO,
    organization_id: ORG,
    agent_id: AGENTE,
    version_number: 2,
    status: "draft",
    system_prompt: "Atenda com acolhimento.",
    provider: "openai",
    model: "gpt-x",
    credential_id: "cred-1",
    tool_ids: [],
    operator_tool_ids: [],
    trigger_config: { events: ["message"], concurrency: "one_per_conversation" },
    followup: { enabled: false },
    handoff_legal_enabled: true,
    multimodal_input: true,
    video_frames_enabled: false,
  };
  vi.mocked(createAdminClient).mockImplementation(() => banco() as never);
});

describe("pela tela", () => {
  it("publica quando o rascunho é o que a caixa mostrou", async () => {
    const r = await publishAgentAction(AGENTE, VERSAO, impressaoDaVersao(versao), null);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(publicacoes).toHaveLength(1);
  });

  it.each([
    ["as instruções", { system_prompt: "Outra coisa, gravada por outra pessoa." }],
    ["um ajuste do gatilho", { trigger_config: { events: ["message"], concurrency: "one_per_contact" } }],
    ["uma coluna sem tela", { video_frames_enabled: true }],
  ])("recusa e não publica quando mudou %s com a caixa aberta", async (_oQue, mudanca) => {
    const vista = impressaoDaVersao(versao);
    versao = { ...versao, ...mudanca };
    const r = await publishAgentAction(AGENTE, VERSAO, vista, null);
    expect(r).toMatchObject({ ok: false, error: "rascunho_mudou" });
    expect(publicacoes).toHaveLength(0);
  });

  it.each([undefined, "", "abc"])("sem a impressão (%s) nada é publicado", async (vista) => {
    const r = await publishAgentAction(AGENTE, VERSAO, vista as string, null);
    expect(r.ok).toBe(false);
    expect(publicacoes).toHaveLength(0);
  });
});

describe("a versão no ar com que se comparou", () => {
  const OUTRA = "88888888-8888-4888-8888-888888888888";

  it.each<[string | null, string | null]>([
    [null, OUTRA],
    [OUTRA, null],
    [OUTRA, VERSAO],
  ])("comparou com %s e no ar está %s: recusa e não publica", async (vista, agora) => {
    noAr = agora;
    const r = await publishAgentAction(AGENTE, VERSAO, impressaoDaVersao(versao), vista);
    expect(r).toMatchObject({ ok: false, error: "versao_no_ar_mudou" });
    expect(publicacoes).toHaveLength(0);
  });

  it("a mesma publica; pela tela, sem dizer qual, não", async () => {
    noAr = OUTRA;
    const semDizer = await publishAgentAction(AGENTE, VERSAO, impressaoDaVersao(versao), undefined as never);
    expect(semDizer).toMatchObject({ ok: false, error: "invalid_request" });
    const r = await publishAgentAction(AGENTE, VERSAO, impressaoDaVersao(versao), OUTRA);
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });

  it("pela API é opcional, e vale quando enviada", async () => {
    noAr = OUTRA;
    expect(publishSchema.safeParse({ version_id: VERSAO, versao_no_ar: null }).success).toBe(true);
    await expect(
      publicarVersaoDoAgente(deps(), AGENTE, VERSAO, { versaoNoAr: null }),
    ).rejects.toMatchObject({ status: 409, code: "versao_no_ar_mudou" });
    expect(publicacoes).toHaveLength(0);
    await publicarVersaoDoAgente(deps(), AGENTE, VERSAO);
    expect(publicacoes).toHaveLength(1);
  });

  it("as duas leituras conferidas são as últimas antes de publicar", async () => {
    await publishAgentAction(AGENTE, VERSAO, impressaoDaVersao(versao), null);
    const i = ordem.indexOf("publica");
    expect(ordem.slice(i - 2, i).sort()).toEqual(["le:ai_agent_versions", "le:ai_agents"]);
    expect(ordem.slice(0, i)).toContain("modelos");
  });
});

describe("pela API e pelo MCP", () => {
  it("sem o campo continua publicando", async () => {
    expect(publishSchema.safeParse({ version_id: VERSAO }).success).toBe(true);
    await expect(publicarVersaoDoAgente(deps(), AGENTE, VERSAO)).resolves.toMatchObject({ version_id: VERSAO });
    expect(publicacoes).toHaveLength(1);
  });

  it("a ferramenta MCP publica sem o campo e recusa a impressão velha", async () => {
    const tool = allTools.find((t) => t.name === "crm_publish_ai_agent_version")!;
    const entrada = { agent_id: AGENTE, version_id: VERSAO };
    expect(z.object(tool.inputSchema).safeParse(entrada).success).toBe(true);
    const ctx = {
      organizationId: ORG,
      role: "admin",
      actor: { type: "api_token", id: "tok", role: "admin" },
      apiTokenId: "tok",
      requestId: "req-1",
      supabase: banco(),
    } as never;
    await expect(tool.handler(entrada as never, ctx)).resolves.toMatchObject({ version_id: VERSAO });
    await expect(tool.handler({ ...entrada, impressao: "a".repeat(64) } as never, ctx)).rejects.toMatchObject({
      code: "rascunho_mudou",
    });
    expect(publicacoes).toHaveLength(1);
  });

  it("com o campo: a impressão que a leitura devolve publica; a de antes da mudança é recusada com 409", async () => {
    const lido = (await lerAgenteComVersoes(deps(), AGENTE)) as { versions: Array<{ impressao: string }> };
    const vista = lido.versions[0]!.impressao;
    expect(publishSchema.safeParse({ version_id: VERSAO, impressao: vista }).success).toBe(true);
    expect(publishSchema.safeParse({ version_id: VERSAO, impressao: "x" }).success).toBe(false);
    await publicarVersaoDoAgente(deps(), AGENTE, VERSAO, { impressao: vista });
    expect(publicacoes).toHaveLength(1);

    versao = { ...versao, model: "gpt-y" };
    await expect(publicarVersaoDoAgente(deps(), AGENTE, VERSAO, { impressao: vista })).rejects.toMatchObject({
      status: 409,
      code: "rascunho_mudou",
    });
    expect(publicacoes).toHaveLength(1);
  });
});
