/**
 * Migration 1314: a sessão não grava mais `lead_state` nem lê `webhook_events_log`. As rotas fazem isso com o
 * cliente de servidor, que ignora a RLS. Por isso o que se mede é: (1) sem papel, ou com o registro fora do
 * alcance da sessão, o cliente de servidor não é tocado; (2) no caminho permitido, ele é filtrado pela organização
 * que a sessão provou, nunca por algo do pedido.
 *
 * O duplo da sessão recusa o que o banco recusa, com a mesma mensagem.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";
import { completarRedacaoDoContato } from "@/lib/lgpd/cascata";
import { listarEntradasAutomaticas } from "@/lib/operacao/entradas-automaticas";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  autorizar: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/api/auth-dual-admin", () => ({
  autorizarAdministracao: mocks.autorizar,
  traducaoDe: () => (texto: string) => texto,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));

const ORG = "22222222-2222-4222-8222-222222222222";
const ID = "44444444-4444-4444-8444-444444444444";
const CONTATO = "55555555-5555-4555-8555-555555555555";

type Consulta = { tabela: string; operacao: string; colunas?: string; valores?: unknown; filtros: Record<string, unknown> };

/** Cliente em memória: `linhas` por tabela; `recusa` devolve o erro que o Postgres daria. */
function cliente(linhas: Record<string, unknown>, recusa: (c: Consulta) => boolean = () => false) {
  const consultas: Consulta[] = [];
  return {
    consultas,
    from(tabela: string) {
      const c: Consulta = { tabela, operacao: "select", filtros: {} };
      consultas.push(c);
      const executar = async () =>
        recusa(c)
          ? { data: null, error: { code: "42501", message: `permission denied for table ${tabela}` } }
          : { data: linhas[tabela] ?? null, error: null };
      const q = {
        select: (colunas?: string) => ((c.colunas = colunas), q),
        insert: (v: unknown) => ((c.operacao = "insert"), (c.valores = v), q),
        update: (v: unknown) => ((c.operacao = "update"), (c.valores = v), q),
        eq: (campo: string, valor: unknown) => ((c.filtros[campo] = valor), q),
        in: (campo: string, valor: unknown) => ((c.filtros[campo] = valor), q),
        not: () => q,
        or: () => q,
        is: () => q,
        order: () => q,
        limit: () => q,
        single: executar,
        maybeSingle: executar,
        then: (ok: (r: unknown) => unknown, erro?: (e: unknown) => unknown) => executar().then(ok, erro),
      };
      return q;
    },
  };
}

const negado = () => ({ ok: false as const, response: fail("forbidden", "Sem permissão.", 403) });

beforeEach(() => vi.clearAllMocks());

describe("POST /leads/[id]/next-action", () => {
  const sessao = (lead: unknown) =>
    cliente(
      { crm_leads: lead, lead_state: { next_action: "Ligar", next_action_seq: 3 }, crm_lead_activities: { id: "a" } },
      (c) => c.tabela === "lead_state" && c.operacao !== "select",
    );
  const chamar = async () => {
    const { POST } = await import("@/app/api/v1/leads/[id]/next-action/route");
    return POST(
      new NextRequest("http://localhost/x", {
        method: "POST",
        body: JSON.stringify({ decision: "dismiss", approved_seq: 3, organization_id: "de-outra" }),
      }),
      { params: Promise.resolve({ id: ID }) },
    );
  };

  it("limpa a proposta pelo servidor, presa à organização e ao contato do negócio", async () => {
    mocks.requireRole.mockResolvedValue({ ok: true, user: { id: "u", idioma: "pt-BR" } });
    mocks.createClient.mockResolvedValue(sessao({ id: ID, organization_id: ORG, contact_id: CONTATO, status: "open" }));
    const admin = cliente({});
    mocks.createAdminClient.mockReturnValue(admin);

    expect((await chamar()).status).toBe(200);
    expect(admin.consultas.map(({ colunas: _colunas, ...c }) => c)).toEqual([
      {
        tabela: "lead_state",
        operacao: "update",
        valores: { next_action: null },
        // `next_action_seq`: a proposta que o agente escrever depois da leitura não é apagada junto.
        filtros: { organization_id: ORG, contact_id: CONTATO, next_action_seq: 3 },
      },
    ]);
  });

  it("sem o papel, ou com o negócio fora do alcance, o servidor não é tocado", async () => {
    mocks.requireRole.mockResolvedValueOnce(negado());
    expect((await chamar()).status).toBe(403);

    mocks.requireRole.mockResolvedValue({ ok: true, user: { id: "u", idioma: "pt-BR" } });
    mocks.createClient.mockResolvedValue(sessao(null));
    expect((await chamar()).status).toBe(404);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });
});

describe("GET /webhook-sources/[id]/events", () => {
  const sessao = (fonte: unknown) => cliente({ webhook_sources: fonte }, (c) => c.tabela === "webhook_events_log");
  const chamar = async () => {
    const { GET } = await import("@/app/api/v1/webhook-sources/[id]/events/route");
    return GET(new NextRequest("http://localhost/x"), { params: Promise.resolve({ id: ID }) });
  };

  it("lê os recebimentos pelo servidor, presos à organização e à fonte conferidas", async () => {
    mocks.autorizar.mockResolvedValue({ ok: true, organizationId: ORG, supabase: sessao({ id: ID }) });
    const admin = cliente({ webhook_events_log: [{ id: "e1" }] });
    mocks.createAdminClient.mockReturnValue(admin);

    const resposta = await chamar();
    expect((await resposta.json()).data).toEqual([{ id: "e1" }]);
    expect(admin.consultas.map((c) => [c.tabela, c.filtros])).toEqual([
      ["webhook_events_log", { organization_id: ORG, webhook_source_id: ID }],
    ]);
  });

  it("sem o papel, ou com a fonte de outra organização, o servidor não é tocado", async () => {
    mocks.autorizar.mockResolvedValueOnce(negado());
    expect((await chamar()).status).toBe(403);

    mocks.autorizar.mockResolvedValue({ ok: true, organizationId: ORG, supabase: sessao(null) });
    expect((await chamar()).status).toBe(404);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });
});

describe("redação do contato (LGPD)", () => {
  it("execução da IA, nota e próxima ação são redigidas pelo servidor, presas à organização; a sessão não as grava", async () => {
    const linhas = {
      ai_agent_runs: [{ id: "r1", tool_calls: [{ name: "buscar_contato", args: { nome: "Nome do titular" } }] }],
      lead_notes: [{ id: "n1", headline: "Nome do titular", body: "Telefone" }],
      lead_state: [{ id: "s1", next_action: "Ligar para o titular", qualification: {} }],
    };
    const daSessao = { ...cliente(linhas), rpc: async () => ({ data: null, error: null }) };
    const doServidor = { ...cliente({}), rpc: async () => ({ data: null, error: null }) };
    await completarRedacaoDoContato(daSessao as never, { id: CONTATO, organizationId: ORG }, doServidor as never);

    const escritas = (c: { consultas: Consulta[] }) =>
      c.consultas.filter((q) => q.operacao === "update" && ["ai_agent_runs", "lead_notes", "lead_state"].includes(q.tabela));
    expect(escritas(daSessao)).toEqual([]);
    expect(escritas(doServidor).map((q) => [q.tabela, q.filtros.organization_id])).toEqual([
      ["lead_notes", ORG],
      ["ai_agent_runs", ORG],
      ["lead_state", ORG],
    ]);
  });
});

describe("fontes de captação", () => {
  it("a sessão não pede segredo nem endereço; o servidor os lê na organização, e só sai `has_secret`", async () => {
    const sessao = cliente({ webhook_sources: [{ id: ID, name: "Fonte", form_fields: [] }] });
    const servidor = cliente({ webhook_sources: [{ id: ID, path_token: "endereco", secret_encrypted: "\\x01" }] });
    const fontes = await listarEntradasAutomaticas(
      { supabase: sessao, leitorDeTokens: servidor, organizationId: ORG, actor: { type: "user", id: "u" }, requestId: "r" } as never,
      {} as never,
    );
    expect(sessao.consultas[0]!.colunas).not.toMatch(/secret_encrypted|path_token|\*/);
    expect(servidor.consultas[0]!.filtros.organization_id).toBe(ORG);
    expect(fontes[0]).toMatchObject({ id: ID, path_token: "endereco", has_secret: true });
    expect(JSON.stringify(fontes)).not.toContain("secret_encrypted");
  });
});
