// @vitest-environment node
/**
 * A voz pelo WhatsApp é função oculta: fora do acesso antecipado a empresa não a
 * LIGA nem chamando `PUT /api/v1/voice/opt-in` direto (404, nada gravado). Desligar
 * continua permitido — a recusa não pode prender quem já ligou.
 *
 * SABOTAGEM: tirar o `funcaoVisivel("voz-whatsapp", …)` da rota deixa o primeiro
 * caso vermelho (a rota segue e chega ao banco).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ vozVisivel: false, bancoTocado: 0 }));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "admin", idioma: "pt-BR" },
    org: { orgId: "11111111-1111-4111-8111-111111111111", role: "admin" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/hiperbold/acesso-antecipado", () => ({ funcaoVisivel: () => mocks.vozVisivel }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/env", () => ({ env: { WACALLS_API_BASE_URL: "", WACALLS_API_TOKEN: "" } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    mocks.bancoTocado += 1;
    throw new Error("o banco não devia ser tocado neste caso");
  },
}));

async function put(corpo: Record<string, unknown>): Promise<Response> {
  const { PUT } = await import("@/app/api/v1/voice/opt-in/route");
  return PUT(
    new Request("http://local/api/v1/voice/opt-in", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }) as never,
  );
}

beforeEach(() => {
  mocks.vozVisivel = false;
  mocks.bancoTocado = 0;
});

describe("PUT /voice/opt-in respeita o acesso antecipado", () => {
  it("fora do acesso antecipado, ligar é 404 e nada é gravado", async () => {
    const r = await put({ enabled: true, riscoAceito: true });
    expect(r.status).toBe(404);
    expect(mocks.bancoTocado).toBe(0);
  });

  it("CONTROLE: em acesso antecipado a rota passa da porta (aqui para no serviço ausente, 503)", async () => {
    mocks.vozVisivel = true;
    const r = await put({ enabled: true, riscoAceito: true });
    expect(r.status).toBe(503);
  });

  it("desligar não é barrado pelo acesso antecipado", async () => {
    // O dublê do banco lança de propósito: o que se mede é que a rota CHEGOU nele.
    const r = await put({ enabled: false }).catch(() => null);
    expect(r?.status).not.toBe(404);
    expect(mocks.bancoTocado).toBeGreaterThan(0);
  });
});
