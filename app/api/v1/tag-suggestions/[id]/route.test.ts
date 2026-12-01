/**
 * C20 (1046) — a equipe decide sobre a etiqueta sugerida pela IA. Dublês: sessão,
 * Supabase (sessão e admin) e audit. A trava, a revalidação e a aplicação pela
 * porta comum (`aplicarEtiquetas`) são o código real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const deps = vi.hoisted(() => ({ role: vi.fn(), client: vi.fn(), admin: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/supabase/server", () => ({ createClient: deps.client }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));

import { POST } from "./route";

const ORG = "22222222-2222-4222-8222-222222222222";
const ID = "88888888-8888-4888-8888-888888888888";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const ctx = { params: Promise.resolve({ id: ID }) };
const req = (body: unknown) =>
  new NextRequest(`http://localhost/api/v1/tag-suggestions/${ID}`, { method: "POST", body: JSON.stringify(body) });

interface Estado {
  sugestao: Record<string, unknown> | null;
  contato: { id: string; tags: string[] } | null;
  settings: Record<string, unknown>;
  /** O que o UPDATE condicional devolve (zero linhas = alguém decidiu antes). */
  travou: boolean;
  updates: Array<{ table: string; values: Record<string, unknown>; filtros: Record<string, unknown> }>;
}

function cadeia(estado: Estado, table: string) {
  const filtros: Record<string, unknown> = {};
  let valores: Record<string, unknown> | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c: any = {
    select: () => {
      if (valores) {
        estado.updates.push({ table, values: valores, filtros: { ...filtros } });
      }
      return c;
    },
    eq: (col: string, val: unknown) => {
      filtros[col] = val;
      return c;
    },
    update: (v: Record<string, unknown>) => {
      valores = v;
      return c;
    },
    insert: async () => ({ data: null, error: null }),
    maybeSingle: async () => {
      // `organizations` filtra por `id`; as outras tabelas, por `organization_id`.
      if (table === "organizations") return { data: filtros.id === ORG ? { settings: estado.settings } : null, error: null };
      if (filtros.organization_id !== ORG) return { data: null, error: null };
      if (table === "ai_tag_suggestions") return { data: estado.sugestao, error: null };
      if (table === "contacts") return { data: estado.contato, error: null };
      if (table === "organizations") return { data: { settings: estado.settings }, error: null };
      return { data: null, error: null };
    },
    then: (ok: (v: unknown) => unknown) => {
      if (valores && table === "ai_tag_suggestions" && filtros.status === "pending") {
        return Promise.resolve({ data: estado.travou ? [{ id: ID }] : [], error: null }).then(ok);
      }
      if (valores) estado.updates.push({ table, values: valores, filtros: { ...filtros } });
      return Promise.resolve({ data: null, error: null }).then(ok);
    },
  };
  return c;
}

function cliente(estado: Estado) {
  return {
    from: (t: string) => cadeia(estado, t),
    rpc: async () => ({ data: { total: 0, items: [] }, error: null }),
  };
}

function monta(over: Partial<Estado> = {}): Estado {
  const estado: Estado = {
    sugestao: { id: ID, tag: "vip", status: "pending", contact_id: CONTATO, lead_id: null, conversation_id: null, proposed_by_agent_id: null },
    contato: { id: CONTATO, tags: [] },
    settings: { tags: [{ tag: "vip" }] },
    travou: true,
    updates: [],
    ...over,
  };
  deps.role.mockResolvedValue({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG, role: "agent" } });
  deps.client.mockResolvedValue(cliente(estado));
  deps.admin.mockReturnValue(cliente(estado));
  return estado;
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/v1/tag-suggestions/:id", () => {
  it("aprovar trava a pendente, aplica a etiqueta no contato e audita", async () => {
    const estado = monta();
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(200);
    expect(estado.updates).toContainEqual({ table: "contacts", values: { tags: ["vip"] }, filtros: { id: CONTATO, organization_id: ORG } });
    expect(deps.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "tag_suggestion.accepted", actorUserId: "u1" }));
  });

  it("recusar grava o motivo, não toca no contato e audita", async () => {
    const estado = monta();
    const res = await POST(req({ decision: "dismiss", motivo: "não se aplica" }), ctx);
    expect(res.status).toBe(200);
    expect(estado.updates.filter((u) => u.table === "contacts")).toEqual([]);
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "tag_suggestion.dismissed", metadata: expect.objectContaining({ motivo: "não se aplica" }) }),
    );
  });

  it("decidida por um colega antes (a trava não pega linha) responde 409 e não aplica", async () => {
    const estado = monta({ travou: false });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(409);
    expect(estado.updates.filter((u) => u.table === "contacts")).toEqual([]);
  });

  it("etiqueta que saiu do vocabulário não é aplicada: 409", async () => {
    const estado = monta({ settings: { tags: [] } });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(409);
    expect(estado.updates).toEqual([]);
  });

  it("sugestão de outra organização (não visível) responde 404", async () => {
    monta({ sugestao: null });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(404);
  });

  it("quem não pode decidir recebe a resposta do portão de papel", async () => {
    monta();
    deps.role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(403);
  });
});
