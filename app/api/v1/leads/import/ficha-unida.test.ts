// @vitest-environment node
/**
 * O telefone que ficou numa ficha UNIDA leva o negócio para a ficha que ficou.
 * O dublê de `contacts` aplica os filtros de verdade (`eq`, `is`, `not`, `in`).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createLeadHandler } from "@/app/api/v1/leads/_handler";

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    org: { orgId: "org-1", role: "agent" },
    user: { id: "user-1", idioma: "pt-BR" },
  })),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/billing/assinatura/recusa-de-escrita", () => ({
  recusarEscritaEmModoLeitura: vi.fn(async () => null),
}));
vi.mock("@/lib/billing/planos/bloqueio-vale", () => ({ bloqueioValeParaOrganizacao: vi.fn(async () => false) }));
vi.mock("@/lib/permissoes/servidor", () => ({
  exigirPermissao: vi.fn(async () => ({
    ok: true,
    org: { orgId: "org-1", role: "agent" },
    user: { id: "user-1", idioma: "pt-BR" },
  })),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => {
  // Só o modo de visibilidade da empresa é lido por aqui: o padrão, sem a regra do "Só os seus".
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { settings: {} }, error: null }) };
  return { createAdminClient: vi.fn(() => ({ from: () => q })) };
});
vi.mock("@/app/api/v1/leads/_handler", () => ({ createLeadHandler: vi.fn(async () => ({ id: "lead" })) }));

type Linha = Record<string, unknown>;
const fichas: Linha[] = [];
const inseridas: Linha[] = [];

function consulta(tabela: string) {
  const filtros: Array<(l: Linha) => boolean> = [];
  const linhas = () => (tabela === "contacts" ? fichas : []).filter((l) => filtros.every((f) => f(l)));
  const q = {
    select: () => q,
    order: () => q,
    limit: () => q,
    eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
    is: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
    not: (c: string, _op: string, v: unknown) => (filtros.push((l) => l[c] !== v), q),
    in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
    insert: (l: Linha) => (inseridas.push(l), q),
    single: async () => ({ data: { id: "nova" }, error: null }),
    maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
    then: (ok: (v: unknown) => void) => ok({ data: linhas(), error: null }),
  };
  return q;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ from: consulta })) }));

const ficha = (id: string, telefone: string | null, unidaEm: string | null, org = "org-1"): Linha => ({
  id,
  organization_id: org,
  phone_number: telefone,
  is_merged_into: unidaEm,
});

async function importar() {
  const form = new FormData();
  form.append("file", new File(["nome,telefone\nMaria,11999998888\n"], "leads.csv", { type: "text/csv" }));
  form.append("pipeline_id", "funil");
  form.append("stage_id", "etapa");
  const { POST } = await import("./route");
  const res = await POST(new NextRequest("http://localhost/api/v1/leads/import", { method: "POST", body: form }));
  expect(res.status).toBe(200);
  return vi.mocked(createLeadHandler).mock.calls[0]![2].contact_id;
}

beforeEach(() => {
  vi.clearAllMocks();
  fichas.length = 0;
  inseridas.length = 0;
});

describe("importação de negócios e fichas unidas", () => {
  it("segue a cadeia até a ficha que ficou, sem criar contato", async () => {
    fichas.push(
      ficha("a", "+5511999998888", "b"),
      ficha("b", null, "c"),
      ficha("c", "+5511911112222", null),
    );
    expect(await importar()).toBe("c");
    expect(inseridas).toHaveLength(0);
  });

  it("ficha viva com o número ganha da unida", async () => {
    fichas.push(ficha("a", "+5511999998888", "b"), ficha("b", null, null), ficha("viva", "+5511999998888", null));
    expect(await importar()).toBe("viva");
  });

  it("ficha unida de outra organização não conta", async () => {
    fichas.push(ficha("a", "+5511999998888", "b", "org-2"), ficha("b", null, null, "org-2"));
    expect(await importar()).toBe("nova");
    expect(inseridas).toHaveLength(1);
  });
});
