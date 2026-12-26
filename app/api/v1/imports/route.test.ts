// @vitest-environment node
//
// Multipart real (File/FormData) precisa do realm do Node, como em
// `app/api/v1/prospecting/importar/route.test.ts`.
/** Importar planilha de empresas: o motivo da recusa sai no idioma de quem importa. */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    org: { orgId: "99999999-9999-4999-8999-999999999999" },
    user: { id: "user-1", idioma: "en" },
  })),
}));
vi.mock("@/lib/crm-b2b/route-helpers", async () => ({
  ...(await vi.importActual<typeof import("@/lib/crm-b2b/route-helpers")>("@/lib/crm-b2b/route-helpers")),
  seModuloB2bDesligado: vi.fn(async () => null),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));

import { POST } from "./route";

describe("POST /api/v1/imports", () => {
  it("CSV com aspas abertas: 422 com o motivo em inglês", async () => {
    const form = new FormData();
    form.set("file", new File(['empresa;cnpj\n"Padaria;11'], "empresas.csv"));
    const res = await POST(new NextRequest("http://localhost/api/v1/imports", { method: "POST", body: form }));
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { message: string } };
    expect(corpo.error.message).toBe(
      "The CSV ended with an unclosed quote. Close the field's quotes and try again.",
    );
  });
});
