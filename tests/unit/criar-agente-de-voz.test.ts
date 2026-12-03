/**
 * CRIAR AGENTE DE VOZ pela aba Telefone (`POST /api/v1/ai/agents` com `channel: "voice"`).
 *
 * A telefonia lê o próprio cadastro (`ai_agents.system_prompt`, `is_active`) e não usa versão, então
 * o agente de voz nasce SÓ em `ai_agents`: desativado, nunca padrão, na organização da sessão. O portão
 * é o mesmo da criação de qualquer agente (papel admin, acompanhamento de suporte antes do efeito) e o
 * teto de agentes do plano vale igual — a trava é do banco (PT402) e a rota a traduz em 402.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
// A voz é função oculta: a aba Telefone (`conexao-telefone`) só aparece em acesso antecipado. Aqui a
// lista é a de verdade (`acessoAntecipado`) trocada por uma controlada pelo teste; `funcaoVisivel`
// continua a real, então o que se mede é a regra "oculta e fora da lista = não vê".
const empresasComAcesso = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("@/lib/hiperbold/acesso-antecipado", async () => {
  const { funcaoOculta } = await import("@/lib/hiperbold/funcoes-ocultas");
  return {
    acessoAntecipado: (_id: string, org: string | null | undefined) => Boolean(org && empresasComAcesso.ids.includes(org)),
    funcaoVisivel: (id: Parameters<typeof funcaoOculta>[0], org: string | null | undefined) =>
      !funcaoOculta(id) || Boolean(org && empresasComAcesso.ids.includes(org)),
  };
});

const ORG = "22222222-2222-4222-8222-222222222222";
const ORG_VIZINHA = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";

let gravados: Record<string, Record<string, unknown>[]>;
/** Erro que o próximo insert devolve (simula a trava do banco). */
let erroDoInsert: Record<string, unknown> | null;

function adminFake() {
  gravados = {};
  return {
    from(tabela: string) {
      const fila = (gravados[tabela] ??= []);
      const cadeia: Record<string, unknown> = {};
      cadeia.insert = (payload: Record<string, unknown>) => {
        fila.push(payload);
        return cadeia;
      };
      cadeia.select = () => cadeia;
      cadeia.eq = () => cadeia;
      cadeia.is = () => cadeia;
      cadeia.maybeSingle = async () => ({ data: null, error: { message: "sem leitura no teste" } });
      cadeia.single = async () => {
        if (erroDoInsert) return { data: null, error: erroDoInsert };
        const payload = fila[fila.length - 1] ?? {};
        return { data: { id: `${tabela}-id`, ...payload }, error: null };
      };
      return cadeia;
    },
    rpc: async () => ({ data: null, error: { message: "sem leitura no teste" } }),
  };
}

function post(corpo: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/ai/agents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

async function rota() {
  return (await import("@/app/api/v1/ai/agents/route")).POST;
}

const VOZ = { name: "Recepção por telefone", channel: "voice" };

beforeEach(() => {
  vi.clearAllMocks();
  erroDoInsert = null;
  empresasComAcesso.ids = [ORG];
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(tetoDeEscritaDoToken).mockResolvedValue(null);
  vi.mocked(resolveAuthDual).mockResolvedValue({
    ok: true,
    organizationId: ORG,
    idioma: "pt-BR",
    role: "admin",
    actor: { type: "user", id: USER },
    apiTokenId: null,
  } as unknown as Awaited<ReturnType<typeof resolveAuthDual>>);
  vi.mocked(createAdminClient).mockReturnValue(adminFake() as never);
});

describe("POST /api/v1/ai/agents — agente de voz", () => {
  it("nasce desativado, sem versão, na organização da sessão, e audita com o canal", async () => {
    const POST = await rota();
    const system_prompt = "Atenda as ligações da recepção com cordialidade.";
    const res = await POST(post({ ...VOZ, system_prompt }));

    expect(res.status, await res.clone().text()).toBe(201);
    expect((await res.json()).data).toMatchObject({ ...VOZ, organization_id: ORG, is_active: false, system_prompt });

    expect(gravados.ai_agents).toHaveLength(1);
    expect(gravados.ai_agents![0]).toMatchObject({
      ...VOZ,
      organization_id: ORG,
      created_by: USER,
      kind: "rag_bot",
      is_active: false,
      is_default: false,
      system_prompt,
    });
    // A telefonia não usa versão: nenhuma linha em ai_agent_versions.
    expect(gravados.ai_agent_versions ?? []).toHaveLength(0);

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai_agent.created",
        organizationId: ORG,
        resourceId: "ai_agents-id",
        metadata: expect.objectContaining({ channel: "voice" }),
      }),
    );
  });

  it.each([
    ["canal desconhecido", { ...VOZ, channel: "outro" }],
    ["campo de agente de mensagens (model)", { ...VOZ, model: "anthropic/claude-sonnet-4-6" }],
    ["organização vinda do corpo", { ...VOZ, organization_id: ORG_VIZINHA }],
    ["ligado de fábrica pelo corpo", { ...VOZ, is_active: true }],
    ["nome curto demais", { ...VOZ, name: " a " }],
  ])("recusa %s antes de gravar", async (_caso, corpo) => {
    const POST = await rota();
    const res = await POST(post(corpo));
    expect(res.status).toBe(422);
    expect(gravados.ai_agents ?? []).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("o teto de agentes do plano vale para o agente de voz (PT402 vira 402)", async () => {
    erroDoInsert = { code: "PT402", details: "agentes_ia", message: "plano" };
    const POST = await rota();
    const res = await POST(post(VOZ));
    expect(res.status).toBe(402);
    expect((await res.json()).error.code).toBe("plano_limite_atingido");
    expect(audit).not.toHaveBeenCalled();
  });

  it("acompanhamento só de leitura recusa antes de qualquer gravação", async () => {
    vi.mocked(requireSupportWrite).mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "support_read_only" } }), { status: 403 }) as never,
    );
    const POST = await rota();
    const res = await POST(post(VOZ));
    expect(res.status).toBe(403);
    expect(gravados.ai_agents ?? []).toHaveLength(0);
  });

  it("pede o papel admin ao portão de autenticação, como a criação de qualquer agente", async () => {
    const POST = await rota();
    await POST(post(VOZ));
    expect(resolveAuthDual).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ role: "admin" }));
  });

  describe("acesso antecipado (a API barra igual à tela)", () => {
    it("empresa sem o acesso antecipado da voz recebe 404 e nada é gravado nem auditado", async () => {
      empresasComAcesso.ids = [];
      const POST = await rota();
      const res = await POST(post(VOZ));
      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe("not_found");
      expect(gravados.ai_agents ?? []).toHaveLength(0);
      expect(audit).not.toHaveBeenCalled();
    });

    it("a organização que decide é a da sessão: acesso só da vizinha não libera", async () => {
      empresasComAcesso.ids = [ORG_VIZINHA];
      const POST = await rota();
      const res = await POST(post(VOZ));
      expect(res.status).toBe(404);
      expect(gravados.ai_agents ?? []).toHaveLength(0);
    });

    it("sem o acesso, a recusa vem antes da validação: corpo inválido também é 404", async () => {
      empresasComAcesso.ids = [];
      const POST = await rota();
      const res = await POST(post({ ...VOZ, name: " a " }));
      expect(res.status).toBe(404);
    });

    it("criar agente que NÃO é de voz não passa pela trava da voz", async () => {
      empresasComAcesso.ids = [];
      const POST = await rota();
      const res = await POST(post({ name: "Atendimento", channel: "outro" }));
      // Sem `channel: "voice"` o corpo segue o caminho de mensagens (aqui recusado por validação) —
      // nunca o 404 da função oculta.
      expect(res.status).not.toBe(404);
    });
  });
});
