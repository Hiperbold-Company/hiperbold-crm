/**
 * GET /api/v1/ai/inbox — `oldest_open_at` (Fase 1e, B8): o aviso ABERTO mais velho
 * da empresa, respeitando a visibilidade de quem pergunta.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { GET } from "./route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/ai/inbox-destino", async (original) => ({
  ...(await original<typeof import("@/lib/ai/inbox-destino")>()),
  resolverDestinosDosAvisos: async (_c: unknown, _o: unknown, _r: unknown, itens: unknown[]) => itens,
}));
vi.mock("@/lib/cobranca/central", () => ({ anexarLinkDePagamento: async (_a: unknown, _o: unknown, _r: unknown, i: unknown[]) => i }));

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA = "99999999-9999-4999-8999-999999999999";
const EU = "11111111-1111-4111-8111-111111111111";
const COLEGA = "33333333-3333-4333-8333-333333333333";

type Aviso = {
  organization_id: string;
  status: string;
  created_at: string;
  severity: string;
  destinatario: string | null;
};
let avisos: Aviso[];
/** Qual das leituras falha: a contagem (`head`) ou o mais antigo (ordem crescente). */
let falha: "contagem" | "mais_antigo" | null;

beforeEach(() => {
  avisos = [];
  falha = null;
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: EU, idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
  // A lista, a contagem e o mais antigo são lidos com a sessão (migration 1316).
  vi.mocked(createAdminClient).mockReturnValue({} as ReturnType<typeof createAdminClient>);
  vi.mocked(createClient).mockResolvedValue({
    from: () => {
      const f: Array<(a: Aviso) => boolean> = [];
      let asc = false;
      let head = false;
      const chain = {
        select: (_c?: string, o?: { head?: boolean }) => ((head = Boolean(o?.head)), chain),
        eq: (c: string, v: unknown) => (f.push((a) => (a as unknown as Record<string, unknown>)[c] === v), chain),
        // O filtro de visibilidade real é `recipient_user_id.is.null,recipient_user_id.eq.<id>`; o falso o
        // reproduz pelo único campo que o teste usa.
        or: () => (f.push((a) => a.destinatario === null || a.destinatario === EU), chain),
        order: (_c: string, o: { ascending: boolean }) => ((asc = o.ascending), chain),
        limit: () => chain,
        then: (resolve: (r: unknown) => unknown) => {
          if ((falha === "contagem" && head) || (falha === "mais_antigo" && asc)) {
            return resolve({ data: null, count: null, error: { message: "tempo esgotado" } });
          }
          const linhas = avisos
            .filter((a) => f.every((p) => p(a)))
            .sort((x, y) => (asc ? 1 : -1) * x.created_at.localeCompare(y.created_at));
          return resolve(head ? { count: linhas.length, error: null } : { data: linhas, error: null });
        },
      };
      return chain;
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
});

const aviso = (o: Partial<Aviso>): Aviso => ({
  organization_id: ORG,
  status: "open",
  created_at: "2026-11-20T10:00:00Z",
  severity: "warn",
  destinatario: null,
  ...o,
});

async function pedir() {
  const res = await GET(new NextRequest("http://localhost/api/v1/ai/inbox"));
  return (await res.json()).data;
}

describe("oldest_open_at", () => {
  it("é o aberto mais velho desta empresa: ignora resolvido, outra empresa e aviso de colega", async () => {
    avisos = [
      aviso({ created_at: "2026-11-25T10:00:00Z" }),
      aviso({ created_at: "2026-11-22T10:00:00Z" }),
      aviso({ created_at: "2026-10-01T10:00:00Z", status: "resolved" }),
      aviso({ created_at: "2026-09-01T10:00:00Z", organization_id: OUTRA }),
      aviso({ created_at: "2026-08-01T10:00:00Z", destinatario: COLEGA }),
    ];
    const d = await pedir();
    expect(d.oldest_open_at).toBe("2026-11-22T10:00:00Z");
  });

  it("sem aviso aberto é nulo", async () => {
    avisos = [aviso({ status: "resolved" })];
    const d = await pedir();
    expect(d.oldest_open_at).toBeNull();
  });
});

describe("leitura que falha", () => {
  it("na contagem ou no mais antigo é erro, nunca 0 em aberto", async () => {
    avisos = [aviso({})];
    for (const qual of ["contagem", "mais_antigo"] as const) {
      falha = qual;
      const res = await GET(new NextRequest("http://localhost/api/v1/ai/inbox"));
      expect(res.status, qual).toBe(500);
    }
  });
});
