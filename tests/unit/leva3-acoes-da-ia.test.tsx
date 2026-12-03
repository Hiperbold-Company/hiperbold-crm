/**
 * Ações da IA (Leva 3 — B2 agentes, B4 usos no mês, B5 chave liga/desliga).
 *
 * (1) `lerExtrasDasAcoes`: filtra a organização da sessão, pede o mês no fuso dela, e cada
 *     leitura que falha vira `null` + logger.warn (a lista principal não cai).
 * (2) `extrasDaLinha`: ação desligada não é usada por agente nenhum; usos ausentes = 0.
 * (3) PUT /api/v1/ai/skills/[name]/ligada: papel manager, Zod, 404 para skill que a
 *     organização não enxerga, desligar grava e audita, repetir não audita, ligar apaga.
 * (4) Tela (redesign): colunas Agentes / Confirmação / Usos no mês / Status, "—" quando não
 *     lido, um estado só por linha (selo, topo e chips), a chave do painel manda desligar e fica
 *     travada quando o estado não foi lido; linhas de ferramenta com a confirmação (Leva 4).
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  warn: vi.fn(),
  ligar: vi.fn(),
  marcar: vi.fn(),
  audit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/logger", () => ({ logger: { warn: h.warn, info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/hooks/ai/useSkills", () => ({
  useSkills: (estado: unknown) => ({ data: estado }),
  useInstallSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useUninstallSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useImportSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useLigarSkill: () => ({ mutate: h.ligar, isPending: false }),
}));
vi.mock("@/app/app/ai/skills/_components/EditorDeSkill", () => ({ EditorDeSkill: () => null }));
vi.mock("@/hooks/ai/useConfirmacoesDeFerramenta", () => ({
  useFerramentasDeConfirmacao: (inicial?: unknown) => ({ data: inicial }),
  useMarcarConfirmacao: () => ({ mutate: h.marcar, isPending: false }),
  useConfirmacoesDeFerramenta: () => ({ data: undefined }),
  useDecidirConfirmacao: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/ai/useFerramentasDaIa", () => ({
  useLigarFerramenta: () => ({ mutate: vi.fn(), isPending: false }),
  useUltimasExecucoes: () => ({ data: { name: "x", execucoes: [], janela_dias: 90 }, isLoading: false, isError: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));
vi.mock("@/lib/redesign/contexto", () => ({ useRedesign: () => true }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { extrasDaLinha, lerExtrasDasAcoes } from "@/lib/ai/skills/extras-das-acoes";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { SkillsClient } from "@/app/app/ai/skills/_client";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";
import type { SkillsState } from "@/hooks/ai/useSkills";

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// ─── (1) e (2) leitura dos extras ───────────────────────────────────────────
interface Resposta {
  data: unknown;
  error: { message: string; code?: string } | null;
}

/** Cliente admin falso: registra filtros e devolve a resposta configurada por tabela/RPC. */
function adminFalso(respostas: { ai_agents?: Resposta; ai_skills_desligadas?: Resposta; rpc?: Resposta | "lanca" }) {
  const filtros: Array<[string, string, unknown]> = [];
  const rpcs: Array<[string, unknown]> = [];
  return {
    filtros,
    rpcs,
    from(tabela: string) {
      const r = (respostas as Record<string, Resposta | undefined>)[tabela] ?? { data: [], error: null };
      const b: Record<string, unknown> = {};
      for (const m of ["select", "not", "is", "order"]) b[m] = () => b;
      b.eq = (col: string, v: unknown) => {
        filtros.push([tabela, col, v]);
        return b;
      };
      b.then = (f: (v: Resposta) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(r).then(f, rej);
      return b;
    },
    rpc(nome: string, args: unknown) {
      if (respostas.rpc === "lanca") throw new Error("rpc indisponível");
      rpcs.push([nome, args]);
      return Promise.resolve(respostas.rpc ?? { data: [], error: null });
    },
  };
}

describe("lerExtrasDasAcoes", () => {
  it("filtra a organização, pede o mês no fuso dela e monta agentes, usos e desligadas", async () => {
    const agora = new Date("2026-12-01T01:30:00Z"); // ainda 30/11 em São Paulo
    const admin = adminFalso({
      ai_agents: { data: [{ id: "a1", name: "Sofia" }], error: null },
      rpc: { data: [{ skill_name: "frete", usos: "7" }], error: null },
      ai_skills_desligadas: { data: [{ skill_name: "preco" }], error: null },
    });
    const ex = await lerExtrasDasAcoes(admin as never, ORG, "America/Sao_Paulo", agora);

    expect(admin.filtros).toContainEqual(["ai_agents", "organization_id", ORG]);
    expect(admin.filtros).toContainEqual(["ai_skills_desligadas", "organization_id", ORG]);
    expect(admin.rpcs).toEqual([
      [
        "fn_usos_de_skills_no_mes",
        { p_org: ORG, p_desde: inicioDoMesNoFuso(agora, "America/Sao_Paulo").toISOString() },
      ],
    ]);
    expect(admin.rpcs[0]?.[1]).toMatchObject({ p_desde: "2026-11-01T03:00:00.000Z" });

    expect(extrasDaLinha(ex, "frete")).toEqual({
      ligada: true,
      agentes: [{ id: "a1", name: "Sofia" }],
      usos_no_mes: 7,
    });
    // Desligada: nenhum agente a usa; sem ativação no mês = 0.
    expect(extrasDaLinha(ex, "preco")).toEqual({ ligada: false, agentes: [], usos_no_mes: 0 });
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("cada leitura que falha vira null + logger.warn, sem derrubar as outras", async () => {
    const admin = adminFalso({
      ai_agents: { data: null, error: { message: "boom" } },
      rpc: "lanca",
      ai_skills_desligadas: { data: [], error: null },
    });
    const ex = await lerExtrasDasAcoes(admin as never, ORG, null);
    expect(ex.agentes).toBeNull();
    expect(ex.usosNoMes).toBeNull();
    expect(ex.desligadas).toEqual(new Set());
    expect(h.warn).toHaveBeenCalledTimes(2);
    expect(extrasDaLinha(ex, "frete")).toEqual({ ligada: true, agentes: null, usos_no_mes: null });
  });

  it("estado da chave ilegível → ligada null (a tela trava a chave)", async () => {
    const admin = adminFalso({ ai_skills_desligadas: { data: null, error: { message: "x" } } });
    const ex = await lerExtrasDasAcoes(admin as never, ORG, "America/Sao_Paulo");
    expect(extrasDaLinha(ex, "frete").ligada).toBeNull();
    expect(h.warn).toHaveBeenCalledTimes(1);
  });
});

// ─── (3) rota da chave ──────────────────────────────────────────────────────
function autorizar() {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG, name: "Org", role: "manager", timezone: "America/Sao_Paulo" },
  } as never);
}

function adminDaRota(cfg: {
  ponteiros?: Array<{ name: string }>;
  inserirErro?: { code: string; message: string } | null;
  apagadas?: Array<{ skill_name: string }>;
}) {
  const chamadas: Array<{ tabela: string; op: string; arg?: unknown; filtros: Array<[string, unknown]>; ou?: string }> = [];
  return {
    chamadas,
    from(tabela: string) {
      const c = { tabela, op: "select", filtros: [] as Array<[string, unknown]>, arg: undefined as unknown, ou: undefined as string | undefined };
      chamadas.push(c);
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (col: string, v: unknown) => {
        c.filtros.push([col, v]);
        return b;
      };
      b.or = (expr: string) => {
        c.ou = expr;
        return b;
      };
      b.limit = () => Promise.resolve({ data: cfg.ponteiros ?? [], error: null });
      b.delete = () => {
        c.op = "delete";
        return b;
      };
      b.insert = (arg: unknown) => {
        c.op = "insert";
        c.arg = arg;
        return Promise.resolve({ error: cfg.inserirErro ?? null });
      };
      b.then = (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) =>
        Promise.resolve({ data: cfg.apagadas ?? [], error: null }).then(f, r);
      return b;
    },
  };
}

function put(nome: string, corpo: unknown) {
  return new NextRequest(`http://localhost/api/v1/ai/skills/${nome}/ligada`, {
    method: "PUT",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
}

describe("PUT /api/v1/ai/skills/[name]/ligada", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("exige papel manager", async () => {
    autorizar();
    vi.mocked(createAdminClient).mockReturnValue(adminDaRota({ ponteiros: [{ name: "frete" }] }) as never);
    const { PUT } = await import("@/app/api/v1/ai/skills/[name]/ligada/route");
    await PUT(put("frete", { ligada: false }), { params: Promise.resolve({ name: "frete" }) });
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
  });

  it("body inválido → 422, sem tocar no banco", async () => {
    autorizar();
    const admin = adminDaRota({});
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const { PUT } = await import("@/app/api/v1/ai/skills/[name]/ligada/route");
    const res = await PUT(put("frete", { ligada: "sim", organization_id: "x" }), {
      params: Promise.resolve({ name: "frete" }),
    });
    expect(res.status).toBe(422);
    expect(admin.chamadas).toHaveLength(0);
  });

  it("nome com escape inválido (URIError no decode) → 400, sem tocar no banco", async () => {
    autorizar();
    const admin = adminDaRota({});
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const { PUT } = await import("@/app/api/v1/ai/skills/[name]/ligada/route");
    const res = await PUT(put("x", { ligada: false }), { params: Promise.resolve({ name: "%E0%A4%A" }) });
    expect(res.status).toBe(400);
    expect(admin.chamadas).toHaveLength(0);
  });

  it("skill que a organização não enxerga → 404", async () => {
    autorizar();
    const admin = adminDaRota({ ponteiros: [] });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const { PUT } = await import("@/app/api/v1/ai/skills/[name]/ligada/route");
    const res = await PUT(put("alheia", { ligada: false }), { params: Promise.resolve({ name: "alheia" }) });
    expect(res.status).toBe(404);
    // A busca só alcança a própria organização ou a plataforma.
    expect(admin.chamadas[0]?.ou).toBe(`organization_id.eq.${ORG},organization_id.is.null`);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("desligar grava a linha da organização da sessão e audita ai.skill_disabled", async () => {
    autorizar();
    const admin = adminDaRota({ ponteiros: [{ name: "frete" }] });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const { PUT } = await import("@/app/api/v1/ai/skills/[name]/ligada/route");
    const res = await PUT(put("frete", { ligada: false }), { params: Promise.resolve({ name: "frete" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { name: "frete", ligada: false } });
    const ins = admin.chamadas.find((c) => c.op === "insert");
    expect(ins?.tabela).toBe("ai_skills_desligadas");
    expect(ins?.arg).toEqual({ organization_id: ORG, skill_name: "frete", desligada_por: USER });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "ai.skill_disabled", organizationId: ORG, metadata: { name: "frete", ligada: false } }),
    );
  });

  it("desligar o que já está desligado (23505) → 200 sem auditar", async () => {
    autorizar();
    vi.mocked(createAdminClient).mockReturnValue(
      adminDaRota({ ponteiros: [{ name: "frete" }], inserirErro: { code: "23505", message: "dup" } }) as never,
    );
    const { PUT } = await import("@/app/api/v1/ai/skills/[name]/ligada/route");
    const res = await PUT(put("frete", { ligada: false }), { params: Promise.resolve({ name: "frete" }) });
    expect(res.status).toBe(200);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("ligar apaga a linha da organização e audita ai.skill_enabled", async () => {
    autorizar();
    const admin = adminDaRota({ ponteiros: [{ name: "frete" }], apagadas: [{ skill_name: "frete" }] });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const { PUT } = await import("@/app/api/v1/ai/skills/[name]/ligada/route");
    const res = await PUT(put("frete", { ligada: true }), { params: Promise.resolve({ name: "frete" }) });
    expect(res.status).toBe(200);
    const del = admin.chamadas.find((c) => c.op === "delete");
    expect(del?.filtros).toEqual([
      ["organization_id", ORG],
      ["skill_name", "frete"],
    ]);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "ai.skill_enabled" }));
  });
});

// ─── (4) tela ───────────────────────────────────────────────────────────────
const estado: SkillsState = {
  installed: [
    {
      name: "frete",
      description: "Explica o frete",
      version_id: "v1",
      source: "catalog",
      versao_nova_catalogo: false,
      comparativo: null,
      updated_at: "2026-11-20T15:00:00Z",
      agentes: [
        { id: "a1", name: "Sofia" },
        { id: "a2", name: "Atendimento" },
      ],
      usos_no_mes: 1234,
      ligada: true,
    },
    {
      name: "preco",
      description: "Objeção de preço",
      version_id: "v2",
      source: "manual",
      versao_nova_catalogo: false,
      comparativo: null,
      updated_at: "2026-11-20T15:00:00Z",
      agentes: [],
      usos_no_mes: null,
      ligada: false,
    },
  ],
  catalog: [{ name: "agenda", description: "Marca horário", agentes: null, usos_no_mes: 0, ligada: null }],
};

describe("tela Ações da IA — agentes, usos e chave", () => {
  const linha = (titulo: string) => screen.getByText(titulo).closest("tr") as HTMLElement;

  it("mostra as colunas com o dado e '—' quando não foi lido; nome legível na tabela", () => {
    render(<SkillsClient initialState={estado} />);
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Ação",
      "Agentes",
      "Confirmação",
      "Usos no mês",
      "Status",
    ]);
    expect(linha("Frete").textContent).toContain("Sofia, Atendimento");
    expect(linha("Frete").textContent).toContain("1.234");
    expect(linha("Preco").textContent).toContain("Nenhum");
    expect(linha("Preco").textContent).toContain("Desligada");
    expect(linha("Agenda").textContent).toContain("—");
    // Um contador ilegível (preco) faz o total do mês virar "—", nunca um total parcial.
    const rotuloUsos = screen.getAllByText("Usos no mês").find((el) => el.closest("th") === null);
    expect(rotuloUsos?.parentElement?.textContent).toContain("—");
    expect(rotuloUsos?.parentElement?.textContent).not.toContain("1.234");
  });

  it("UM estado por linha: selo, contador do topo e chips dizem a mesma coisa", () => {
    render(<SkillsClient initialState={estado} />);
    // frete ligada, agenda sem leitura (conta como ligada, como a chave), preco desligada.
    expect(linha("Frete").textContent).toContain("Ligada");
    expect(linha("Frete").textContent).not.toContain("Disponível");
    const rotuloLigadas = screen.getByText("Ações ligadas");
    expect(rotuloLigadas.parentElement?.textContent).toContain("2");
    expect(screen.getByRole("button", { name: /^Ligada/ }).textContent).toContain("2");
    expect(screen.getByRole("button", { name: /^Desligada/ }).textContent).toContain("1");
  });

  it("a chave (no painel da linha) desliga a ação ligada e fica travada quando o estado não foi lido", () => {
    render(<SkillsClient initialState={estado} />);
    fireEvent.click(screen.getByText("Frete"));
    fireEvent.click(screen.getByRole("switch", { name: "Desligar a ação frete" }));
    expect(h.ligar).toHaveBeenCalledWith({ name: "frete", ligada: false }, expect.anything());
    cleanup();

    render(<SkillsClient initialState={estado} />);
    fireEvent.click(screen.getByText("Preco"));
    fireEvent.click(screen.getByRole("switch", { name: "Ligar a ação preco" }));
    expect(h.ligar).toHaveBeenCalledWith({ name: "preco", ligada: true }, expect.anything());
    cleanup();

    render(<SkillsClient initialState={estado} />);
    fireEvent.click(screen.getByText("Agenda"));
    const travada = screen.getByRole("switch", { name: "Desligar a ação agenda" });
    expect((travada as HTMLButtonElement).disabled).toBe(true);
  });

  it("filtro Desligada mostra só a desligada", () => {
    render(<SkillsClient initialState={estado} />);
    fireEvent.click(screen.getByRole("button", { name: /^Desligada/ }));
    expect(screen.queryByText("Frete")).toBeNull();
    expect(screen.getByText("Preco")).toBeTruthy();
  });
});

describe("tela Ações da IA — confirmação nas ferramentas (Leva 4)", () => {
  const ferramentas = [
    {
      name: "crm_move_lead_stage",
      rotulo: "Mover oportunidade de etapa",
      explicacao: "Avança o negócio no funil.",
      agentes: [{ id: "a1", name: "Sofia" }],
      pede_confirmacao: true,
      ligada: true,
      usos_no_mes: 3,
    },
    {
      name: "crm_add_case_note",
      rotulo: "Registrar o que aconteceu num chamado",
      explicacao: "Deixa escrito no chamado.",
      agentes: [],
      pede_confirmacao: false,
      // Desligada pela organização (1050): o status vem da chave, não de ter agente.
      ligada: false,
      usos_no_mes: 0,
    },
  ];

  it("ferramenta vira linha com Confirmação Sim/Não; skill mostra '—'; o topo conta quem pede", () => {
    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    const mover = screen.getByText("Mover oportunidade de etapa").closest("tr") as HTMLElement;
    const celulas = within(mover).getAllByRole("cell").map((c) => c.textContent);
    expect(celulas[1]).toBe("Sofia");
    expect(celulas[2]).toBe("Sim");
    expect(celulas[4]).toContain("Ligada");
    const nota = screen.getByText("Registrar o que aconteceu num chamado").closest("tr") as HTMLElement;
    expect(within(nota).getAllByRole("cell")[2]?.textContent).toBe("Não");
    expect(within(nota).getAllByRole("cell")[4]?.textContent).toContain("Desligada");
    const frete = screen.getByText("Frete").closest("tr") as HTMLElement;
    expect(within(frete).getAllByRole("cell")[2]?.textContent).toBe("—");
    expect(screen.getByText("Pede confirmação").parentElement?.textContent).toContain("1");
  });

  it("a chave do painel liga a confirmação da ferramenta", () => {
    render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    fireEvent.click(screen.getByText("Registrar o que aconteceu num chamado"));
    fireEvent.click(
      screen.getByRole("switch", { name: "Pedir confirmação antes de: Registrar o que aconteceu num chamado" }),
    );
    expect(h.marcar).toHaveBeenCalledWith({ name: "crm_add_case_note", pede_confirmacao: true }, expect.anything());
  });
});

describe("tela Ações da IA — painel no padrão v49 (conferência da Leva 4)", () => {
  const ferramentas = [
    {
      name: "crm_close_demand",
      rotulo: "Encerrar o negócio como ganho ou perdido",
      explicacao: "Fecha a oportunidade.",
      agentes: [{ id: "a1", name: "Pós-venda" }],
      pede_confirmacao: true,
      ligada: true,
      usos_no_mes: 0,
    },
  ];
  const cabecalhos = () => screen.getAllByRole("columnheader").map((c) => c.textContent);

  it("painel da ferramenta: selo de status sob o título, campos em linhas e a chave na linha 'Pede confirmação de uma pessoa'", () => {
    const { container } = render(<SkillsClient initialState={estado} ferramentasIniciais={ferramentas} />);
    expect(cabecalhos()).toContain("Agentes");
    fireEvent.click(screen.getAllByText("Encerrar o negócio como ganho ou perdido")[0]!);
    const cabecalho = container.querySelector("[data-rd-painel='cabecalho']") as HTMLElement;
    expect(within(cabecalho).getByText("Ligada")).toBeTruthy();
    const campos = container.querySelector("[data-rd-painel='campos']") as HTMLElement;
    expect(within(campos).getByText("Ação")).toBeTruthy();
    expect(within(campos).getByText("Agentes que podem usar")).toBeTruthy();
    const linhaConf = within(campos).getByText("Pede confirmação de uma pessoa").parentElement as HTMLElement;
    expect(within(linhaConf).getByRole("switch")).toBeTruthy();
    expect(within(campos).getByText("Status")).toBeTruthy();
    // v49: com o painel aberto a coluna Agentes sai da tabela (senão Status é cortado)
    expect(cabecalhos()).not.toContain("Agentes");
  });

  it("painel da skill: botões de gerenciar no rodapé do painel", () => {
    const { container } = render(<SkillsClient initialState={estado} />);
    fireEvent.click(screen.getByText("Preco"));
    const rodape = container.querySelector("[data-rd-painel='rodape']") as HTMLElement;
    expect(rodape).toBeTruthy();
    expect(within(rodape).getAllByRole("button").length).toBeGreaterThan(0);
    expect(container.querySelector("[data-rd-painel='campos']")).toBeTruthy();
  });
});
