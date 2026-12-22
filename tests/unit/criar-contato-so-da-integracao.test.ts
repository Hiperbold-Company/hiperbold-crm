/**
 * `crm_create_contact` é SÓ da integração por chave de API (porte do oficial #6080).
 *
 * Cadastrar a partir da conversa seria cadastrar um terceiro com o que o modelo
 * ouviu. Por isso a capacidade:
 *  - nunca é montada no turno do agente — nem pela ponte `pickToolsFromMcp`
 *    (os dois runtimes passam por ela), nem pelo engine (`BLOCKED_TOOL_IDS`);
 *  - chega à tela de capacidades do agente como NÃO marcável, com o motivo;
 *  - continua registrada na porta MCP externa, que é a única que entrega ao
 *    handler os escopos do token (`ctx.tokenScopes`), de onde sai o `contacts:write`.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import { allTools } from "@/lib/mcp/tools";
import { pickToolsFromMcp } from "@/lib/ai/runtime/tools";
import { BLOCKED_TOOL_IDS } from "@/lib/agent-engine/edge/crm/mcp-tools";
import { juntarCatalogoComHandlers } from "@/lib/mcp/tools/catalogo-servido";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import { IDS_SO_DA_INTEGRACAO } from "@/lib/mcp/tools/ferramentas-do-harness";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext } from "@/lib/mcp/types";

vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: async () => undefined }));
vi.mock("@/lib/mcp/rate-limit", () => ({ verificarTetoMcp: async () => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const NOME = "crm_create_contact";
const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";

function turno() {
  const ctx = {
    organizationId: ORG,
    role: "ai_operator",
    actor: { type: "ai_agent", id: "run-1", role: "ai_operator" },
    apiTokenId: "tok-efemero",
    requestId: "run-1",
    supabase: {} as never,
  } as unknown as McpContext;
  const auth = {
    organizationId: ORG,
    role: "ai_operator",
    actor: ctx.actor,
    apiTokenId: "tok-efemero",
    scopes: ["mcp:read", "mcp:write", "contacts:write", "actor:ai_agent", "role:ai_operator"],
  } as unknown as McpAuthResult;
  return { ctx, auth };
}

describe("crm_create_contact nunca entra no turno do agente", () => {
  it("existe no catálogo de ferramentas (controle: o teste não mede um nome que não existe)", () => {
    expect(allTools.map((t) => t.name)).toContain(NOME);
    expect(IDS_SO_DA_INTEGRACAO.has(NOME)).toBe(true);
  });

  it("a ponte não a monta, com ou sem contato do turno, mesmo marcada na versão do agente", () => {
    const { ctx, auth } = turno();
    for (const contatoDoTurno of [undefined, CONTATO]) {
      const montadas = pickToolsFromMcp({
        supabase: ctx.supabase,
        ctx,
        auth,
        toolIds: [NOME, "crm_get_contact"],
        handoffToolEnabled: false,
        handoffSignal: { triggered: false },
        ...(contatoDoTurno ? { contatoDoTurno } : {}),
      });
      expect(montadas, `contato do turno: ${contatoDoTurno ?? "nenhum"}`).not.toHaveProperty(NOME);
      // Controle positivo: a vizinha de cadastro continua chegando.
      expect(montadas).toHaveProperty("crm_get_contact");
    }
  });

  it("o engine a descarta", () => {
    expect(BLOCKED_TOOL_IDS.has(NOME)).toBe(true);
  });

  it("a tela de capacidades a mostra sem deixar marcar, com o motivo", () => {
    const servida = juntarCatalogoComHandlers(allTools, TOOL_CATALOG).find((c) => c.id === NOME);
    expect(servida).toBeDefined();
    expect(servida?.marcavel).toBe(false);
    expect(servida?.motivo_nao_marcavel).toMatch(/integra/);
  });
});

describe("crm_create_contact na porta MCP externa", () => {
  it("é registrada e recebe os escopos do token no contexto", async () => {
    vi.resetModules();
    const visto: { scopes?: readonly string[]; org?: string } = {};
    vi.doMock("@/lib/mcp/tools", () => ({
      allTools: [
        {
          name: NOME,
          description: "dublê com o nome real, para o catálogo decidir",
          inputSchema: {},
          requiresRole: "agent",
          requiresScope: "mcp:write",
          category: "write",
          handler: async (_args: unknown, ctx: McpContext) => {
            visto.scopes = ctx.tokenScopes;
            visto.org = ctx.organizationId;
            return { ok: true };
          },
        },
      ],
    }));
    const { createMcpServer } = await import("@/lib/mcp/server");
    const server = createMcpServer(
      {
        organizationId: ORG,
        role: "agent",
        actor: { type: "api_token", id: "tok-1", role: "agent" },
        apiTokenId: "tok-1",
        scopes: ["mcp:write", "contacts:write"],
      },
      "req-1",
    );
    const [cliente, servidor] = InMemoryTransport.createLinkedPair();
    await server.connect(servidor);
    const client = new Client({ name: "teste", version: "0.0.0" });
    await client.connect(cliente);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain(NOME);
    const r = await client.callTool({ name: NOME, arguments: {} });
    await client.close();

    expect(r.isError).toBeFalsy();
    expect(visto.scopes).toEqual(["mcp:write", "contacts:write"]);
    expect(visto.org).toBe(ORG);
    vi.doUnmock("@/lib/mcp/tools");
  });
});
