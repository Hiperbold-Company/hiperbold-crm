/**
 * D-172 item 1: número em COEXISTÊNCIA (o mesmo número no app WhatsApp Business e na Cloud API)
 * nunca passa pelo `POST /{phone_number_id}/register`.
 *
 * A Meta é explícita: no onboarding de usuário do app, "skip the phone number registration step, as
 * the number is already registered". Registrar leva o número inteiro para a API e o tira do app —
 * exatamente o que o Filipe proibiu (regra de 08/10/2026: coexistência obrigatória).
 *
 * Duas fontes dizem "é coexistência", e QUALQUER uma basta para recusar:
 *   1. a marca gravada no canal (`channel_sessions.meta_coexistencia`), posta pelo Cadastro Incorporado
 *      quando o modo coexistência foi pedido;
 *   2. a própria Meta, perguntada na hora: `GET /{phone_number_id}?fields=is_on_biz_app,platform_type`
 *      (onboarding-business-app-users, "Check onboarding status"). Cobre as conexões feitas antes da
 *      marca existir e a conexão manual.
 * Se a pergunta à Meta falha, a rota RECUSA (fecha): registrar por engano não tem volta pelo CRM.
 *
 * O GET do estado do número devolve `coexistencia` para a tela trocar o botão por um aviso. Ali a
 * pergunta é best effort: falhar nela não pode derrubar o cartão do número.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = {
  sessao: {
    id: "s1",
    meta_phone_number_id: "111",
    meta_waba_id: "222",
    meta_token_encrypted: "CIFRADO",
    meta_coexistencia: false,
  } as Record<string, unknown> | null,
  /** O que a Meta responde a `fields=is_on_biz_app,platform_type`. `"falha"` = erro de rede/HTTP. */
  biz: { is_on_biz_app: false, platform_type: "CLOUD_API" } as Record<string, unknown> | "falha",
  statusDoNumero: "PENDING",
};
const audit = vi.fn();
const fetchMock = vi.fn();

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u1", support: null }, org: { orgId: "o1", role: "admin" } }),
}));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => audit(...a) }));
vi.mock("@/lib/ai/skills/db", () => ({
  getSkillsPool: () => ({
    connect: async () => ({
      query: async (sql: string) =>
        /pg_try_advisory_lock/.test(sql) ? { rows: [{ locked: true }] } : { rows: [] },
      release: () => undefined,
    }),
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => "TOKEN-EM-CLARO" }));
vi.mock("@/lib/channels/archived", () => ({
  ARCHIVED_AT: "archived_at",
  queryTolerantToMissingArchived: async (principal: () => Promise<unknown>) => principal(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const cadeia: Record<string, unknown> = {};
    for (const n of ["select", "eq", "is", "order", "limit"]) cadeia[n] = () => cadeia;
    cadeia.maybeSingle = async () => ({ data: estado.sessao, error: null });
    return { from: () => cadeia };
  },
}));

function resposta(status: number, corpo: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => corpo } as Response;
}

/** O dublê do Graph responde por URL: a ordem das chamadas não é contrato. */
function graph(url: string): Response {
  if (/\/register$/.test(url)) return resposta(200, { success: true });
  if (/is_on_biz_app/.test(url)) {
    if (estado.biz === "falha") return resposta(500, { error: { code: 1, message: "boom" } });
    return resposta(200, { id: "111", ...estado.biz });
  }
  return resposta(200, { status: estado.statusDoNumero, code_verification_status: "VERIFIED" });
}

const chamadasDeRegistro = () =>
  fetchMock.mock.calls.filter(([url]) => /\/register$/.test(String(url))).length;

const get = () => new NextRequest("http://localhost/api/v1/channels/official/numero");
const post = (corpo: unknown = {}) =>
  new NextRequest("http://localhost/api/v1/channels/official/registrar", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });

beforeEach(() => {
  estado.sessao = {
    id: "s1",
    meta_phone_number_id: "111",
    meta_waba_id: "222",
    meta_token_encrypted: "CIFRADO",
    meta_coexistencia: false,
  };
  estado.biz = { is_on_biz_app: false, platform_type: "CLOUD_API" };
  estado.statusDoNumero = "PENDING";
  audit.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => graph(String(url)));
  vi.stubGlobal("fetch", fetchMock);
});

describe("POST /api/v1/channels/official/registrar · coexistência", () => {
  it("⭐ canal marcado como coexistência: 409 numero_em_coexistencia e NENHUM POST /register", async () => {
    estado.sessao!.meta_coexistencia = true;
    const { POST } = await import("@/app/api/v1/channels/official/registrar/route");
    const res = await POST(post());
    expect(res.status).toBe(409);
    const corpo = await res.json();
    expect(corpo.error.code).toBe("state_conflict");
    expect(corpo.error.message).toBe("numero_em_coexistencia");
    expect(chamadasDeRegistro()).toBe(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("⭐ sem marca, mas a Meta diz is_on_biz_app=true: recusa igual, sem /register", async () => {
    estado.biz = { is_on_biz_app: true, platform_type: "CLOUD_API" };
    const { POST } = await import("@/app/api/v1/channels/official/registrar/route");
    const res = await POST(post());
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("numero_em_coexistencia");
    expect(chamadasDeRegistro()).toBe(0);
  });

  it("⭐ a pergunta à Meta falha: recusa (fecha), sem /register", async () => {
    estado.biz = "falha";
    const { POST } = await import("@/app/api/v1/channels/official/registrar/route");
    const res = await POST(post());
    expect(res.status).toBe(503);
    expect(chamadasDeRegistro()).toBe(0);
  });

  it("⭐ a Meta responde 200 SEM o campo is_on_biz_app: recusa (fecha), sem /register", async () => {
    estado.biz = { platform_type: "CLOUD_API" };
    const { POST } = await import("@/app/api/v1/channels/official/registrar/route");
    const res = await POST(post());
    expect(res.status).toBe(503);
    expect(chamadasDeRegistro()).toBe(0);
  });

  it("número fora do app (is_on_biz_app=false) e sem marca: registra como antes", async () => {
    const { POST } = await import("@/app/api/v1/channels/official/registrar/route");
    const corpo = await (await POST(post())).json();
    expect(corpo.data.registrado).toBe(true);
    expect(chamadasDeRegistro()).toBe(1);
  });
});

describe("GET /api/v1/channels/official/numero · coexistência", () => {
  it("⭐ marca no canal: coexistencia=true e precisaRegistrar=false (a tela não oferece o botão)", async () => {
    estado.sessao!.meta_coexistencia = true;
    const { GET } = await import("@/app/api/v1/channels/official/numero/route");
    const corpo = await (await GET(get())).json();
    expect(corpo.data).toMatchObject({ disponivel: true, coexistencia: true, precisaRegistrar: false });
  });

  it("a Meta diz is_on_biz_app=true: coexistencia=true", async () => {
    estado.biz = { is_on_biz_app: true, platform_type: "CLOUD_API" };
    const { GET } = await import("@/app/api/v1/channels/official/numero/route");
    const corpo = await (await GET(get())).json();
    expect(corpo.data).toMatchObject({ coexistencia: true, precisaRegistrar: false });
  });

  it("⭐ a pergunta à Meta falha no GET: o cartão continua (best effort), coexistencia=null", async () => {
    estado.biz = "falha";
    const { GET } = await import("@/app/api/v1/channels/official/numero/route");
    const corpo = await (await GET(get())).json();
    expect(corpo.data).toMatchObject({ disponivel: true, status: "PENDING", coexistencia: null });
  });

  it("fora do app: coexistencia=false e o estado segue igual", async () => {
    const { GET } = await import("@/app/api/v1/channels/official/numero/route");
    const corpo = await (await GET(get())).json();
    expect(corpo.data).toMatchObject({ coexistencia: false, precisaRegistrar: true });
  });
});
