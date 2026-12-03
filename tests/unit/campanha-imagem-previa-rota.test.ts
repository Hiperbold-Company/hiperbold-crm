// @vitest-environment node
/**
 * GET /api/v1/campaigns/[id]/media — URL assinada (300 s) da miniatura da imagem.
 *
 * - papel `viewer`; a campanha é lida pela organização da SESSÃO (outra org = 404);
 * - com `?path=` (imagem recém-subida, ainda não salva) só aceita caminho desta org E desta
 *   campanha; sem `path`, usa o `media_storage_path` salvo; sem imagem = 404;
 * - leitura: não audita.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const DA_VIZINHA = "44444444-4444-4444-8444-444444444444";
const OUTRA_CAMPANHA = "55555555-5555-4555-8555-555555555555";
const SALVA = `${ORG}/campanhas/${CAMPANHA}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
const NOVA = `${ORG}/campanhas/${CAMPANHA}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.png`;

const h = vi.hoisted(() => ({
  campanhas: [] as Record<string, unknown>[],
  assinados: [] as { bucket: string; path: string; validade: number }[],
  audit: vi.fn(),
  papelOk: true,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async (papel: string) =>
    h.papelOk && papel === "viewer"
      ? { ok: true, user: { id: "u1", support: null, idioma: "pt-BR" }, org: { orgId: ORG, role: "viewer" } }
      : { ok: false, response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 }) },
}));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => h.audit(...a) }));
vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const consulta = () => {
      const filtros: [string, unknown][] = [];
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (c: string, v: unknown) => (filtros.push([c, v]), q);
      q.maybeSingle = async () => ({
        data: h.campanhas.find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null,
        error: null,
      });
      return q;
    };
    return {
      from: () => consulta(),
      storage: {
        from: (bucket: string) => ({
          createSignedUrl: async (path: string, validade: number) => {
            h.assinados.push({ bucket, path, validade });
            return { data: { signedUrl: `https://storage.test/${path}?token=x` }, error: null };
          },
        }),
      },
    };
  },
}));

async function chamar(id: string, path?: string) {
  const { GET } = await import("@/app/api/v1/campaigns/[id]/media/route");
  const qs = path === undefined ? "" : `?path=${encodeURIComponent(path)}`;
  return GET(new NextRequest(`http://localhost/api/v1/campaigns/${id}/media${qs}`), {
    params: Promise.resolve({ id }),
  } as never);
}

beforeEach(() => {
  h.campanhas = [
    { id: CAMPANHA, organization_id: ORG, status: "draft", media_storage_path: SALVA },
    { id: OUTRA_CAMPANHA, organization_id: ORG, status: "draft", media_storage_path: null },
    { id: DA_VIZINHA, organization_id: OUTRA_ORG, status: "draft", media_storage_path: null },
  ];
  h.assinados = [];
  h.audit.mockReset();
  h.papelOk = true;
});

describe("GET /api/v1/campaigns/[id]/media", () => {
  it("⭐ sem path: assina a imagem salva da campanha por 300 s, sem auditar", async () => {
    const res = await chamar(CAMPANHA);
    expect(res.status).toBe(200);
    expect((await res.json()).data.url).toContain(SALVA);
    expect(h.assinados).toEqual([{ bucket: "whatsapp-media", path: SALVA, validade: 300 }]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("⭐ com path desta campanha (recém-subida): assina o path pedido", async () => {
    const res = await chamar(CAMPANHA, NOVA);
    expect(res.status).toBe(200);
    expect(h.assinados[0]!.path).toBe(NOVA);
  });

  it("⭐ campanha de outra organização: 404, sem assinar", async () => {
    const res = await chamar(DA_VIZINHA);
    expect(res.status).toBe(404);
    expect(h.assinados).toHaveLength(0);
  });

  it("⭐ path de outra campanha ou de outra organização: recusado, sem assinar", async () => {
    for (const path of [
      `${ORG}/campanhas/${OUTRA_CAMPANHA}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.jpg`,
      `${OUTRA_ORG}/campanhas/${CAMPANHA}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.jpg`,
      `${ORG}/campanhas/${CAMPANHA}/../outra/x.jpg`,
    ]) {
      const res = await chamar(CAMPANHA, path);
      expect([400, 403], path).toContain(res.status);
    }
    expect(h.assinados).toHaveLength(0);
  });

  it("⭐ sem imagem e sem path: 404", async () => {
    const res = await chamar(OUTRA_CAMPANHA);
    expect(res.status).toBe(404);
    expect(h.assinados).toHaveLength(0);
  });

  it("sem papel: 403", async () => {
    h.papelOk = false;
    expect((await chamar(CAMPANHA)).status).toBe(403);
  });
});
