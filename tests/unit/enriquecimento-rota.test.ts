/**
 * POST /api/v1/contacts/[id]/enriquecimento — papel, suporte, limites, erros do
 * contrato com a tela, gravação filtrada pela organização da sessão e auditoria.
 *
 * O serviço, as regras e o estado rodam de verdade. Dublês só na fronteira:
 * sessão/papel, banco (falso em memória que COBRA o filtro de organização),
 * Redis do contador, a rede do site e o modelo.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { loadAuthUser } from "@/lib/auth/server";
import { requireRole } from "@/lib/auth/require-role";
import { lerSiteDaEmpresa } from "@/lib/enriquecimento/leitura-do-site";
import type { SiteEnrichment } from "@/lib/prospecting/site-classify";

import { POST } from "@/app/api/v1/contacts/[id]/enriquecimento/route";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const CONTATO = "22222222-2222-4222-8222-222222222222";

type Linha = Record<string, unknown>;
const st = vi.hoisted(() => ({
  contato: null as Record<string, unknown> | null,
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
  contadores: new Map<string, number>(),
  modelo: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/enriquecimento/leitura-do-site", () => ({ lerSiteDaEmpresa: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: () => ({ query: async () => ({ rows: [] }) }),
}));
vi.mock("@/lib/agent-engine/edge/llm/run-model-call", async (original) => ({
  ...(await original<object>()),
  runModelCall: (...args: unknown[]) => st.modelo(...args),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => {
  const chave = (b: string, w: number) => `${b}:${Math.floor(Date.now() / (w * 1000))}`;
  return {
    checkRateLimit: async (b: string, limit: number, w: number) => {
      const k = chave(b, w);
      const n = (st.contadores.get(k) ?? 0) + 1;
      st.contadores.set(k, n);
      return { allowed: n <= limit, count: n, limit, window_sec: w, window_start: Math.floor(Date.now() / (w * 1000)) };
    },
    devolverRateLimit: async (b: string, w: number) => {
      const k = chave(b, w);
      st.contadores.set(k, Math.max(0, (st.contadores.get(k) ?? 0) - 1));
    },
    peekRateLimit: async (b: string, w: number) => st.contadores.get(chave(b, w)) ?? 0,
  };
});

function consulta(linhas: () => Linha[], aoGravar?: (l: Linha) => void) {
  const filtros: Array<[string, unknown]> = [];
  const q: Record<string, unknown> = {};
  for (const n of ["select", "order", "limit", "not"]) q[n] = () => q;
  q.eq = (k: string, v: unknown) => {
    filtros.push([k, v]);
    return q;
  };
  q.maybeSingle = async () => ({
    data: linhas().find((l) => filtros.every(([k, v]) => l[k] === v)) ?? null,
    error: null,
  });
  q.upsert = async (l: Linha) => {
    aoGravar?.(l);
    return { error: null };
  };
  return q;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => consulta(() => (st.contato ? [st.contato] : [])) }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) =>
      consulta(
        () => st.tabelas[tabela] ?? [],
        (l) => {
          const lista = (st.tabelas[tabela] ??= []);
          const i = lista.findIndex((x) => x.organization_id === l.organization_id && x.contact_id === l.contact_id);
          if (i >= 0) lista[i] = l;
          else lista.push(l);
        },
      ),
    rpc: async () => ({ data: null, error: null }),
  }),
}));

const SITE: SiteEnrichment = {
  ver: 1, classe: "site-ok", problemas: [], checklist: { tem: [], falta: [] },
  final_url: "https://acme.com.br/", http_status: 200, tempo_ms: 80, conteudo_resumo: "Título: ACME",
  pagespeed: null, verificado_em: "2026-12-04T12:00:00Z", provisorio: false, tentativas: 0,
};

const req = (corpo?: unknown) =>
  new NextRequest(`http://localhost/api/v1/contacts/${CONTATO}/enriquecimento`, {
    method: "POST",
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
const ctx = (id = CONTATO) => ({ params: Promise.resolve({ id }) });
function papel(role: string) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "33333333-3333-4333-8333-333333333333", idioma: "pt-BR" },
    org: { orgId: ORG, role },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
}

beforeEach(() => {
  vi.clearAllMocks();
  st.contadores.clear();
  st.tabelas = { organizations: [{ id: ORG, settings: {} }] };
  st.contato = {
    id: CONTATO, organization_id: ORG, email: "compras@acme.com.br", custom_fields: {}, city: null, state: null,
    is_anonymized: false, kind: "person",
  };
  vi.mocked(loadAuthUser).mockResolvedValue(null);
  papel("agent");
  vi.mocked(lerSiteDaEmpresa).mockResolvedValue({
    url: "https://acme.com.br/", nome: "ACME", redes: [], telefone: null, resumoBruto: "Título: ACME", site: SITE,
  });
  st.modelo.mockResolvedValue({
    result: { text: '{"descricao":"Fabrica parafusos.","setor":"Indústria","cidade":null}' },
    usage: { inputTokens: 90, outputTokens: 10 },
  });
});

describe("POST enriquecimento", () => {
  it("atendente busca: grava na organização da sessão, audita e devolve o contrato da tela", async () => {
    const r = await POST(req(), ctx());
    const body = await r.json();
    expect(r.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith("agent", expect.objectContaining({ resource: "contacts" }));
    expect(body.data.enrichment).toMatchObject({ fonte: "site", name: "ACME", descricao: "Fabrica parafusos.", parcial: true });
    expect(body.data.enrichment.coletado_em).toEqual(expect.any(String));
    expect(body.data.enriquecimento_status).toMatchObject({
      pode_buscar: false, pode_atualizar: false, tem_chave_provedor: false, parcial: true, limite_org_atingido: false,
    });
    expect(body.data.enriquecimento_status.proxima_busca_em).toEqual(expect.any(String));
    const gravada = st.tabelas.contact_enrichments![0]!;
    expect(gravada).toMatchObject({ organization_id: ORG, contact_id: CONTATO, fonte: "site", custo_tokens: 100, provedor: null });
    // Do contato só sai o domínio, nunca o e-mail inteiro.
    expect(lerSiteDaEmpresa).toHaveBeenCalledWith("acme.com.br", expect.anything());
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "contact.enrichment_collected", organizationId: ORG, resourceId: CONTATO }),
    );
    expect(JSON.stringify(vi.mocked(audit).mock.calls[0]![0].metadata)).not.toContain("compras@");
  });

  it("suporte só leitura é negado antes de tocar banco, rede e auditoria", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue({
      id: "u", is_platform_admin: true,
      support: { organization_id: ORG, status: "active", access_mode: "support_readonly" },
    } as Awaited<ReturnType<typeof loadAuthUser>>);
    expect((await POST(req(), ctx())).status).toBe(403);
    expect(lerSiteDaEmpresa).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("contato de outra organização (ou invisível pela RLS) é 404", async () => {
    st.contato = { ...st.contato!, organization_id: OUTRA_ORG };
    expect((await POST(req(), ctx())).status).toBe(404);
    expect(lerSiteDaEmpresa).not.toHaveBeenCalled();
  });

  it("corpo com campo a mais é 422 (Zod estrito)", async () => {
    expect((await POST(req({ organization_id: OUTRA_ORG }), ctx())).status).toBe(422);
  });

  it("sem e-mail corporativo e sem Empresa: 422 enrichment_sem_dados com o motivo, sem gastar vaga", async () => {
    st.contato = { ...st.contato!, email: "fulano@gmail.com" };
    const r = await POST(req(), ctx());
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatchObject({
      code: "enrichment_sem_dados", details: { motivo: "sem_email_corporativo_nem_empresa" },
    });
    expect(st.contadores.get(`enriquecimento-org:${ORG}:${Math.floor(Date.now() / 86_400_000)}`) ?? 0).toBe(0);
  });

  it("busca dentro dos 7 dias: atendente leva 429 enrichment_limite_contato com proxima_busca_em", async () => {
    await POST(req(), ctx());
    const r = await POST(req({ atualizar: true }), ctx());
    expect(r.status).toBe(429);
    const erro = (await r.json()).error;
    expect(erro.code).toBe("enrichment_limite_contato");
    expect(erro.details.proxima_busca_em).toEqual(expect.any(String));
  });

  it("gerente força o Atualizar antes dos 7 dias", async () => {
    await POST(req(), ctx());
    papel("manager");
    const r = await POST(req({ atualizar: true }), ctx());
    expect(r.status).toBe(200);
    expect(vi.mocked(audit).mock.calls[1]![0].metadata).toMatchObject({ atualizacao: true, forcada: true });
  });

  it("limite do dia da organização: 429 enrichment_limite_org com Retry-After", async () => {
    st.contadores.set(`enriquecimento-org:${ORG}:${Math.floor(Date.now() / 86_400_000)}`, 200);
    const r = await POST(req(), ctx());
    expect(r.status).toBe(429);
    expect((await r.json()).error.code).toBe("enrichment_limite_org");
    expect(Number(r.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(lerSiteDaEmpresa).not.toHaveBeenCalled();
  });

  it("site não abre: 422 nada_encontrado, sem gravar e com a vaga devolvida", async () => {
    vi.mocked(lerSiteDaEmpresa).mockResolvedValue(null);
    const r = await POST(req(), ctx());
    expect(r.status).toBe(422);
    expect((await r.json()).error.details).toEqual({ motivo: "nada_encontrado" });
    expect(st.tabelas.contact_enrichments).toBeUndefined();
    expect(st.contadores.get(`enriquecimento-org:${ORG}:${Math.floor(Date.now() / 86_400_000)}`)).toBe(0);
  });

  it("contato anonimizado não é buscado", async () => {
    st.contato = { ...st.contato!, is_anonymized: true };
    expect((await POST(req(), ctx())).status).toBe(422);
    expect(lerSiteDaEmpresa).not.toHaveBeenCalled();
  });
});
