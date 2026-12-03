import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";

import { GET } from "./route";

/**
 * GET /api/v1/admin/lgpd/requests — o nome do TITULAR em cada pedido (E20).
 *
 * Mesma regra de `nomeDoTitular`: titular anonimizado mostra SÓ o rótulo
 * anonimizado, nunca o `name` antigo. O contato é lido em UMA consulta para a
 * página, filtrada por `organization_id` (service role não passa por RLS).
 */

vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ADMIN = "11111111-1111-4111-8111-111111111111";
const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C_ANA = "c1111111-1111-4111-8111-111111111111";
const C_ANON = "c2222222-2222-4222-8222-222222222222";
const C_MESMO_ID_OUTRA_ORG = "c3333333-3333-4333-8333-333333333333";

function pedido(id: string, org: string, contato: string | null) {
  return {
    id,
    organization_id: org,
    request_type: "redact",
    status: "received",
    received_at: "2026-11-20T10:00:00Z",
    due_at: "2026-12-05",
    completed_at: null,
    contact_id: contato,
    external_customer_id: null,
    attempts: 0,
    emergency: false,
    scope: "contact",
    error_message: null,
    organizations: { display_name: "Org", slug: "org" },
  };
}

function dubleAdmin(pedidos: unknown[], contatos: unknown[]) {
  const filtrosDeContatos: Array<[string, unknown[]]> = [];
  const tabelas: string[] = [];
  const montar = (tabela: string) => {
    tabelas.push(tabela);
    const b: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "or", "in", "eq", "gt"]) {
      b[m] = (...args: unknown[]) => {
        if (tabela === "contacts") filtrosDeContatos.push([m, args]);
        return b;
      };
    }
    b.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve({ data: tabela === "contacts" ? contatos : pedidos, error: null }).then(resolve);
    return b;
  };
  return { admin: { from: vi.fn(montar) }, filtrosDeContatos, tabelas };
}

function chamar() {
  return GET(new NextRequest("http://localhost/api/v1/admin/lgpd/requests"));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({ user: { id: ADMIN } } as never);
});

describe("GET /api/v1/admin/lgpd/requests — nome do titular", () => {
  it("recusa quem não é platform admin (403) sem abrir o banco", async () => {
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new Error("nope"));

    const res = await chamar();

    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("devolve o nome do contato; anonimizado mostra só o rótulo anonimizado, nunca o name antigo", async () => {
    const { admin } = dubleAdmin(
      [pedido("p1", ORG_A, C_ANA), pedido("p2", ORG_A, C_ANON), pedido("p3", ORG_A, null)],
      [
        { id: C_ANA, organization_id: ORG_A, name: "Ana Souza", display_name: null, is_anonymized: false },
        {
          id: C_ANON,
          organization_id: ORG_A,
          name: "Nome Antigo Que Sobrou",
          display_name: "Cliente Anonimizado #7",
          is_anonymized: true,
        },
      ],
    );
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await chamar();
    const texto = await res.text();
    const body = JSON.parse(texto) as { data: Array<{ id: string; contact_name: string | null }> };
    const por = (id: string) => body.data.find((r) => r.id === id)!;

    expect(por("p1").contact_name).toBe("Ana Souza");
    expect(por("p2").contact_name).toBe("Cliente Anonimizado #7");
    expect(por("p3").contact_name).toBeNull();
    expect(texto).not.toContain("Nome Antigo Que Sobrou");
  });

  it("uma consulta de contatos para a página, filtrada por organização e por id", async () => {
    const { admin, filtrosDeContatos, tabelas } = dubleAdmin(
      [pedido("p1", ORG_A, C_ANA), pedido("p2", ORG_B, C_MESMO_ID_OUTRA_ORG)],
      [],
    );
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    await chamar();

    expect(tabelas.filter((t) => t === "contacts")).toHaveLength(1);
    expect(filtrosDeContatos).toContainEqual(["in", ["organization_id", [ORG_A, ORG_B]]]);
    expect(filtrosDeContatos).toContainEqual(["in", ["id", [C_ANA, C_MESMO_ID_OUTRA_ORG]]]);
  });

  it("contato de OUTRA organização nunca empresta o nome ao pedido", async () => {
    const { admin } = dubleAdmin(
      [pedido("p1", ORG_A, C_ANA)],
      [{ id: C_ANA, organization_id: ORG_B, name: "Alheio", display_name: null, is_anonymized: false }],
    );
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const body = (await (await chamar()).json()) as { data: Array<{ contact_name: string | null }> };

    expect(body.data[0]!.contact_name).toBeNull();
  });

  it("sem nenhum contato na página, não consulta contatos", async () => {
    const { admin, tabelas } = dubleAdmin([pedido("p1", ORG_A, null)], []);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    await chamar();

    expect(tabelas).not.toContain("contacts");
  });
});
