/**
 * A COR DO TIPO na rota de tipos — aceita a posição da paleta, recusa o resto,
 * grava na LINHA e audita.
 *
 * O veredito é o efeito (a linha do banco e o evento de auditoria), nunca "o
 * campo aparece no schema". O dublê aplica os filtros de verdade, para o caso de
 * isolamento medir a rota e não o dublê.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { audit } from "@/lib/audit";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/agenda/consulta", () => ({ listaTiposDeAtendimento: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));

import { createAdminClient } from "@/lib/supabase/admin";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const TIPO = "44444444-4444-4444-8444-444444444444";
const TIPO_DA_OUTRA = "55555555-5555-4555-8555-555555555555";

type Linha = Record<string, unknown> & { id: string; organization_id: string };

function makeAdmin(linhas: Linha[]) {
  const escritas: Array<{ op: string; campos: Record<string, unknown> }> = [];
  function builder() {
    const filtros: Record<string, unknown> = {};
    let op: "insert" | "update" | null = null;
    let campos: Record<string, unknown> = {};
    const resolver = () => {
      escritas.push({ op: op ?? "?", campos });
      if (op === "insert") {
        const nova = { id: "66666666-6666-4666-8666-666666666666", ...campos } as Linha;
        linhas.push(nova);
        return { data: { id: nova.id, slug: String(campos.slug) }, error: null };
      }
      const alvo = linhas.filter((l) => Object.entries(filtros).every(([k, v]) => l[k] === v));
      for (const l of alvo) Object.assign(l, campos);
      return { data: alvo[0] ? { id: alvo[0].id } : null, error: null };
    };
    const api = {
      insert(v: Record<string, unknown>) { op = "insert"; campos = v; return api; },
      update(v: Record<string, unknown>) { op = "update"; campos = v; return api; },
      eq(k: string, v: unknown) { filtros[k] = v; return api; },
      select() { return api; },
      single: async () => resolver(),
      maybeSingle: async () => resolver(),
    };
    return api;
  }
  vi.mocked(createAdminClient).mockReturnValue({
    from: (tabela: string) => {
      expect(tabela).toBe("calendar_event_types");
      return builder();
    },
  } as unknown as ReturnType<typeof createAdminClient>);
  return { escritas };
}

function authOk(): void {
  const user: AuthUser = {
    id: USER,
    email: "manager@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG, organization_name: "Org", role: "manager" }],
  };
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user, org: { orgId: ORG, name: "Org", role: "manager" } });
}

const req = (metodo: "POST" | "PATCH", body: unknown) =>
  new NextRequest("http://localhost/api/v1/agenda/tipos", {
    method: metodo,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

const NOVO = { name: "Retorno", category: "retorno", duration_minutes: 15, location_kind: "in_person" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("cor do tipo — criar", () => {
  it("aceita uma posição da paleta e ela CHEGA à linha, com o audit dizendo qual", async () => {
    authOk();
    const linhas: Linha[] = [];
    makeAdmin(linhas);
    const { POST } = await import("./route");

    const res = await POST(req("POST", { ...NOVO, color_slot: 3 }));

    expect(res.status).toBe(201);
    expect(linhas[0]?.color_slot).toBe(3);
    expect(vi.mocked(audit).mock.calls[0]?.[0]).toMatchObject({
      action: "agenda.tipo_criado",
      metadata: { cor: 3 },
    });
  });

  it.each([0, 9, -1, 2.5, "3", "#ff0000"])(
    "recusa %j com 422 e sem escrever nada",
    async (invalida) => {
      authOk();
      const linhas: Linha[] = [];
      const db = makeAdmin(linhas);
      const { POST } = await import("./route");

      const res = await POST(req("POST", { ...NOVO, color_slot: invalida }));

      expect(res.status).toBe(422);
      expect(db.escritas).toHaveLength(0);
    },
  );

  it("sem a cor, o INSERT nem a menciona: tipo sem cor = sem ponto", async () => {
    authOk();
    const linhas: Linha[] = [];
    const db = makeAdmin(linhas);
    const { POST } = await import("./route");

    const res = await POST(req("POST", NOVO));

    expect(res.status).toBe(201);
    expect(Object.keys(db.escritas[0]?.campos ?? {})).not.toContain("color_slot");
    expect(linhas[0]?.color_slot ?? null).toBeNull();
  });
});

describe("cor do tipo — alterar", () => {
  it("troca a cor e audita o campo alterado", async () => {
    authOk();
    const linhas: Linha[] = [{ id: TIPO, organization_id: ORG, color_slot: 1 }];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO, color_slot: 8 }));

    expect(res.status).toBe(200);
    expect(linhas[0]?.color_slot).toBe(8);
    expect(vi.mocked(audit).mock.calls[0]?.[0]).toMatchObject({
      action: "agenda.tipo_alterado",
      metadata: { campos: ["color_slot"] },
    });
  });

  it("null tira a cor (Sem cor): a linha volta a nulo", async () => {
    authOk();
    const linhas: Linha[] = [{ id: TIPO, organization_id: ORG, color_slot: 5 }];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO, color_slot: null }));

    expect(res.status).toBe(200);
    expect(linhas[0]?.color_slot).toBeNull();
  });

  it("recusa posição fora da paleta e deixa a cor como estava", async () => {
    authOk();
    const linhas: Linha[] = [{ id: TIPO, organization_id: ORG, color_slot: 2 }];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO, color_slot: 9 }));

    expect(res.status).toBe(422);
    expect(db.escritas).toHaveLength(0);
    expect(linhas[0]?.color_slot).toBe(2);
  });

  it("não pinta tipo de OUTRA organização", async () => {
    authOk();
    const linhas: Linha[] = [{ id: TIPO_DA_OUTRA, organization_id: OUTRA_ORG, color_slot: 4 }];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO_DA_OUTRA, color_slot: 1 }));

    expect(res.status).toBe(404);
    expect(linhas[0]?.color_slot).toBe(4);
  });
});
