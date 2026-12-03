import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * A CHAVE DE API (integração) CONTINUA SEM TAREFAS.
 *
 * Decisão do dono (02/12/2026): só o agente de IA, no turno de atendimento,
 * cria/lista/conclui tarefas. O fork fechou as tarefas a token de propósito
 * (`tests/unit/tarefas-rota-nao-tem-porta-dos-fundos.test.ts`, e nenhuma rota
 * de tarefa em `lib/auth/public-paths.ts`), e a porta MCP externa seria a
 * janela ao lado dessa porta fechada.
 *
 * A chave aqui é `role:admin` com `mcp:read` e `mcp:write`: se a recusa viesse
 * do papel ou do escopo, este teste mediria um acidente, não a regra. Os
 * handlers são os REAIS; o banco é um espião que não pode ser tocado.
 */
const portaTocada = vi.fn();
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  portaDaAplicacao: () => {
    portaTocada();
    throw new Error("a porta do banco não devia ser aberta pela chave de API");
  },
}));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn(async () => undefined) }));
vi.mock("@/lib/mcp/rate-limit", () => ({ verificarTetoMcp: async () => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/mcp/tools", async () => {
  const t = await vi.importActual<typeof import("@/lib/mcp/tools/tarefas")>("@/lib/mcp/tools/tarefas");
  return {
    allTools: [
      t.crmListTasks,
      t.crmCreateTask,
      t.crmCompleteTask,
      {
        name: "crm_list_tags",
        description: "controle: ferramenta comum do catálogo",
        inputSchema: { termo: z.string().optional() },
        requiresRole: "viewer",
        requiresScope: "mcp:read",
        category: "read",
        handler: async () => ({ tags: [] }),
      },
    ],
  };
});

const { createMcpServer } = await import("@/lib/mcp/server");
const { eSoDoTurnoDoAgente } = await import("@/lib/mcp/tools/catalog");

const TAREFAS = ["crm_list_tasks", "crm_create_task", "crm_complete_task"];

async function clienteDaChave(actor: Parameters<typeof createMcpServer>[0]["actor"]) {
  const server = createMcpServer(
    {
      organizationId: "00000000-0000-4000-8000-000000000001",
      role: "admin",
      actor,
      apiTokenId: "tok",
      scopes: ["mcp:read", "mcp:write"],
    },
    "req-1",
  );
  const [cliente, servidor] = InMemoryTransport.createLinkedPair();
  await server.connect(servidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(cliente);
  return client;
}

describe("tarefas pela porta MCP externa (chave de API)", () => {
  it("o catálogo marca as três como só do turno do agente", () => {
    for (const nome of TAREFAS) expect(eSoDoTurnoDoAgente(nome), nome).toBe(true);
    expect(eSoDoTurnoDoAgente("crm_list_tags")).toBe(false);
  });

  for (const actor of [
    { type: "api_token" as const, id: "tok" },
    { type: "ai_agent" as const, id: "tok", role: "admin" },
  ]) {
    it(`chave ${actor.type} com papel admin não vê nem chama as ferramentas de tarefa`, async () => {
      const client = await clienteDaChave(actor);
      const nomes = (await client.listTools()).tools.map((t) => t.name);
      expect(nomes, "controle: a porta serve as outras ferramentas").toContain("crm_list_tags");
      for (const nome of TAREFAS) expect(nomes).not.toContain(nome);

      for (const nome of TAREFAS) {
        const r = await client
          .callTool({ name: nome, arguments: { title: "x", task_id: "88888888-4444-4222-8111-999999999999" } })
          .catch((e: unknown) => ({ isError: true, erro: String(e) }));
        expect((r as { isError?: boolean }).isError, nome).toBe(true);
      }
      await client.close();
      expect(portaTocada).not.toHaveBeenCalled();
    });
  }
});
