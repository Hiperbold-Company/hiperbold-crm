/**
 * GET /api/v1/notifications/push/devices — lista só os aparelhos da pessoa da
 * sessão e nunca devolve as chaves de cifra.
 *
 * Roda com: npx vitest run app/api/v1/notifications/push/devices/route.test.ts
 */
import { describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const estado = vi.hoisted(() => ({
  filtros: [] as Array<[string, unknown]>,
  colunas: "",
  erro: null as { code: string; message: string } | null,
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "u-ana", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const linha = {
        id: "1",
        endpoint: "https://fcm.googleapis.com/fcm/send/ana-1",
        user_agent: "Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36",
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T11:00:00Z",
        p256dh: "SEGREDO-P256",
        auth: "SEGREDO-AUTH",
      };
      const q = {
        select: (c: string) => {
          estado.colunas = c;
          return q;
        },
        eq: (c: string, v: unknown) => {
          estado.filtros.push([c, v]);
          return q;
        },
        order: () => q,
        limit: async () => ({ data: estado.erro ? null : [linha], error: estado.erro }),
      };
      return q;
    },
  }),
}));

import { GET } from "./route";

describe("GET /api/v1/notifications/push/devices", () => {
  it("filtra pela organização e pela pessoa da sessão", async () => {
    estado.filtros = [];
    await GET();
    expect(estado.filtros).toEqual([
      ["organization_id", ORG],
      ["user_id", "u-ana"],
    ]);
  });

  it("não pede nem devolve p256dh nem auth", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(estado.colunas).not.toMatch(/p256dh|auth/);
    const texto = JSON.stringify(await res.json());
    expect(texto).not.toMatch(/SEGREDO|p256dh|"auth"/);
    const json = JSON.parse(texto) as { data: { aparelhos: Array<Record<string, unknown>> } };
    expect(Object.keys(json.data.aparelhos[0]!).sort()).toEqual([
      "connected_at",
      "endpoint",
      "id",
      "last_used_at",
      "user_agent",
    ]);
  });

  it("tabela ausente num banco antigo: lista vazia, não 500", async () => {
    estado.erro = { code: "PGRST205", message: "x" };
    const res = await GET();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { aparelhos: unknown[] } }).data.aparelhos).toEqual([]);
    estado.erro = null;
  });
});
