/**
 * C20 (1046) — a equipe decide sobre a etiqueta sugerida pela IA. Dublês: sessão,
 * Supabase (sessão e admin) e audit. A trava, a revalidação e a aplicação pela
 * porta comum (`aplicarEtiquetas`, junção atômica no banco) são o código real.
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
  /** O que a junção atômica devolve; `null` = a linha sumiu entre a leitura e a escrita. */
  juncao: { tags: string[]; adicionadas: string[] } | null | "padrao";
  /** Erro ao devolver a sugestão a pendente (23505 = já nasceu outra pendente). */
  erroAoVoltar: { code: string; message: string } | null;
  updates: Array<{ table: string; values: Record<string, unknown>; filtros: Record<string, unknown> }>;
  deletes: Array<{ table: string; filtros: Record<string, unknown> }>;
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
}

function cadeia(estado: Estado, table: string) {
  const filtros: Record<string, unknown> = {};
  let valores: Record<string, unknown> | null = null;
  let apagar = false;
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
    delete: () => {
      apagar = true;
      return c;
    },
    insert: async () => ({ data: null, error: null }),
    maybeSingle: async () => {
      // `organizations` filtra por `id`; as outras tabelas, por `organization_id`.
      if (table === "organizations") return { data: filtros.id === ORG ? { settings: estado.settings } : null, error: null };
      if (filtros.organization_id !== ORG) return { data: null, error: null };
      if (table === "ai_tag_suggestions") return { data: estado.sugestao, error: null };
      if (table === "contacts") return { data: estado.contato, error: null };
      return { data: null, error: null };
    },
    then: (ok: (v: unknown) => unknown) => {
      if (apagar) {
        estado.deletes.push({ table, filtros: { ...filtros } });
        return Promise.resolve({ data: null, error: null }).then(ok);
      }
      if (valores && table === "ai_tag_suggestions" && filtros.status === "pending") {
        return Promise.resolve({ data: estado.travou ? [{ id: ID }] : [], error: null }).then(ok);
      }
      if (valores) estado.updates.push({ table, values: valores, filtros: { ...filtros } });
      if (valores && table === "ai_tag_suggestions" && filtros.status === "accepted") {
        return Promise.resolve({ data: null, error: estado.erroAoVoltar }).then(ok);
      }
      return Promise.resolve({ data: null, error: null }).then(ok);
    },
  };
  return c;
}

function cliente(estado: Estado) {
  return {
    from: (t: string) => cadeia(estado, t),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      estado.rpcs.push({ fn, args });
      if (fn === "fn_contato_adicionar_etiquetas") {
        if (estado.juncao === "padrao") {
          const novas = (args.p_etiquetas as string[]).filter((t) => !(estado.contato?.tags ?? []).includes(t));
          return { data: { tags: [...(estado.contato?.tags ?? []), ...novas], adicionadas: novas }, error: null };
        }
        return { data: estado.juncao, error: null };
      }
      return { data: { total: 0, items: [] }, error: null };
    },
  };
}

function monta(over: Partial<Estado> = {}): Estado {
  const estado: Estado = {
    sugestao: { id: ID, tag: "vip", status: "pending", contact_id: CONTATO, lead_id: null, conversation_id: null, proposed_by_agent_id: null },
    contato: { id: CONTATO, tags: [] },
    settings: { tags: [{ tag: "vip" }] },
    travou: true,
    juncao: "padrao",
    erroAoVoltar: null,
    updates: [],
    deletes: [],
    rpcs: [],
    ...over,
  };
  deps.role.mockResolvedValue({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG, role: "agent" } });
  deps.client.mockResolvedValue(cliente(estado));
  deps.admin.mockReturnValue(cliente(estado));
  return estado;
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/v1/tag-suggestions/:id", () => {
  it("aprovar trava a pendente, aplica a etiqueta pela junção atômica do banco (B1) e audita", async () => {
    const estado = monta({ contato: { id: CONTATO, tags: ["antiga"] } });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(200);
    expect(estado.rpcs).toContainEqual({
      fn: "fn_contato_adicionar_etiquetas",
      args: { p_org: ORG, p_contato: CONTATO, p_etiquetas: ["vip"] },
    });
    // Nada de ler-juntar-gravar a lista inteira: aprovação concorrente não perde etiqueta.
    expect(estado.updates.filter((u) => u.table === "contacts")).toEqual([]);
    expect(await res.json()).toMatchObject({ data: { status: "accepted", tags: ["antiga", "vip"] } });
    expect(deps.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "tag_suggestion.accepted", actorUserId: "u1" }));
  });

  it("recusar grava o motivo SÓ na tabela; o audit não leva o texto livre (B7)", async () => {
    const estado = monta();
    const res = await POST(req({ decision: "dismiss", motivo: "não se aplica" }), ctx);
    expect(res.status).toBe(200);
    expect(estado.updates.filter((u) => u.table === "contacts")).toEqual([]);
    const trava = estado.updates.find((u) => u.table === "ai_tag_suggestions");
    expect(trava?.values).toMatchObject({ status: "dismissed", motivo_recusa: "não se aplica" });
    const chamada = deps.audit.mock.calls.find((c) => (c[0] as { action: string }).action === "tag_suggestion.dismissed");
    expect(chamada).toBeDefined();
    expect(JSON.stringify(chamada?.[0])).not.toContain("não se aplica");
    expect((chamada?.[0] as { metadata: Record<string, unknown> }).metadata).not.toHaveProperty("motivo");
  });

  it("recusar revalida o alvo como aprovar (B2): alvo invisível à sessão é 404 e nada é travado", async () => {
    const estado = monta({ contato: null });
    const res = await POST(req({ decision: "dismiss" }), ctx);
    expect(res.status).toBe(404);
    expect(estado.updates).toEqual([]);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("decidida por um colega antes (a trava não pega linha) responde 409 e não aplica", async () => {
    const estado = monta({ travou: false });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(409);
    expect(estado.rpcs.some((r) => r.fn === "fn_contato_adicionar_etiquetas")).toBe(false);
  });

  it("etiqueta que saiu do vocabulário não é aplicada: 409", async () => {
    const estado = monta({ settings: { tags: [] } });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(409);
    expect(estado.updates).toEqual([]);
  });

  it("aplicação falhou: a sugestão volta a pendente", async () => {
    const estado = monta({ juncao: null });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(409);
    expect(estado.updates).toContainEqual(
      expect.objectContaining({ table: "ai_tag_suggestions", values: { status: "pending", decided_at: null, decided_by_user_id: null } }),
    );
    expect(estado.deletes).toEqual([]);
  });

  it("B4: voltar a pendente bate no 23505 (outra pendente nasceu) → a linha travada é apagada, nunca fica aceita sem etiqueta", async () => {
    const estado = monta({ juncao: null, erroAoVoltar: { code: "23505", message: "dup" } });
    const res = await POST(req({ decision: "accept" }), ctx);
    expect(res.status).toBe(409);
    expect(estado.deletes).toEqual([
      { table: "ai_tag_suggestions", filtros: { id: ID, organization_id: ORG, status: "accepted" } },
    ]);
    // Não vira `dismissed`: isso ligaria a trava de 30 dias sem ninguém ter recusado.
    expect(estado.updates.some((u) => u.values.status === "dismissed")).toBe(false);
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
