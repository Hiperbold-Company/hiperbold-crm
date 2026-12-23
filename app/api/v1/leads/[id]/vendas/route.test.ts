import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  clienteDeItens,
  criarBancoDeItens,
  type BancoDeItens,
} from "@/tests/unit/helpers/banco-de-itens-em-memoria";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));

const EU = "11111111-1111-4111-8111-111111111111";
const COLEGA = "11111111-1111-4111-8111-111111111112";
const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA = "33333333-3333-4333-8333-333333333333";
const NEGOCIO = "44444444-4444-4444-8444-444444444444";
const NEGOCIO_DE_FORA = "55555555-5555-4555-8555-555555555555";
const MINHA = "77777777-7777-4777-8777-777777777771";
const DO_COLEGA = "77777777-7777-4777-8777-777777777772";
const DE_FORA = "77777777-7777-4777-8777-777777777773";
const CHAVE = "99999999-9999-4999-8999-999999999999";

let banco: BancoDeItens;

function entrarComo(role: string) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: EU, idioma: "pt-BR" },
    org: { orgId: ORG, role, timezone: "America/Sao_Paulo" },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T02:00:00Z") }); // 21/12 em São Paulo
  const venda = (id: string, organization_id: string, lead_id: string, created_by: string) => ({
    id, organization_id, lead_id, created_by, valor_cents: 500, data: "2026-12-01", observacao: null,
  });
  banco = criarBancoDeItens({
    // A outra empresa fica SEMPRE no contrário: ler a chave dela mudaria o resultado dos casos abaixo.
    organizations: [
      { id: OUTRA, settings: {} },
      { id: ORG, settings: { crm: { registrar_venda: true } } },
    ],
    crm_leads: [
      { id: NEGOCIO, organization_id: ORG, contact_id: null, value_cents: 500 },
      { id: NEGOCIO_DE_FORA, organization_id: OUTRA, contact_id: null, value_cents: 500 },
    ],
    crm_lead_vendas: [
      venda(MINHA, ORG, NEGOCIO, EU),
      venda(DO_COLEGA, ORG, NEGOCIO, COLEGA),
      venda(DE_FORA, OUTRA, NEGOCIO_DE_FORA, EU),
    ],
    crm_lead_activities: [],
  });
  vi.mocked(createClient).mockResolvedValue(clienteDeItens(banco));
  vi.mocked(createAdminClient).mockReturnValue(clienteDeItens(banco));
  entrarComo("agent");
  return () => vi.useRealTimers();
});

const VALIDA = { valor_cents: 18000, data: "2026-12-21", observacao: "  plano anual " };

async function registrar(corpo: unknown, negocio = NEGOCIO, cabecalhos: Record<string, string> = { "idempotency-key": CHAVE }) {
  const { POST } = await import("./route");
  return POST(
    new NextRequest("http://localhost/api/v1/leads/x/vendas", {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json", ...cabecalhos },
    }),
    { params: Promise.resolve({ id: negocio }) },
  );
}

async function excluir(vendaId: string, negocio = NEGOCIO) {
  const { DELETE } = await import("./[vendaId]/route");
  return DELETE(new NextRequest("http://localhost/x", { method: "DELETE" }), {
    params: Promise.resolve({ id: negocio, vendaId }),
  });
}

describe("POST /api/v1/leads/:id/vendas", () => {
  it("grava na organização da sessão, em quem registrou, e audita sem a observação", async () => {
    const res = await registrar({ ...VALIDA, organization_id: OUTRA, created_by: COLEGA });
    expect(res.status).toBe(201);
    expect(banco.inseridos.crm_lead_vendas).toEqual([
      expect.objectContaining({
        organization_id: ORG, lead_id: NEGOCIO, valor_cents: 18000, data: "2026-12-21",
        observacao: "plano anual", created_by: EU,
      }),
    ]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "lead.sale_registered", organizationId: ORG }));
    expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain("plano anual");
    const atividade = banco.inseridos.crm_lead_activities?.[0];
    expect(atividade).toMatchObject({ type: "lead_sale_registered", lead_id: NEGOCIO });
    expect(JSON.stringify(atividade)).not.toMatch(/plano anual|18000/);
    expect(JSON.stringify(await res.json())).not.toContain("plano anual");
  });

  it.each([
    ["valor zero", { ...VALIDA, valor_cents: 0 }],
    ["valor quebrado", { ...VALIDA, valor_cents: 10.5 }],
    ["valor acima do teto", { ...VALIDA, valor_cents: 10_000_000_001 }],
    ["amanhã no fuso da empresa", { ...VALIDA, data: "2026-12-22" }],
    ["data que não existe", { ...VALIDA, data: "2026-02-30" }],
    ["observação longa", { ...VALIDA, observacao: "x".repeat(501) }],
    ["sem corpo", null],
  ])("recusa %s com 422 e não grava", async (_nome, corpo) => {
    expect((await registrar(corpo)).status).toBe(422);
    expect(banco.inseridos.crm_lead_vendas).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it("negócio de outra empresa, ou que a pessoa não enxerga, é 404 e nada é gravado", async () => {
    expect((await registrar(VALIDA, NEGOCIO_DE_FORA)).status).toBe(404);
    expect((await registrar(VALIDA, "nao-e-uuid")).status).toBe(404);
    expect(banco.inseridos.crm_lead_vendas).toBeUndefined();
  });

  it("suporte só leitura é barrado antes de tudo", async () => {
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(new Response(null, { status: 403 }) as never);
    expect((await registrar(VALIDA)).status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("Idempotency-Key que não é UUID é recusada", async () => {
    expect((await registrar(VALIDA, NEGOCIO, { "idempotency-key": "abc" })).status).toBe(422);
  });

  it("sem Idempotency-Key é 400 e nada é gravado", async () => {
    const res = await registrar(VALIDA, NEGOCIO, {});
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("missing_idempotency_key");
    expect(banco.inseridos.crm_lead_vendas).toBeUndefined();
  });

  it("negócio já ganho: a auditoria guarda o valor original que o banco gravou junto, e só dessa vez", async () => {
    const semFechamento = await registrar(VALIDA);
    expect(semFechamento.status).toBe(201);
    expect(vi.mocked(audit).mock.calls[0]![0]!.metadata).not.toHaveProperty("negocio_ja_ganho");

    // O que o gatilho faz: a do fechamento nasce na mesma transação, com o mesmo `created_at`.
    banco.tabelas.crm_lead_vendas!.push({
      id: "f", organization_id: ORG, lead_id: NEGOCIO, valor_cents: 1_000_000, data: "2026-09-30",
      do_fechamento: true, created_at: "2026-10-20T10:00:00Z",
    });
    await registrar(VALIDA, NEGOCIO, { "idempotency-key": CHAVE.replace(/9$/, "8") });
    expect(vi.mocked(audit).mock.calls[1]![0]!.metadata).toMatchObject({
      valor_cents: 18000, negocio_ja_ganho: true, valor_original_cents: 1_000_000, data_do_fechamento: "2026-09-30",
    });
  });

  describe("a resposta do banco se perde", () => {
    /** Grava como o banco, com a unicidade da chave. `perdeResposta`: a linha entra e volta erro de rede. */
    function bancoQueGrava(opcoes: { perdeResposta: boolean; teto?: boolean }) {
      const real = clienteDeItens(banco) as { from: (t: string) => Record<string, (...a: never[]) => unknown> };
      vi.mocked(createAdminClient).mockReturnValue({
        from: (tabela: string) => {
          const q = real.from(tabela);
          if (tabela !== "crm_lead_vendas") return q;
          return Object.assign(q, {
            insert: (linha: Record<string, unknown>) => ({
              select: () => ({
                single: async () => {
                  const linhas = banco.tabelas.crm_lead_vendas!;
                  if (opcoes.teto) return { data: null, error: { code: "PT422", message: "teto" } };
                  const chave = linha.chave_idempotencia;
                  if (chave && linhas.some((l) => l.chave_idempotencia === chave)) {
                    return { data: null, error: { code: "23505", message: "crm_lead_vendas_chave_uidx" } };
                  }
                  const nova = { id: `nova-${linhas.length}`, created_at: "2026-12-21T10:00:00Z", ...linha };
                  linhas.push(nova);
                  return opcoes.perdeResposta ? { data: null, error: { code: "", message: "fetch failed" } } : { data: nova, error: null };
                },
              }),
            }),
          });
        },
      } as never);
    }
    const daChave = () => banco.tabelas.crm_lead_vendas!.filter((v) => v.chave_idempotencia === CHAVE);
    /** Rede fora também na releitura: a primeira tentativa termina em 500, sem rastro nenhum. */
    async function primeiraTentativaPerdida() {
      bancoQueGrava({ perdeResposta: true });
      const comRede = vi.mocked(createAdminClient).getMockImplementation()!;
      let gravou = false;
      vi.mocked(createAdminClient).mockImplementation(() => {
        const cliente = comRede() as unknown as { from: (t: string) => Record<string, unknown> };
        return {
          from: (tabela: string) => {
            const q = cliente.from(tabela);
            if (tabela !== "crm_lead_vendas") return q;
            if (gravou) return Object.assign(q, { maybeSingle: async () => ({ data: null, error: { message: "fetch failed" } }) });
            gravou = true;
            return q;
          },
        } as never;
      });
      expect((await registrar(VALIDA)).status).toBe(500);
      expect(daChave()).toHaveLength(1);
      expect(audit).not.toHaveBeenCalled();
      expect(banco.inseridos.crm_lead_activities).toBeUndefined();
    }

    it("a nova tentativa com a mesma chave devolve a venda gravada e completa auditoria e linha do tempo", async () => {
      await primeiraTentativaPerdida();
      bancoQueGrava({ perdeResposta: false });
      const res = await registrar(VALIDA);
      expect(res.status).toBe(201);
      expect((await res.json()).data).toMatchObject({ id: daChave()[0]!.id, valor_cents: 18000 });
      expect(daChave()).toHaveLength(1);
      expect(audit).toHaveBeenCalledTimes(1);
      expect(banco.inseridos.crm_lead_activities).toHaveLength(1);
    });

    it("na repetição da venda de número 200, o teto não vira recusa", async () => {
      await primeiraTentativaPerdida();
      bancoQueGrava({ perdeResposta: false, teto: true });
      expect((await registrar(VALIDA)).status).toBe(201);
      expect(daChave()).toHaveLength(1);
    });

    it("auditoria e linha do tempo que já existem não se repetem", async () => {
      await primeiraTentativaPerdida();
      const vendaId = daChave()[0]!.id;
      banco.tabelas.crm_lead_activities!.push({ id: "x", organization_id: ORG, lead_id: NEGOCIO, type: "lead_sale_registered", source_id: vendaId });
      (banco.tabelas.api_audit_log ??= []).push({
        id: "y", organization_id: ORG, resource_type: "crm_lead", resource_id: NEGOCIO,
        action: "lead.sale_registered", "metadata->>venda_id": vendaId,
      });
      bancoQueGrava({ perdeResposta: false });
      expect((await registrar(VALIDA)).status).toBe(201);
      expect(audit).not.toHaveBeenCalled();
      expect(banco.inseridos.crm_lead_activities).toBeUndefined();
    });

    it.each([
      ["outro valor", { ...VALIDA, valor_cents: 99 }, NEGOCIO],
      ["outro negócio", VALIDA, "44444444-4444-4444-8444-444444444445"],
      ["outro dia", { ...VALIDA, data: "2026-12-20" }, NEGOCIO],
    ])("a mesma chave com %s é 409, e nunca devolve a venda errada", async (_nome, corpo, negocio) => {
      banco.tabelas.crm_leads!.push({ id: "44444444-4444-4444-8444-444444444445", organization_id: ORG, contact_id: null, value_cents: 1 });
      await primeiraTentativaPerdida();
      // O recibo venceu (a rota o libera no erro); quem segura é a chave gravada na venda.
      bancoQueGrava({ perdeResposta: false });
      const res = await registrar(corpo, negocio);
      expect(res.status).toBe(409);
      expect((await res.json()).error.code).toBe("idempotency_conflict");
      expect(daChave()).toHaveLength(1);
      expect(audit).not.toHaveBeenCalled();
    });
  });

  it("o teto de vendas do banco vira 422, não 500", async () => {
    const real = clienteDeItens(banco) as { from: (t: string) => unknown };
    vi.mocked(createAdminClient).mockReturnValue({
      from: (tabela: string) => tabela !== "crm_lead_vendas" ? real.from(tabela) : ({
        insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "PT422", message: "teto" } }) }) }),
        select: () => (real.from(tabela) as { select: () => unknown }).select(),
      }),
    } as never);
    const res = await registrar(VALIDA);
    expect(res.status).toBe(422);
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("POST com a função opcional 'Registrar venda'", () => {
  const definir = (crm: unknown) => {
    banco.tabelas.organizations = [
      { id: OUTRA, settings: { crm: { registrar_venda: true } } },
      { id: ORG, settings: crm === undefined ? {} : { crm } },
    ];
  };
  /** `quebra`: a leitura da chave única falha só nesta tabela; o resto do banco responde. */
  function leituraQuebrada(quebra: string) {
    const real = clienteDeItens(banco) as { from: (t: string) => Record<string, unknown> };
    vi.mocked(createAdminClient).mockReturnValue({
      from: (tabela: string) =>
        tabela === quebra
          ? Object.assign(real.from(tabela), { maybeSingle: async () => ({ data: null, error: { message: "fetch failed" } }) })
          : real.from(tabela),
    } as never);
  }

  it.each([
    ["ausente", undefined],
    ["false", { registrar_venda: false }],
    ["texto", { registrar_venda: "true" }],
  ])("chave %s: 403 com o caminho para ligar, e nada gravado", async (_nome, crm) => {
    definir(crm);
    const res = await registrar(VALIDA);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatchObject({
      code: "registrar_venda_desligado",
      message: "Registrar venda está desligado nesta empresa. Um administrador liga em Configurações › Recursos opcionais.",
    });
    expect(banco.inseridos.crm_lead_vendas).toBeUndefined();
    expect(banco.inseridos.crm_lead_activities).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it("ligada de novo, a mesma chave recusada antes grava", async () => {
    definir({});
    expect((await registrar(VALIDA)).status).toBe(403);
    definir({ registrar_venda: true });
    expect((await registrar(VALIDA)).status).toBe(201);
    expect(banco.inseridos.crm_lead_vendas).toHaveLength(1);
  });

  it.each([
    ["com o recibo", false],
    ["sem o recibo (vencido ou perdido)", true],
  ])("desligada depois de gravar, a repetição da mesma chave devolve a venda, %s", async (_nome, semRecibo) => {
    const primeira = (await (await registrar(VALIDA)).json()).data;
    definir({ registrar_venda: false });
    if (semRecibo) banco.tabelas.idempotency_keys = [];
    const res = await registrar(VALIDA);
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({ id: primeira.id, valor_cents: 18000 });
    expect(banco.inseridos.crm_lead_vendas).toHaveLength(1);
    // Outra chave é venda nova: continua recusada.
    expect((await registrar(VALIDA, NEGOCIO, { "idempotency-key": CHAVE.replace(/9$/, "8") })).status).toBe(403);
  });

  it.each(["organizations", "crm_lead_vendas"])("falha ao ler %s é 500, nunca 'desligado'", async (tabela) => {
    definir({ registrar_venda: false });
    leituraQuebrada(tabela);
    const res = await registrar(VALIDA);
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal_error");
    expect(banco.inseridos.crm_lead_vendas).toBeUndefined();
  });

  it("desligada, listar e excluir continuam", async () => {
    definir({ registrar_venda: false });
    const { GET } = await import("./route");
    const res = await GET(new NextRequest("http://localhost/x"), { params: Promise.resolve({ id: NEGOCIO }) });
    expect((await res.json()).data).toHaveLength(2);
    expect((await excluir(MINHA)).status).toBe(200);
  });
});

describe("GET /api/v1/leads/:id/vendas", () => {
  it("devolve só as do negócio, na organização da sessão", async () => {
    const { GET } = await import("./route");
    const ler = async (id: string) =>
      (await (await GET(new NextRequest("http://localhost/x"), { params: Promise.resolve({ id }) })).json()).data;
    expect((await ler(NEGOCIO)).map((v: { id: string }) => v.id)).toEqual([MINHA, DO_COLEGA]);
    expect(await ler(NEGOCIO_DE_FORA)).toEqual([]);
  });
});

describe("DELETE /api/v1/leads/:id/vendas/:vendaId", () => {
  const restantes = () => banco.tabelas.crm_lead_vendas!.map((v) => v.id);

  it("quem registrou exclui a própria, com auditoria e linha do tempo", async () => {
    expect((await excluir(MINHA)).status).toBe(200);
    expect(restantes()).toEqual([DO_COLEGA, DE_FORA]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "lead.sale_removed" }));
    expect(banco.inseridos.crm_lead_activities?.[0]).toMatchObject({ type: "lead_sale_removed" });
  });

  it("atendente não exclui a do colega; gerente exclui", async () => {
    expect((await excluir(DO_COLEGA)).status).toBe(403);
    expect(restantes()).toContain(DO_COLEGA);
    entrarComo("manager");
    expect((await excluir(DO_COLEGA)).status).toBe(200);
    expect(restantes()).not.toContain(DO_COLEGA);
  });

  it("o valor do fechamento não se exclui avulso, nem pelo gerente", async () => {
    entrarComo("manager");
    banco.tabelas.crm_lead_vendas!.find((v) => v.id === MINHA)!.do_fechamento = true;
    const res = await excluir(MINHA);
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("venda_do_fechamento");
    expect(restantes()).toContain(MINHA);
  });

  it("venda de outra empresa é 404, até para o admin que a registrou", async () => {
    entrarComo("admin");
    expect((await excluir(DE_FORA, NEGOCIO_DE_FORA)).status).toBe(404);
    expect((await excluir(DE_FORA)).status).toBe(404);
    expect(restantes()).toContain(DE_FORA);
  });
});
