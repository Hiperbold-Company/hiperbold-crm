// @vitest-environment node
/**
 * Janela diária na API: meia janela e fim antes do início são recusados com
 * frase, na criação e na edição. Na edição vale o par final (o enviado com o
 * gravado), e quem não mexe em horário não é recusado por causa dele.
 */
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const CANAL = "55555555-5555-4555-8555-555555555555";
const MEIA = "Preencha as duas horas ou deixe ambas em branco.";
const ORDEM = "A janela precisa terminar depois de começar.";

type Linha = Record<string, unknown>;
const h = vi.hoisted(() => ({
  linha: {} as Record<string, unknown>,
  escritas: [] as Record<string, unknown>[],
  erroNaEscrita: null as null | { code: string; message: string },
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG, role: "manager" } }),
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      let patch: Linha | null = null;
      const resolver = () => {
        if (tabela !== "campaigns") return { data: [], error: null };
        if (patch) {
          h.escritas.push(patch);
          if (h.erroNaEscrita) return { data: [], error: h.erroNaEscrita };
          Object.assign(h.linha, patch);
        }
        return { data: [h.linha], error: null };
      };
      const b: Record<string, unknown> = new Proxy(
        {},
        {
          get(_a, m) {
            if (m === "then") return (ok: (v: unknown) => unknown) => Promise.resolve(resolver()).then(ok);
            if (m === "maybeSingle")
              return async () => {
                const r = resolver();
                return { data: r.data[0] ?? null, error: r.error };
              };
            if (m === "update") return (p: Linha) => ((patch = p), b);
            return () => b;
          },
        },
      );
      return b;
    },
  }),
}));

beforeAll(async () => {
  await import("@/app/api/v1/campaigns/[id]/route");
  await import("@/app/api/v1/campaigns/route");
}, 120_000);

beforeEach(() => {
  h.escritas = [];
  h.erroNaEscrita = null;
  h.linha = {
    id: CAMPANHA,
    organization_id: ORG,
    name: "promo",
    status: "running",
    channel_session_id: CANAL,
    base_legal: "consent",
    lia_ref: null,
    content_version: 1,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    intervalo_segundos: 120,
    intervalo_variacao_segundos: 0,
    message_mode: "text",
    media_storage_path: null,
    split_messages: false,
    velocidade: "gradual",
  };
});

const req = (url: string, method: string, corpo: Linha) =>
  new NextRequest(url, { method, body: JSON.stringify(corpo), headers: { "content-type": "application/json" } });

async function editar(corpo: Linha) {
  const { PATCH } = await import("@/app/api/v1/campaigns/[id]/route");
  return PATCH(req(`http://localhost/api/v1/campaigns/${CAMPANHA}`, "PATCH", corpo), {
    params: Promise.resolve({ id: CAMPANHA }),
  });
}

async function criar(janela: Linha) {
  const { POST } = await import("@/app/api/v1/campaigns/route");
  return POST(
    req("http://localhost/api/v1/campaigns", "POST", {
      name: "promo",
      channel_session_id: CANAL,
      message_body: "Oi",
      base_legal: "consent",
      ...janela,
    }),
  );
}

const mensagem = async (res: Response) => ((await res.json()) as { error: { message: string } }).error.message;

describe("criação", () => {
  it.each([
    [{ janela_inicio_hora: 9 }, MEIA],
    [{ janela_fim_hora: 18 }, MEIA],
    [{ janela_inicio_hora: 9, janela_fim_hora: null }, MEIA],
    [{ janela_inicio_hora: 18, janela_fim_hora: 9 }, ORDEM],
  ])("recusa %o com a frase", async (janela, frase) => {
    const res = await criar(janela);
    expect(res.status).toBe(422);
    expect(await mensagem(res)).toBe(frase);
  });
});

describe("edição", () => {
  it.each([
    ["só o início, nada gravado", {}, { janela_inicio_hora: 9 }, MEIA],
    ["apagar só o fim de uma janela gravada", { janela_inicio_hora: 9, janela_fim_hora: 18 }, { janela_fim_hora: null }, MEIA],
    ["fim antes do início", {}, { janela_inicio_hora: 15, janela_fim_hora: 10 }, ORDEM],
    ["fim igual ao início gravado", { janela_inicio_hora: 9, janela_fim_hora: 18 }, { janela_fim_hora: 9 }, ORDEM],
  ])("recusa: %s", async (_nome, gravado, corpo, frase) => {
    Object.assign(h.linha, gravado);
    const res = await editar(corpo);
    expect(res.status).toBe(422);
    expect(await mensagem(res)).toBe(frase);
    expect(h.escritas).toHaveLength(0);
  });

  it("uma ponta só que fecha o par com a gravada é aceita", async () => {
    Object.assign(h.linha, { janela_inicio_hora: 9, janela_fim_hora: 18 });
    expect((await editar({ janela_fim_hora: 20 })).status).toBe(200);
    expect(h.linha.janela_fim_hora).toBe(20);
    // O par inteiro vai no UPDATE: uma edição simultânea não deixa meia janela.
    expect(h.escritas[0]).toMatchObject({ janela_inicio_hora: 9, janela_fim_hora: 20 });
  });

  it("apagar as duas é aceito", async () => {
    Object.assign(h.linha, { janela_inicio_hora: 9, janela_fim_hora: 18 });
    expect((await editar({ janela_inicio_hora: null, janela_fim_hora: null })).status).toBe(200);
  });

  it("quem não mexe em horário não é recusado, mesmo com meia janela gravada", async () => {
    h.linha.janela_inicio_hora = 9;
    expect((await editar({ teto_diario: 10 })).status).toBe(200);
  });

  it("a recusa do CHECK por corrida vira 422 sem o texto do banco", async () => {
    h.erroNaEscrita = { code: "23514", message: 'violates check constraint "campaigns_janela_check"' };
    const res = await editar({ janela_inicio_hora: 9, janela_fim_hora: 18 });
    expect(res.status).toBe(422);
    expect(await mensagem(res)).toBe(ORDEM);
  });
});

describe("PATCH /api/v1/settings/campanhas", () => {
  it.each([
    [{ janela_inicio_hora: 8, janela_fim_hora: null }, MEIA],
    [{ janela_inicio_hora: null, janela_fim_hora: 18 }, MEIA],
    [{ janela_inicio_hora: 18, janela_fim_hora: 8 }, ORDEM],
  ])("o padrão da organização também só aceita a janela inteira: %j", async (janela, frase) => {
    const { PATCH } = await import("@/app/api/v1/settings/campanhas/route");
    const res = await PATCH(
      new NextRequest("http://x/api/v1/settings/campanhas", { method: "PATCH", body: JSON.stringify(janela) }),
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toBe(frase);
  });
});
