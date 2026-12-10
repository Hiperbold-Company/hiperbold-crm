/**
 * A rota da chave "Criar negócio no funil" por conexão.
 * O banco é falso mas honesto: grava os filtros do update, e a prova de que o
 * tenant vem da sessão (e não do corpo) é o filtro `organization_id` gravado.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

import { GET, PATCH } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const CANAL = "22222222-2222-4222-8222-222222222222";

let linhas: Array<{ id: string; organization_id: string; cria_negocio: boolean; archived_at: string | null }>;
let filtros: Array<[string, unknown]>;
let updates: Array<Record<string, unknown>>;

function clienteFalso() {
  filtros = [];
  return {
    from() {
      let payload: Record<string, unknown> | null = null;
      const c: Record<string, unknown> = {
        select: () => c,
        update: (p: Record<string, unknown>) => {
          payload = p;
          return c;
        },
        eq: (col: string, val: unknown) => {
          filtros.push([col, val]);
          return c;
        },
        is: (col: string, val: unknown) => {
          filtros.push([col, val]);
          return c;
        },
        maybeSingle: async () => ({ data: casando()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => {
          const alvos = casando();
          if (payload) {
            updates.push(payload);
            for (const l of alvos) Object.assign(l, payload);
          }
          return Promise.resolve({ data: alvos.map((l) => ({ id: l.id })), error: null }).then(ok, ko);
        },
      };
      const casando = () =>
        linhas.filter((l) =>
          filtros.every(([col, val]) => (l as unknown as Record<string, unknown>)[col] === val),
        );
      return c;
    },
  };
}

const ctx = (id = CANAL) => ({ params: Promise.resolve({ id }) });
const patch = (corpo: unknown, id = CANAL) =>
  PATCH(
    new NextRequest(`http://localhost/api/v1/channel-sessions/${id}/cria-negocio`, {
      method: "PATCH",
      body: JSON.stringify(corpo),
    }),
    ctx(id),
  );
const get = (id = CANAL) =>
  GET(new NextRequest(`http://localhost/api/v1/channel-sessions/${id}/cria-negocio`), ctx(id));

beforeEach(() => {
  vi.clearAllMocks();
  linhas = [{ id: CANAL, organization_id: ORG, cria_negocio: true, archived_at: null }];
  updates = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "99999999-9999-4999-8999-999999999999" },
    org: { orgId: ORG, role: "admin" },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockImplementation(() => clienteFalso() as never);
});

describe("…/channel-sessions/[id]/cria-negocio", () => {
  it("GET devolve o valor gravado", async () => {
    linhas[0]!.cria_negocio = false;
    const r = await get();
    expect(r.status).toBe(200);
    expect((await r.json()).data).toEqual({ cria_negocio: false });
  });

  it("PATCH false grava e audita", async () => {
    const r = await patch({ cria_negocio: false });
    expect(r.status).toBe(200);
    expect(linhas[0]!.cria_negocio).toBe(false);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.lead_creation_changed",
        organizationId: ORG,
        resourceId: CANAL,
        metadata: { cria_negocio: false },
      }),
    );
  });

  it.each([[{ cria_negocio: "nao" }], [{ cria_negocio: false, organization_id: OUTRA_ORG }], [{}], [null]])(
    "corpo inválido ou com campo extra → 422 (%j)",
    async (corpo) => {
      const r = await patch(corpo);
      expect(r.status).toBe(422);
      expect(updates).toHaveLength(0);
      expect(audit).not.toHaveBeenCalled();
    },
  );

  it("id que não é uuid → 422", async () => {
    expect((await patch({ cria_negocio: false }, "abc")).status).toBe(422);
    expect((await get("abc")).status).toBe(422);
  });

  it("0 linhas (outra organização ou arquivada) → 404 e sem auditoria", async () => {
    linhas[0]!.organization_id = OUTRA_ORG;
    const r = await patch({ cria_negocio: false });
    expect(r.status).toBe(404);
    expect(linhas[0]!.cria_negocio).toBe(true);
    expect(audit).not.toHaveBeenCalled();
  });

  it("não-admin: devolve a resposta do requireRole e não toca no banco", async () => {
    const negado = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: negado } as Awaited<ReturnType<typeof requireRole>>);
    expect((await patch({ cria_negocio: false })).status).toBe(403);
    expect((await get()).status).toBe(403);
    expect(updates).toHaveLength(0);
  });

  it("o update filtra a organização da sessão e a conexão da URL", async () => {
    await patch({ cria_negocio: false });
    expect(filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["id", CANAL],
        ["archived_at", null],
      ]),
    );
  });
});
