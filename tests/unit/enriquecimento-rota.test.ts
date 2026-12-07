/**
 * POST /api/v1/contacts/[id]/enriquecimento — papel, suporte, limites, erros do
 * contrato com a tela, gravação filtrada pela organização da sessão e auditoria.
 *
 * O serviço, as regras, o estado e a trava do contato (em memória) rodam de verdade.
 * Dublês só na fronteira: sessão/papel, banco (falso em memória que COBRA o filtro de
 * organização e imita a gravação condicional da `fn_contact_enrichment_gravar`, cuja
 * condição real é provada no invariante), Redis do contador, a rede do site, o
 * provedor de busca e o modelo.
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
  exigeCredencial: true,
  provedor: {
    startSearch: vi.fn(),
    readSearch: vi.fn(),
    readResults: vi.fn(),
  },
  rpcErro: null as { message: string } | null,
}));

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/enriquecimento/leitura-do-site", () => ({ lerSiteDaEmpresa: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: () => ({ query: async () => ({ rows: [] }) }),
}));
vi.mock("@/lib/prospecting/provedor", async (original) => ({
  ...(await original<object>()),
  provedorDaOrganizacao: async () => st.provedor,
  provedorExigeCredencialDaOrganizacao: async () => st.exigeCredencial,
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
    // A gravação condicional: só grava com o contato presente na organização e não anonimizado;
    // `nenhum` só carimba a tentativa quando já há dado.
    rpc: async (nome: string, a: Record<string, unknown>) => {
      if (nome !== "fn_contact_enrichment_gravar") return { data: null, error: null };
      if (st.rpcErro) return { data: null, error: st.rpcErro };
      const c = st.contato;
      if (!c || c.id !== a.p_contact_id || c.organization_id !== a.p_organization_id || c.is_anonymized) {
        return { data: null, error: null };
      }
      const agora = new Date().toISOString();
      const lista = (st.tabelas.contact_enrichments ??= []);
      const i = lista.findIndex((x) => x.organization_id === a.p_organization_id && x.contact_id === a.p_contact_id);
      if (a.p_fonte === "nenhum" && i >= 0) {
        lista[i] = { ...lista[i], tentativa_em: agora };
      } else {
        const linha = {
          organization_id: a.p_organization_id, contact_id: a.p_contact_id, fonte: a.p_fonte,
          dados: a.p_fonte === "nenhum" ? {} : a.p_dados, coletado_em: agora, tentativa_em: agora,
          custo_tokens: a.p_custo_tokens, provedor: a.p_provedor,
        };
        if (i >= 0) lista[i] = linha;
        else lista.push(linha);
      }
      return { data: agora, error: null };
    },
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
  st.exigeCredencial = true;
  st.rpcErro = null;
  st.provedor.startSearch.mockResolvedValue({ id: "run-1", status: "SUCCEEDED", defaultDatasetId: "ds-1" });
  st.provedor.readSearch.mockResolvedValue({ id: "run-1", status: "SUCCEEDED", defaultDatasetId: "ds-1" });
  st.provedor.readResults.mockResolvedValue([]);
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

  it("limite da hora: 429 enrichment_limite_hora com os segundos restantes no corpo e no Retry-After", async () => {
    st.contadores.set(`enriquecimento-org-hora:${ORG}:${Math.floor(Date.now() / 3_600_000)}`, 100_000);
    const r = await POST(req(), ctx());
    expect(r.status).toBe(429);
    const erro = (await r.json()).error;
    expect(erro.code).toBe("enrichment_limite_hora");
    expect(erro.details.retry_after_segundos).toBeGreaterThan(0);
    expect(erro.details.retry_after_segundos).toBeLessThanOrEqual(3_600);
    expect(Number(r.headers.get("Retry-After"))).toBe(erro.details.retry_after_segundos);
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

const vagasUsadas = () => st.contadores.get(`enriquecimento-org:${ORG}:${Math.floor(Date.now() / 86_400_000)}`) ?? 0;
/** Contato sem e-mail corporativo, só com o campo Empresa, e provedor sem chave da organização. */
function soPelaEmpresa() {
  st.contato = { ...st.contato!, email: "fulano@gmail.com", custom_fields: { empresa: "ACME" } };
  st.exigeCredencial = false;
}
const acaoAuditada = (n: number) => vi.mocked(audit).mock.calls[n]?.[0];

describe("auditoria 04/12 — MÉDIA 1: a vaga só volta quando nada pago rodou", () => {
  it("provedor chamado e nada encontrado: 422, a vaga FICA e os 7 dias armam (linha `nenhum`)", async () => {
    soPelaEmpresa();
    const r = await POST(req(), ctx());
    expect(r.status).toBe(422);
    expect((await r.json()).error.details).toEqual({ motivo: "nada_encontrado" });
    expect(st.provedor.startSearch).toHaveBeenCalledTimes(1);
    expect(vagasUsadas()).toBe(1);
    expect(st.tabelas.contact_enrichments).toEqual([
      expect.objectContaining({ organization_id: ORG, contact_id: CONTATO, fonte: "nenhum", dados: {} }),
    ]);
    expect(acaoAuditada(0)).toMatchObject({
      action: "contact.enrichment_failed",
      organizationId: ORG,
      metadata: { motivo: "nada_encontrado", provedor_chamado: true, modelo_chamado: false, vaga_devolvida: false },
    });

    // O intervalo vale para a tentativa sem resultado: a segunda busca não chega ao provedor.
    const segunda = await POST(req(), ctx());
    expect(segunda.status).toBe(429);
    const erro = (await segunda.json()).error;
    expect(erro.code).toBe("enrichment_limite_contato");
    expect(erro.details.proxima_busca_em).toEqual(expect.any(String));
    expect(st.provedor.startSearch).toHaveBeenCalledTimes(1);
  });

  it("provedor cai DEPOIS de começar a busca paga: 502, a vaga fica e a tentativa é registrada", async () => {
    soPelaEmpresa();
    st.provedor.startSearch.mockResolvedValue({ id: "run-1", status: "RUNNING" });
    st.provedor.readSearch.mockRejectedValue(new Error("provedor fora"));
    const r = await POST(req(), ctx());
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe("enrichment_falhou");
    expect(vagasUsadas()).toBe(1);
    expect(st.tabelas.contact_enrichments?.[0]).toMatchObject({ fonte: "nenhum" });
    expect(acaoAuditada(0)).toMatchObject({
      action: "contact.enrichment_failed",
      metadata: { motivo: "falha_na_busca", provedor_chamado: true },
    });
  });

  it("modelo cobrado e a gravação falha: 500 e a vaga NÃO volta", async () => {
    st.rpcErro = { message: "banco fora" };
    const r = await POST(req(), ctx());
    expect(r.status).toBe(500);
    expect(st.modelo).toHaveBeenCalledTimes(1);
    expect(vagasUsadas()).toBe(1);
    expect(acaoAuditada(0)).toMatchObject({
      action: "contact.enrichment_failed",
      metadata: { motivo: "erro_ao_gravar", modelo_chamado: true, custo_tokens: 100 },
    });
  });

  it("CONTROLE: só o site, que não abre (nada pago): a vaga volta e o contato segue livre", async () => {
    vi.mocked(lerSiteDaEmpresa).mockResolvedValue(null);
    expect((await POST(req(), ctx())).status).toBe(422);
    expect(vagasUsadas()).toBe(0);
    expect(st.tabelas.contact_enrichments).toBeUndefined();
    expect(acaoAuditada(0)).toMatchObject({ action: "contact.enrichment_failed", metadata: { vaga_devolvida: true } });
    // Sem gasto, nada arma o intervalo: a próxima busca roda.
    expect((await POST(req(), ctx())).status).toBe(422);
    expect(lerSiteDaEmpresa).toHaveBeenCalledTimes(2);
  });
});

describe("auditoria 04/12 — BAIXA 2: trava real contra o clique duplo", () => {
  it("o segundo clique durante a busca leva 409; terminada a busca, a trava é solta", async () => {
    let terminar: (v: Awaited<ReturnType<typeof lerSiteDaEmpresa>>) => void = () => undefined;
    vi.mocked(lerSiteDaEmpresa).mockImplementationOnce(
      () => new Promise((resolve) => (terminar = resolve)),
    );
    const primeiro = POST(req(), ctx());
    await vi.waitFor(() => expect(lerSiteDaEmpresa).toHaveBeenCalledTimes(1));

    const segundo = await POST(req(), ctx());
    expect(segundo.status).toBe(409);
    expect((await segundo.json()).error.code).toBe("enrichment_em_andamento");

    terminar({
      url: "https://acme.com.br/", nome: "ACME", redes: [], telefone: null, resumoBruto: "Título: ACME", site: SITE,
    });
    expect((await primeiro).status).toBe(200);
    // Trava solta: o pedido seguinte passa da trava e é barrado pelos 7 dias, não pelo 409.
    papel("manager");
    expect((await POST(req({ atualizar: true }), ctx())).status).toBe(200);
  });
});

describe("auditoria 04/12 — BAIXA 3: anonimização no meio da busca", () => {
  it("contato anonimizado enquanto a busca rodava: nada é gravado, 422 contato_anonimizado", async () => {
    vi.mocked(lerSiteDaEmpresa).mockImplementationOnce(async () => {
      st.contato = { ...st.contato!, is_anonymized: true };
      return { url: "https://acme.com.br/", nome: "ACME", redes: [], telefone: null, resumoBruto: "Título: ACME", site: SITE };
    });
    const r = await POST(req(), ctx());
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatchObject({ code: "enrichment_sem_dados", details: { motivo: "contato_anonimizado" } });
    expect(st.tabelas.contact_enrichments).toBeUndefined();
    expect(acaoAuditada(0)).toMatchObject({ action: "contact.enrichment_failed", metadata: { motivo: "contato_anonimizado" } });
    expect(vi.mocked(audit).mock.calls.some(([a]) => a.action === "contact.enrichment_collected")).toBe(false);
  });
});
