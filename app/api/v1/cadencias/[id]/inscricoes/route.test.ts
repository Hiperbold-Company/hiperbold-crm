import type { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ log: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: async () => ({ ok: true, org: { orgId: "00000000-0000-4000-8000-000000000002" }, user: { id: "u", idioma: "pt-BR" } }) }));
vi.mock("@/lib/cadencias/modulo", () => ({ cadenciasLigadas: async () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { error: m.log, warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "order", "limit", "or"]) q[k] = () => q;
  q.then = (resolve: (v: unknown) => void) => resolve({ data: null, error: { message: 'relation "public.email_cadence_enrollments" does not exist', code: "42P01" } });
  return { from: () => q };
} }));

import { GET } from "./route";

describe("B4: erro interno do banco não chega ao cliente", () => {
  it("responde a mensagem genérica e deixa o detalhe só no log", async () => {
    const req = { url: "https://crm.test/api/v1/cadencias/x/inscricoes" } as NextRequest;
    const r = await GET(req, { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000003" }) });
    expect(r.status).toBe(500);
    const corpo = JSON.stringify(await r.json());
    expect(corpo).not.toContain("relation");
    expect(corpo).not.toContain("email_cadence_enrollments");
    expect(m.log).toHaveBeenCalled();
  });
});
