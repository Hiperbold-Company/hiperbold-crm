/**
 * B2 (auditoria da Leva 3) — GET /api/v1/tag-suggestions só devolve a sugestão
 * cujo alvo a SESSÃO enxerga. A RLS de `ai_tag_suggestions` isola a organização,
 * não o alvo: no `visibility_mode` "só os seus" a RLS do alvo (negócio,
 * conversa, contato) é quem decide, e a rota lê cada alvo pelo client da sessão.
 * Dublês: sessão e Supabase da sessão (que devolve só os alvos "visíveis").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ role: vi.fn(), client: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/supabase/server", () => ({ createClient: deps.client }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => false }));
vi.mock("@/lib/ai/agente-da-linha", () => ({ nomesDosAgentes: vi.fn(async () => new Map()) }));

import { GET } from "./route";

const ORG = "22222222-2222-4222-8222-222222222222";
const MEU = "44444444-4444-4444-8444-444444444444";
const DO_COLEGA = "44444444-4444-4444-8444-555555555555";

interface Mundo {
  pendentes: Array<Record<string, unknown>>;
  /** Negócios que a RLS deixa a sessão ver. */
  negociosVisiveis: Array<{ id: string; title: string }>;
  erroNosNegocios?: { message: string } | null;
}

function linha(id: string, leadId: string, tag: string) {
  return {
    id,
    tag,
    contact_id: null,
    lead_id: leadId,
    conversation_id: null,
    status: "pending",
    proposed_at: "2026-12-01T10:00:00Z",
    decided_at: null,
    decided_by_user_id: null,
    proposed_by_agent_id: null,
  };
}

function sessao(m: Mundo) {
  return {
    from: (table: string) => {
      const filtros: Record<string, unknown> = {};
      let ids: string[] = [];
      let historico = false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c: any = {
        select: () => c,
        eq: (col: string, val: unknown) => {
          filtros[col] = val;
          return c;
        },
        neq: () => {
          historico = true;
          return c;
        },
        order: () => c,
        limit: () => c,
        in: (_col: string, v: string[]) => {
          ids = v;
          return c;
        },
        then: (ok: (v: unknown) => unknown) => {
          if (filtros.organization_id !== ORG) return Promise.resolve({ data: [], error: null }).then(ok);
          if (table === "ai_tag_suggestions")
            return Promise.resolve({ data: historico ? [] : m.pendentes, error: null }).then(ok);
          if (table === "crm_leads") {
            if (m.erroNosNegocios) return Promise.resolve({ data: null, error: m.erroNosNegocios }).then(ok);
            return Promise.resolve({ data: m.negociosVisiveis.filter((n) => ids.includes(n.id)), error: null }).then(ok);
          }
          return Promise.resolve({ data: [], error: null }).then(ok);
        },
      };
      return c;
    },
  };
}

function monta(m: Mundo) {
  deps.role.mockResolvedValue({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG, role: "agent" } });
  deps.client.mockResolvedValue(sessao(m));
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/v1/tag-suggestions — só o que a sessão enxerga (B2)", () => {
  it("a sugestão do negócio do colega (invisível pela RLS do alvo) não sai na lista", async () => {
    monta({
      pendentes: [linha("s1", MEU, "vip"), linha("s2", DO_COLEGA, "quente")],
      negociosVisiveis: [{ id: MEU, title: "Meu negócio" }],
    });
    const res = await GET();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { pending: Array<{ id: string; alvo_rotulo: string | null }> } };
    expect(corpo.data.pending.map((s) => s.id)).toEqual(["s1"]);
    expect(corpo.data.pending[0]?.alvo_rotulo).toBe("Meu negócio");
    expect(JSON.stringify(corpo)).not.toContain(DO_COLEGA);
  });

  it("falha ao ler os alvos fecha a rota (500) em vez de mostrar tudo", async () => {
    monta({
      pendentes: [linha("s1", MEU, "vip")],
      negociosVisiveis: [],
      erroNosNegocios: { message: "boom" },
    });
    const res = await GET();
    expect(res.status).toBe(500);
  });
});
