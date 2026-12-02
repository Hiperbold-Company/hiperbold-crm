/**
 * PRÉVIA DAS VOZES DA LIGAÇÃO — o mesmo molde de segurança da prévia do
 * ElevenLabs, medido pela rota de verdade: `requireRole` e
 * `requireSupportWrite` rodam reais, com a sessão dublada na camada de baixo
 * (`@/lib/auth/server` e o papel efetivo do banco).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ORG_DA_SESSAO = "11111111-1111-4111-8111-111111111111";
const ORG_DO_CORPO = "99999999-9999-4999-8999-999999999999";

const deps = vi.hoisted(() => ({
  usuario: null as Record<string, unknown> | null,
  papel: "manager" as string,
  rateLimit: vi.fn(),
  resolveOrgLlmConfig: vi.fn(),
  aplicarOrcamento: vi.fn(),
  sintetizar: vi.fn(),
  registrarCustoDeVoz: vi.fn(),
  pool: { tag: "pool" },
  admin: { tag: "admin" },
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => deps.usuario,
  mfaEmDivida: async () => false,
  mfaEmDividaEstrita: async () => false,
  orgAtivaSemPortao: async () => ({ orgId: ORG_DA_SESSAO, name: "Org", role: deps.papel, org_status: "active" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: async () => ({ data: deps.papel, error: null }) }),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: deps.rateLimit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => deps.admin }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => deps.pool }));
vi.mock("@/lib/agent-engine/env", () => ({ loadEnv: () => ({}) }));
vi.mock("@/lib/instalacao/comportamento", () => ({ chaveDeOrcamentoDaInstalacao: (piso: string) => piso }));
vi.mock("@/lib/agent-engine/edge/llm/credentials", () => ({
  resolveOrgLlmConfig: deps.resolveOrgLlmConfig,
  LlmNotConfiguredError: class LlmNotConfiguredError extends Error {},
}));
vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({
  aplicarOrcamento: deps.aplicarOrcamento,
  llmEdgeConfigFromEnv: () => ({ budgetEnforcement: "on" }),
  LlmBudgetExceededError: class LlmBudgetExceededError extends Error {},
}));
vi.mock("@/lib/agent-engine/edge/crm/send-voice", () => ({ registrarCustoDeVoz: deps.registrarCustoDeVoz }));
vi.mock("@/lib/ai/voz/sintetizar-openai", () => ({
  MODELO_DA_PREVIA_OPENAI: "gpt-4o-mini-tts",
  sintetizarVozOpenAi: deps.sintetizar,
}));

import { POST } from "./route";
import { LlmBudgetExceededError } from "@/lib/agent-engine/edge/llm/run-model-call";
import { LlmNotConfiguredError } from "@/lib/agent-engine/edge/llm/credentials";

function req(corpo: unknown = { voice: "marin" }) {
  return new NextRequest("http://localhost/api/v1/ai/voz/preview-realtime", {
    method: "POST",
    body: JSON.stringify(corpo),
  });
}

async function codigo(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

function nadaFoiAoProvedor() {
  expect(deps.sintetizar).not.toHaveBeenCalled();
  expect(deps.registrarCustoDeVoz).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  deps.usuario = { id: "user-1", idioma: "pt-BR", organizations: [], is_platform_admin: false, support: null };
  deps.papel = "manager";
  deps.rateLimit.mockResolvedValue({ allowed: true });
  deps.resolveOrgLlmConfig.mockResolvedValue({
    provider: "openai",
    apiKey: "sk-da-org",
    origemDaChave: "credencial_da_organizacao",
    orcamento: { modo: "bloquear", tetoCents: 100 },
    orcamentoIndisponivelPorque: null,
  });
  deps.aplicarOrcamento.mockResolvedValue(undefined);
  deps.sintetizar.mockResolvedValue({ audio: Buffer.from("mp3"), mimeType: "audio/mpeg", caracteres: 60 });
});

describe("POST /api/v1/ai/voz/preview-realtime", () => {
  it("sem sessão: 401", async () => {
    deps.usuario = null;
    const res = await POST(req());
    expect(res.status).toBe(401);
    nadaFoiAoProvedor();
  });

  it("papel abaixo de manager: 403", async () => {
    deps.papel = "agent";
    const res = await POST(req());
    expect(res.status).toBe(403);
    nadaFoiAoProvedor();
  });

  it("acompanhamento de suporte só-leitura: recusado antes de tudo", async () => {
    deps.usuario = {
      ...deps.usuario,
      support: { status: "active", access_mode: "read", organization_id: ORG_DA_SESSAO },
    };
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/somente leitura/);
    expect(deps.rateLimit).not.toHaveBeenCalled();
    nadaFoiAoProvedor();
  });

  it("voz fora da lista ou campo extra: 422, sem gastar o balde", async () => {
    for (const corpo of [{ voice: "nova" }, { voice: "Marin" }, { voice: "marin", texto: "qualquer coisa" }, {}]) {
      const res = await POST(req(corpo));
      expect(res.status, JSON.stringify(corpo)).toBe(422);
      expect(await codigo(res)).toBe("invalid_body");
    }
    expect(deps.rateLimit).not.toHaveBeenCalled();
    nadaFoiAoProvedor();
  });

  it("limite de ritmo: 429 com Retry-After, no MESMO balde da prévia do ElevenLabs", async () => {
    deps.rateLimit.mockResolvedValue({ allowed: false });
    const res = await POST(req());
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(deps.rateLimit).toHaveBeenCalledWith(`voz-preview:${ORG_DA_SESSAO}`, 10, 60);
    nadaFoiAoProvedor();
  });

  it("orçamento estourado: 402, sem chamar o provedor", async () => {
    deps.aplicarOrcamento.mockRejectedValue(new LlmBudgetExceededError());
    const res = await POST(req());
    expect(res.status).toBe(402);
    expect(await codigo(res)).toBe("budget_exceeded");
    nadaFoiAoProvedor();
  });

  it("organização sem OpenAI: 422 credential_required", async () => {
    deps.resolveOrgLlmConfig.mockRejectedValue(new LlmNotConfiguredError());
    const res = await POST(req());
    expect(res.status).toBe(422);
    expect(await codigo(res)).toBe("credential_required");
    expect(deps.aplicarOrcamento).not.toHaveBeenCalled();
    nadaFoiAoProvedor();
  });

  it("só a chave da instalação (OpenRouter): 422, a chave errada nunca vai à OpenAI", async () => {
    deps.resolveOrgLlmConfig.mockResolvedValue({
      provider: "openrouter",
      apiKey: "sk-or-da-instalacao",
      origemDaChave: "chave_da_instalacao",
      orcamento: null,
      orcamentoIndisponivelPorque: null,
    });
    const res = await POST(req());
    expect(res.status).toBe(422);
    expect(await codigo(res)).toBe("credential_required");
    expect(deps.aplicarOrcamento).not.toHaveBeenCalled();
    nadaFoiAoProvedor();
  });

  it("sucesso: credencial da organização da SESSÃO, orçamento antes, custo depois, áudio inline", async () => {
    const res = await POST(req({ voice: "cedar" }));

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { audioBase64: string; mimeType: string } };
    expect(corpo.data).toEqual({ audioBase64: Buffer.from("mp3").toString("base64"), mimeType: "audio/mpeg" });

    expect(deps.resolveOrgLlmConfig).toHaveBeenCalledWith(deps.pool, expect.anything(), ORG_DA_SESSAO, {
      provider: "openai",
    });
    expect(deps.aplicarOrcamento).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_DA_SESSAO,
        purpose: "sintese_de_voz",
        provider: "openai",
        model: "gpt-4o-mini-tts",
      }),
    );
    expect(deps.aplicarOrcamento.mock.invocationCallOrder[0]).toBeLessThan(
      deps.sintetizar.mock.invocationCallOrder[0]!,
    );
    const pedido = deps.sintetizar.mock.calls[0]![0] as { apiKey: string; voz: string; texto: string };
    expect(pedido.apiKey).toBe("sk-da-org");
    expect(pedido.voz).toBe("cedar");
    expect(pedido.texto.length).toBeGreaterThan(0);
    expect(pedido.texto.length).toBeLessThanOrEqual(280);
    expect(deps.registrarCustoDeVoz).toHaveBeenCalledWith({
      supabase: deps.admin,
      organizationId: ORG_DA_SESSAO,
      jobId: null,
      caracteres: 60,
      modelId: "gpt-4o-mini-tts",
      provider: "openai",
    });
  });

  it("organization_id no corpo é recusado, nunca usado", async () => {
    const res = await POST(req({ voice: "marin", organization_id: ORG_DO_CORPO }));
    expect(res.status).toBe(422);
    expect(deps.resolveOrgLlmConfig).not.toHaveBeenCalled();
  });

  it("recusa do provedor: 502 sem custo e sem a chave na resposta", async () => {
    deps.sintetizar.mockRejectedValue(new Error("synthesis_500"));
    const res = await POST(req());
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("sk-da-org");
    expect(deps.registrarCustoDeVoz).not.toHaveBeenCalled();
  });
});
