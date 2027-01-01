import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Excluir organização" pelo painel de tenants (`/admin/tenants`): a ação `excluirAgora` aceita o SLUG no lugar do
 * nome e, nesse caminho, só exclui tenant SUSPENSO. Programar/cancelar seguem as da tela de Exclusões. A leitura
 * `situacaoDaExclusaoDaOrganizacao` entrega a data que a regra existente sugere (suspensão + dias de guarda).
 */
type Org = { display_name: string; slug: string; status: string; suspended_at: string | null };
let org: Org | null;
let programacao: { origem: string; estado: string; excluir_em: string } | null;
let diasConfigurados = "";
/** Hiperbold: o contrato da régua de cobrança própria (`billing_contracts`); `null` = sem contrato. */
let contrato: {
  status: string;
  cycle: string;
  current_period_end: string;
  billing_plans: null;
  bloqueio_a_partir_de?: string | null;
} | null;
const PERIODO = { cycle: "mensal", current_period_end: "2026-11-01T03:00:00.000Z", billing_plans: null };
const excluir = vi.fn();
const rpcs: string[] = [];
let respostas: Record<string, unknown> = {};
let erroDaRpc: { message: string } | null = null;
const argumentos: Record<string, unknown>[] = [];

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const auditar = vi.fn(async (_a: unknown) => undefined);
vi.mock("@/lib/audit", () => ({ audit: (a: unknown) => auditar(a) }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: async () => false }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: async () => ({ user: { id: "admin-1" }, platformAdmin: { scope: "full" } }),
}));
vi.mock("@/lib/http/ip-do-cliente", () => ({ ipDoCliente: () => null }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/instalacao/config", () => ({
  valorDaInstalacao: async () => ({ valor: diasConfigurados, fonte: "env" }),
}));
vi.mock("@/lib/retencao/exclusao-de-organizacao/rodada", () => ({ excluirOrganizacao: (...a: unknown[]) => excluir(...a) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            tabela === "organizations"
              ? { data: org, error: null }
              : tabela === "billing_contracts"
                ? { data: contrato, error: null }
                : tabela === "billing_settings"
                  ? { data: { modo: "avisar" }, error: null }
                  : { data: programacao, error: null },
        }),
      }),
    }),
    rpc: async (nome: string, args: Record<string, unknown>) => {
      rpcs.push(nome);
      argumentos.push(args);
      if (erroDaRpc) return { data: null, error: erroDaRpc };
      return { data: respostas[nome] ?? null, error: null };
    },
  }),
}));

import { cancelarExclusao, excluirAgora, programarExclusao, situacaoDaExclusaoDaOrganizacao } from "@/app/actions/admin/exclusoes";

const ORG = "11111111-2222-4333-8444-555555555555";
const DIA = 86_400_000;

beforeEach(() => {
  excluir.mockReset();
  excluir.mockResolvedValue({ ok: true, resumo: {} });
  programacao = null;
  contrato = null;
  rpcs.length = 0;
  respostas = {};
  erroDaRpc = null;
  argumentos.length = 0;
  auditar.mockClear();
  diasConfigurados = "";
  org = { display_name: "Acme Ltda", slug: "acme-ltda", status: "suspended", suspended_at: new Date().toISOString() };
});

describe("excluirAgora pelo slug (painel de tenants)", () => {
  it("tenant ATIVO: recusa e não executa, mesmo com o slug certo", async () => {
    org = { ...org!, status: "active", suspended_at: null };
    const r = await excluirAgora({ organizationId: ORG, slugDigitado: "acme-ltda", confirmar: true });
    expect(r).toEqual({ ok: false, error: "Suspenda a organização antes de excluir." });
    expect(excluir).not.toHaveBeenCalled();
  });

  it("slug diferente (caixa, espaço, nome no lugar do slug): recusa e não executa", async () => {
    for (const slug of ["ACME-LTDA", "acme-ltda ", "Acme Ltda", "acme"]) {
      const r = await excluirAgora({ organizationId: ORG, slugDigitado: slug, confirmar: true });
      expect(r.ok, slug).toBe(false);
    }
    expect(excluir).not.toHaveBeenCalled();
  });

  it("suspenso + slug exato: executa a exclusão forçada", async () => {
    const r = await excluirAgora({ organizationId: ORG, slugDigitado: "acme-ltda", confirmar: true });
    expect(r).toEqual({ ok: true });
    expect(excluir).toHaveBeenCalledWith(expect.anything(), ORG, "admin-1", { forcar: true });
  });

  // Hiperbold: no meio da régua de cobrança própria a exclusão manual é recusada; no fim dela, liberada.
  it.each(["atrasada", "suspensa"])("contrato %s (régua em curso): recusa com a mensagem e não executa", async (status) => {
    contrato = { status, ...PERIODO };
    const r = await excluirAgora({ organizationId: ORG, slugDigitado: "acme-ltda", confirmar: true });
    expect(r).toEqual({
      ok: false,
      error: "Esta empresa está na régua de cobrança; a exclusão só é liberada quando a régua termina.",
    });
    expect(excluir).not.toHaveBeenCalled();
  });

  it("régua em curso também recusa pela tela de Exclusões (nome digitado)", async () => {
    contrato = { status: "suspensa", ...PERIODO };
    const r = await excluirAgora({ organizationId: ORG, nomeDigitado: "Acme Ltda", confirmar: true });
    expect(r.ok).toBe(false);
    expect(excluir).not.toHaveBeenCalled();
  });

  it("contrato cancelado (a régua terminou): executa", async () => {
    contrato = { status: "cancelada", ...PERIODO };
    const r = await excluirAgora({ organizationId: ORG, slugDigitado: "acme-ltda", confirmar: true });
    expect(r).toEqual({ ok: true });
    expect(excluir).toHaveBeenCalled();
  });

  it("sem nome nem slug, ou com os dois: dados inválidos", async () => {
    expect((await excluirAgora({ organizationId: ORG, confirmar: true })).ok).toBe(false);
    expect(
      (await excluirAgora({ organizationId: ORG, nomeDigitado: "Acme Ltda", slugDigitado: "acme-ltda", confirmar: true })).ok,
    ).toBe(false);
    expect(excluir).not.toHaveBeenCalled();
  });
});

// Hiperbold: programar à mão também respeita a régua de cobrança própria, no servidor.
describe("programarExclusao e a régua de cobrança", () => {
  const amanha = () => new Date(Date.now() + 2 * DIA).toISOString().slice(0, 10);

  it.each(["atrasada", "suspensa"])("contrato %s (régua em curso): recusa e não programa", async (status) => {
    contrato = { status, ...PERIODO };
    const r = await programarExclusao({ organizationId: ORG, data: amanha() });
    expect(r).toEqual({
      ok: false,
      error: "Esta empresa está na régua de cobrança; a exclusão só é liberada quando a régua termina.",
    });
    expect(rpcs).not.toContain("fn_exclusao_programar");
  });

  it("contrato cancelado (a régua terminou): programa", async () => {
    contrato = { status: "cancelada", ...PERIODO };
    const r = await programarExclusao({ organizationId: ORG, data: amanha() });
    expect(r).toMatchObject({ ok: true, adiadaPeloPrazo: false });
    expect(rpcs).toContain("fn_exclusao_programar");
  });

  it("prazo extra: devolve e audita a data que o banco gravou, não a pedida", async () => {
    contrato = { status: "cancelada", ...PERIODO };
    respostas.fn_exclusao_programar = { excluir_em: "2099-03-04T02:59:59+00:00" };
    const r = await programarExclusao({ organizationId: ORG, data: amanha() });
    expect(r).toEqual({ ok: true, excluirEm: "2099-03-04T02:59:59.000Z", adiadaPeloPrazo: true });
    expect(auditar).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ excluir_em: "2099-03-04T02:59:59.000Z" }) }),
    );
  });
});

describe("cancelarExclusao", () => {
  it("exclusão já começada: diz que não cancelou e não audita cancelamento", async () => {
    respostas.fn_exclusao_cancelar = "em_execucao";
    expect(await cancelarExclusao({ organizationId: ORG })).toEqual({
      ok: false,
      error: "A exclusão desta empresa já começou e não pode mais ser cancelada.",
    });
    expect(auditar).not.toHaveBeenCalled();
  });

  it("cancelada de verdade: audita", async () => {
    respostas.fn_exclusao_cancelar = "cancelada";
    expect(await cancelarExclusao({ organizationId: ORG })).toEqual({ ok: true });
    expect(auditar).toHaveBeenCalledWith(expect.objectContaining({ action: "org.deletion_cancelled" }));
  });
});

describe("situacaoDaExclusaoDaOrganizacao", () => {
  const dia = (d: Date) => d.toISOString().slice(0, 10);

  it("sugere suspensão + 90 dias (o padrão) quando a instalação não configurou nada", async () => {
    const suspensaEm = new Date(Date.now() - 10 * DIA);
    org = { ...org!, suspended_at: suspensaEm.toISOString() };
    const r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.diasDeGuarda).toBe(90);
    // O dia civil é o de São Paulo: aceita a diferença de um dia contra o UTC.
    const esperado = new Date(suspensaEm.getTime() + 90 * DIA);
    expect([dia(new Date(esperado.getTime() - DIA)), dia(esperado)]).toContain(r.dataPadrao);
    expect(r.programada).toBeNull();
  });

  it("prazo extra depois da suspensão: os 90 dias contam do fim do prazo", async () => {
    org = { ...org!, suspended_at: "2027-01-01T12:00:00.000Z" };
    contrato = { status: "suspensa", ...PERIODO, bloqueio_a_partir_de: "2099-02-01T02:59:59.000Z" }; // 31/01 23:59:59 em SP
    const r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok && r.dataPadrao).toBe("2099-05-01");
    expect(r).toMatchObject({ contaDoPrazoExtra: true, primeiraDataPeloPrazo: "2099-03-03" });
  });

  it("prazo já vencido antes da suspensão, ou contrato ativo: vale a suspensão", async () => {
    org = { ...org!, suspended_at: "2099-01-01T12:00:00.000Z" };
    contrato = { status: "cancelada", ...PERIODO, bloqueio_a_partir_de: "2098-12-01T12:00:00.000Z" };
    let r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok && r.dataPadrao).toBe("2099-04-01");
    expect(r).toMatchObject({ contaDoPrazoExtra: false });
    contrato = { status: "ativa", ...PERIODO, bloqueio_a_partir_de: "2099-06-01T12:00:00.000Z" };
    r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok && r.dataPadrao).toBe("2099-04-01");
    expect(r).toMatchObject({ contaDoPrazoExtra: false });
  });

  it("respeita os dias de guarda configurados na instalação", async () => {
    diasConfigurados = "120";
    const r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok && r.diasDeGuarda).toBe(120);
  });

  it("suspensa há muito tempo: a data sugerida nunca é anterior a amanhã", async () => {
    org = { ...org!, suspended_at: new Date(Date.now() - 400 * DIA).toISOString() };
    const r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dataPadrao > dia(new Date(Date.now() - DIA))).toBe(true);
    expect(r.dataPadrao >= dia(new Date())).toBe(true);
  });

  it("devolve a exclusão programada; a cancelada não conta", async () => {
    programacao = { origem: "manual", estado: "programada", excluir_em: "2027-02-10T05:00:00.000Z" };
    let r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok && r.programada).toEqual({ excluirEm: "2027-02-10T05:00:00.000Z", origem: "manual" });
    programacao = { origem: "automatica", estado: "cancelada", excluir_em: "2027-02-10T05:00:00.000Z" };
    r = await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG });
    expect(r.ok && r.programada).toBeNull();
  });
});

describe("programarExclusao com a assinatura valendo (migration 1325)", () => {
  const amanha = () => new Date(Date.now() + 40 * DIA).toISOString().slice(0, 10);

  it("pagou entre abrir e confirmar: o banco recusa, a ação diz o que mudou e nada se audita", async () => {
    contrato = { status: "ativa", ...PERIODO };
    erroDaRpc = { message: "exclusao_assinatura_valendo" };
    const r = await programarExclusao({ organizationId: ORG, data: amanha() });
    expect(r).toMatchObject({ ok: false, assinatura: "ativa" });
    expect(argumentos.at(-1)).toMatchObject({ p_confirmar_assinatura_valendo: false });
    expect(auditar).not.toHaveBeenCalled();
  });

  it("com a confirmação, manda o parâmetro ao banco e a auditoria registra", async () => {
    contrato = { status: "ativa", ...PERIODO };
    expect((await programarExclusao({ organizationId: ORG, data: amanha(), confirmarAssinaturaValendo: true, assinaturaVista: "ativa" })).ok).toBe(true);
    expect(argumentos.at(-1)).toMatchObject({ p_confirmar_assinatura_valendo: true });
    expect(auditar).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ assinatura_valendo: true }) }));
  });

  it("a assinatura terminou entre abrir e confirmar: recusa sem chamar o banco", async () => {
    contrato = { status: "cancelada", ...PERIODO };
    const r = await programarExclusao({ organizationId: ORG, data: amanha(), confirmarAssinaturaValendo: true, assinaturaVista: "ativa" });
    expect(r).toMatchObject({ ok: false, assinatura: "terminada" });
    expect(rpcs).not.toContain("fn_exclusao_programar");
  });

  it.each(["atrasada", undefined] as const)("viu %s e a assinatura está em dia: recusa, devolve a situação de agora e não chama o banco", async (vista) => {
    contrato = { status: "ativa", ...PERIODO };
    const r = await programarExclusao({
      organizationId: ORG,
      data: amanha(),
      confirmarAssinaturaValendo: true,
      ...(vista ? { assinaturaVista: vista } : {}),
    });
    expect(r).toMatchObject({ ok: false, assinatura: "ativa", error: expect.stringContaining("mudou") });
    expect(rpcs).not.toContain("fn_exclusao_programar");
    expect(auditar).not.toHaveBeenCalled();
  });

  it("exclusão já começada: diz que já começou", async () => {
    erroDaRpc = { message: "exclusao_em_execucao" };
    const r = await programarExclusao({ organizationId: ORG, data: amanha() });
    expect(r).toEqual({ ok: false, error: "A exclusão desta empresa já começou e não pode mais ser cancelada." });
  });

  it("a situação diz se a assinatura está valendo", async () => {
    for (const [status, esperado] of [["ativa", "ativa"], ["avaliacao", "avaliacao"], ["atrasada", "atrasada"], ["cancelada", null], ["suspensa", null]] as const) {
      contrato = { status, ...PERIODO };
      expect(await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG }), status).toMatchObject({ assinaturaValendo: esperado });
    }
    contrato = null;
    expect(await situacaoDaExclusaoDaOrganizacao({ organizationId: ORG })).toMatchObject({ assinaturaValendo: null });
  });
});
