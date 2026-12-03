// @vitest-environment node
/**
 * POST /api/v1/campaigns/[id]/media — sobe a imagem da campanha.
 *
 * Contrato:
 * - papel `manager` (o mesmo da edição da campanha) e `requireSupportWrite` antes do efeito;
 * - a campanha é lida com a organização da SESSÃO (nunca do corpo): campanha de outra
 *   organização é 404, igual a inexistente;
 * - só em rascunho (`ehEditavel`): fora dele, 409 `state_conflict`;
 * - tipo pelos BYTES (JPG/PNG) → senão 415 `unsupported_media_type` com `details.motivo = "tipo"`;
 *   tamanho pelos bytes LIDOS, teto 5 MB → senão 413 `payload_too_large` com `details.motivo = "tamanho"`;
 * - o caminho é gerado no servidor: `{org}/campanhas/{campanha}/{uuid}.{jpg|png}` no bucket
 *   `whatsapp-media`, sem usar o nome que o cliente mandou;
 * - a rota NÃO grava na linha da campanha: quem liga a imagem é o PATCH ao salvar. Assim, sair sem
 *   salvar não perde a imagem que estava antes;
 * - uma entrada de auditoria no sucesso.
 *
 * O falso do banco APLICA os filtros `eq`: uma rota que esqueça o `organization_id` acha a
 * campanha da vizinha aqui, como acharia com o cliente admin em produção.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const DA_VIZINHA = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  campanhas: [] as Record<string, unknown>[],
  uploads: [] as { bucket: string; path: string; bytes: number; contentType?: string }[],
  escritasNaCampanha: 0,
  audit: vi.fn(),
  papelOk: true,
  suporteNega: false,
  rateLimitBarra: false,
  rateLimitBuckets: [] as string[],
}));

vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (bucket: string, limit: number, windowSec: number) => {
    h.rateLimitBuckets.push(bucket);
    return { allowed: !h.rateLimitBarra, count: h.rateLimitBarra ? limit + 1 : 1, limit, window_sec: windowSec };
  },
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: async () =>
    h.suporteNega ? new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }) : null,
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async (papel: string) =>
    h.papelOk && papel === "manager"
      ? { ok: true, user: { id: "u1", support: null, idioma: "pt-BR" }, org: { orgId: ORG, role: "manager" } }
      : {
          ok: false,
          response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 }),
        },
}));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => h.audit(...a) }));
vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const consulta = () => {
      const filtros: [string, unknown][] = [];
      const linhas = () => h.campanhas.filter((l) => filtros.every(([c, v]) => l[c] === v));
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (c: string, v: unknown) => (filtros.push([c, v]), q);
      q.is = () => q;
      q.limit = () => q;
      q.maybeSingle = async () => ({ data: linhas()[0] ?? null, error: null });
      q.single = async () => ({ data: linhas()[0] ?? null, error: linhas()[0] ? null : { message: "0 rows" } });
      q.update = () => (h.escritasNaCampanha++, q);
      q.insert = () => (h.escritasNaCampanha++, q);
      q.upsert = () => (h.escritasNaCampanha++, q);
      q.delete = () => (h.escritasNaCampanha++, q);
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: linhas(), error: null }).then(ok);
      return q;
    };
    return {
      from: () => consulta(),
      storage: {
        from: (bucket: string) => ({
          upload: async (path: string, corpo: ArrayBuffer | Uint8Array | Blob, opcoes?: { contentType?: string }) => {
            const bytes = corpo instanceof Blob ? corpo.size : corpo.byteLength;
            h.uploads.push({ bucket, path, bytes, contentType: opcoes?.contentType });
            return { data: { path }, error: null };
          },
          remove: async () => ({ data: [], error: null }),
        }),
      },
    };
  },
}));

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function arquivo(cabeca: number[], tamanho: number, tipo: string, nome: string): File {
  const bytes = new Uint8Array(tamanho);
  bytes.set(cabeca.slice(0, tamanho));
  return new File([bytes], nome, { type: tipo });
}

/**
 * O multipart serializado de verdade, com o `content-length` que o navegador manda (um
 * `NextRequest` com `FormData` no corpo não traz o cabeçalho, e a rota o exige).
 * `tamanho` devolve o valor declarado; `null` = sem o cabeçalho.
 */
async function post(id: string, file: File | null, tamanho: (n: number) => string | null = (n) => String(n)) {
  const form = new FormData();
  if (file) form.set("file", file);
  const serializado = new Response(form);
  const corpo = new Uint8Array(await serializado.arrayBuffer());
  const headers = new Headers({ "content-type": serializado.headers.get("content-type") ?? "" });
  const declarado = tamanho(corpo.byteLength);
  if (declarado !== null) headers.set("content-length", declarado);
  return new NextRequest(`http://localhost/api/v1/campaigns/${id}/media`, { method: "POST", body: corpo, headers });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function chamar(id: string, file: File | null, tamanho?: (n: number) => string | null) {
  const { POST } = await import("@/app/api/v1/campaigns/[id]/media/route");
  return POST(await post(id, file, tamanho), ctx(id) as never);
}

beforeEach(() => {
  h.campanhas = [
    { id: CAMPANHA, organization_id: ORG, status: "draft", message_mode: "text" },
    { id: DA_VIZINHA, organization_id: OUTRA_ORG, status: "draft", message_mode: "text" },
  ];
  h.uploads = [];
  h.escritasNaCampanha = 0;
  h.audit.mockReset();
  h.papelOk = true;
  h.suporteNega = false;
  h.rateLimitBarra = false;
  h.rateLimitBuckets = [];
});

describe("POST /api/v1/campaigns/[id]/media", () => {
  it("⭐ JPG válido: sobe no caminho gerado no servidor e devolve os dados, sem gravar na campanha", async () => {
    const res = await chamar(CAMPANHA, arquivo(JPEG, 2048, "image/jpeg", "../../../etc/passwd.jpg"));
    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(data.storage_path).toMatch(
      new RegExp(`^${ORG}/campanhas/${CAMPANHA}/[0-9a-f-]{36}\\.jpg$`),
    );
    expect(data).toMatchObject({ mime: "image/jpeg", size_bytes: 2048 });
    expect(h.uploads).toHaveLength(1);
    expect(h.uploads[0]).toMatchObject({ bucket: "whatsapp-media", path: data.storage_path, bytes: 2048 });
    expect(h.uploads[0]!.contentType).toBe("image/jpeg");
    expect(h.escritasNaCampanha).toBe(0);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("PNG válido: extensão .png", async () => {
    const res = await chamar(CAMPANHA, arquivo(PNG, 1024, "image/png", "foto.png"));
    expect(res.status).toBe(201);
    expect((await res.json()).data.storage_path).toMatch(/\.png$/);
  });

  it("⭐ tipo pelos bytes: executável declarado como image/jpeg é 415 com motivo tipo", async () => {
    const res = await chamar(CAMPANHA, arquivo([0x4d, 0x5a, 0x90, 0x00], 1024, "image/jpeg", "foto.jpg"));
    expect(res.status).toBe(415);
    const corpo = await res.json();
    expect(corpo.error.code).toBe("unsupported_media_type");
    expect(corpo.error.details?.motivo).toBe("tipo");
    expect(h.uploads).toHaveLength(0);
  });

  it("⭐ acima de 5 MB é 413 com motivo tamanho, sem subir", async () => {
    const res = await chamar(CAMPANHA, arquivo(JPEG, 5 * 1024 * 1024 + 1, "image/jpeg", "grande.jpg"));
    expect(res.status).toBe(413);
    const corpo = await res.json();
    expect(corpo.error.code).toBe("payload_too_large");
    expect(corpo.error.details?.motivo).toBe("tamanho");
    expect(h.uploads).toHaveLength(0);
  });

  it("exatamente 5 MB passa", async () => {
    const res = await chamar(CAMPANHA, arquivo(JPEG, 5 * 1024 * 1024, "image/jpeg", "limite.jpg"));
    expect(res.status).toBe(201);
  });

  it("⭐ campanha de outra organização: 404, sem subir", async () => {
    const res = await chamar(DA_VIZINHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"));
    expect(res.status).toBe(404);
    expect(h.uploads).toHaveLength(0);
  });

  it("⭐ fora do rascunho: 409 state_conflict, sem subir", async () => {
    for (const status of ["scheduled", "running", "paused", "completed"]) {
      h.campanhas[0]!.status = status;
      const res = await chamar(CAMPANHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"));
      expect(res.status, status).toBe(409);
      expect((await res.json()).error.code).toBe("state_conflict");
    }
    expect(h.uploads).toHaveLength(0);
  });

  it("⭐ sem o papel de manager: 403, sem subir", async () => {
    h.papelOk = false;
    const res = await chamar(CAMPANHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"));
    expect(res.status).toBe(403);
    expect(h.uploads).toHaveLength(0);
  });

  it("suporte em modo leitura: recusado antes do efeito", async () => {
    h.suporteNega = true;
    const res = await chamar(CAMPANHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"));
    expect(res.status).toBe(403);
    expect(h.uploads).toHaveLength(0);
  });

  it("sem arquivo: 400/422, sem subir", async () => {
    const res = await chamar(CAMPANHA, null);
    expect([400, 422]).toContain(res.status);
    expect(h.uploads).toHaveLength(0);
  });

  it("⭐ sem Content-Length ou com lixo nele: 411 antes de ler o corpo, sem subir", async () => {
    for (const declarado of [null, "abc", "-1", "1e9", ""]) {
      const res = await chamar(CAMPANHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"), () => declarado);
      expect(res.status, String(declarado)).toBe(411);
      expect((await res.json()).error.code).toBe("length_required");
    }
    expect(h.uploads).toHaveLength(0);
  });

  it("Content-Length declarado acima do teto: 413 sem ler o corpo", async () => {
    const res = await chamar(CAMPANHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"), () => String(7 * 1024 * 1024));
    expect(res.status).toBe(413);
    expect(h.uploads).toHaveLength(0);
  });

  it("⭐ limite de frequência: 429 com Retry-After e X-RateLimit-*, sem subir", async () => {
    h.rateLimitBarra = true;
    const res = await chamar(CAMPANHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"));
    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe("rate_limited");
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(res.headers.get("X-RateLimit-Limit")).toBeTruthy();
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(h.rateLimitBuckets[0]).toContain("u1");
    expect(h.uploads).toHaveLength(0);
  });

  it("o limite conta por usuário e por organização", async () => {
    const res = await chamar(CAMPANHA, arquivo(JPEG, 1024, "image/jpeg", "foto.jpg"));
    expect(res.status).toBe(201);
    expect(h.rateLimitBuckets).toHaveLength(2);
    expect(h.rateLimitBuckets[0]).toContain("u1");
    expect(h.rateLimitBuckets[1]).toContain(ORG);
  });
});
