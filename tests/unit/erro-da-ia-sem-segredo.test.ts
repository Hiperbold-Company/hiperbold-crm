/**
 * O texto do erro da IA que fica guardado sai sem chave de acesso, nas portas que gravavam o texto cru.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { montarTracoDoTurno } from "@/lib/agent-engine/agent/traco-do-turno";
import { logInvocation } from "@/lib/ai/log-invocation";
import { finalizeRun } from "@/lib/ai/runtime/finalize";
import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const CHAVE = "sk-proj-abcdefghijklmnop1234567890";
const ERRO = `401 invalid key: Bearer ${CHAVE} recusada`;
const ORG = "22222222-2222-4222-8222-222222222222";

let gravados: Array<Record<string, unknown>>;

beforeEach(() => {
  gravados = [];
  const cadeia: Record<string, unknown> = {};
  cadeia.eq = () => cadeia;
  cadeia.then = (aceita: (r: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(aceita);
  const grava = (linha: Record<string, unknown>) => (gravados.push(linha), cadeia);
  vi.mocked(createAdminClient).mockReturnValue({
    from: () => ({ insert: grava, update: grava }),
    rpc: async () => ({ data: null, error: null }),
  } as unknown as ReturnType<typeof createAdminClient>);
});

function conferir(texto: unknown): void {
  expect(texto).toEqual(expect.stringContaining("401 invalid key"));
  expect(texto).not.toEqual(expect.stringContaining("abcdefghijklmnop"));
}

describe("erro da IA guardado sem segredo", () => {
  it("execução do agente", async () => {
    await finalizeRun({ runId: "r", organizationId: ORG, status: "failed", errorMessage: ERRO });
    conferir(gravados.find((l) => "error_message" in l)?.error_message);
  });

  it("chamada de IA registrada direto", async () => {
    await registrarChamadaDeIa(createAdminClient(), {
      organization_id: ORG, purpose: "visao_de_imagem", model: "x/y", input_tokens: 0, output_tokens: 0,
      cost_cents: null, latency_ms: 1, erro: { message: ERRO },
    });
    conferir(gravados[0]?.error_message);
  });

  it("chamada de IA registrada pelo log de invocação", async () => {
    logInvocation({
      organization_id: ORG, agent_id: null, invocation_kind: "summary", model: "x/y", prompt_tokens: 0,
      completion_tokens: 0, cost_cents: null, latency_ms: 1, error_payload: { message: ERRO },
    } as unknown as Parameters<typeof logInvocation>[0]);
    await vi.waitFor(() => expect(gravados).toHaveLength(1));
    conferir(gravados[0]?.error_message);
  });

  it("traço do turno", () => {
    const traco = montarTracoDoTurno({
      organizationId: ORG, jobId: null, previewRunId: null, conversationId: null, contactId: null, agentId: null,
      agentVersionId: null, isDryRun: true, status: "failed", abortReason: null, errorCode: "x", errorMessage: ERRO,
      provider: null, model: null, messagesSent: 0, historicoMensagens: null, knowledgeSourceIds: [], ferramentas: [],
    });
    conferir(traco.error_message);
  });
});
