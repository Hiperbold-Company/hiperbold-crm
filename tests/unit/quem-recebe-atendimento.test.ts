/**
 * QUEM RECEBE ATENDIMENTO (migration 1322) — as portas de fora do banco.
 *
 * O invariante `tests/invariants/quem-recebe-atendimento.test.ts` prova a régua no Postgres. Aqui se prova o que
 * a aplicação faz com ela: quem pode mudar a marca, o que cada rota responde quando o banco recusa, e que
 * responder uma conversa nunca falha por causa dela. O banco é um dublê em memória que FILTRA de verdade: uma
 * consulta que esqueça a organização enxerga a linha da outra empresa e o teste acusa.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ROLE_RANK, type AuthUser, type Role } from "@/lib/auth/types";
import { composerBloqueadoAteAssumir } from "@/lib/inbox/bloqueio-ate-assumir";
import { assumirConversaAposEnvio } from "@/lib/inbox/assumir-conversa-apos-envio";
import { podeAssumirAgora, type AtendenteDoRoster } from "@/lib/escalacao/atendentes";
import { loadEligibleAttendants } from "@/lib/routing/eligibles";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { DETALHE_NAO_RECEBE, naoRecebeAtendimento, quemPodeSerEscolhido } from "@/lib/team/recebe-atendimento";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/users/nome-do-atendente", () => ({ nomesDosAtendentes: async () => new Map() }));
vi.mock("@/lib/impersonate/support", async (original) => ({
  ...(await original<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA = "33333333-3333-4333-8333-333333333333";
const ANA = "11111111-1111-4111-8111-111111111111";
const FILIPE = "44444444-4444-4444-8444-444444444444";
const CONVERSA = "55555555-5555-4555-8555-555555555555";
const RECUSA = { message: "assignee_not_eligible_member", code: "P0001", details: DETALHE_NAO_RECEBE };

type Linha = Record<string, unknown>;

/** PostgREST em memória: os filtros valem, e o que não foi filtrado aparece. */
function banco(tabelas: Record<string, Linha[]>, rpc: (nome: string, args: Linha) => unknown = () => ({ data: [], error: null })) {
  const chamadas: Array<{ nome: string; args: Linha }> = [];
  const from = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let patch: Linha | null = null;
    const linhas = () => {
      const achadas = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      if (patch) achadas.forEach((l) => Object.assign(l, patch));
      return achadas;
    };
    const q: Record<string, unknown> = {
      select: () => q,
      order: () => q,
      limit: () => q,
      update: (p: Linha) => ((patch = p), q),
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), q),
      // O único `or` destes caminhos: "ainda não calada sem prazo".
      or: (e: string) => {
        if (e !== "bot_silenced_until.is.null,bot_silenced_until.lt.infinity") throw new Error(`or desconhecido: ${e}`);
        filtros.push((l) => l.bot_silenced_until !== "infinity");
        return q;
      },
      insert: (l: Linha) => ((tabelas[tabela] ??= []).push(l), q),
      in: (c: string, vs: unknown[]) => (filtros.push((l) => vs.includes(l[c])), q),
      maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
      single: async () => ({ data: linhas()[0] ?? null, error: null }),
      then: (r: (v: unknown) => unknown) => {
        const data = linhas();
        return Promise.resolve({ data, count: data.length, error: null }).then(r);
      },
    };
    return q;
  };
  const cliente = {
    from,
    rpc: vi.fn(async (nome: string, args: Linha) => {
      chamadas.push({ nome, args });
      return rpc(nome, args);
    }),
  };
  return { cliente: cliente as never, chamadas };
}

function sessao(papel: Role, id = ANA) {
  const user: AuthUser = {
    id,
    email: "ana@example.com",
    full_name: "Ana",
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG, organization_name: "Org", role: papel }],
  };
  vi.mocked(requireRole).mockImplementation(async (min: Role) =>
    ROLE_RANK[papel] >= ROLE_RANK[min]
      ? { ok: true, user, org: { orgId: ORG, name: "Org", role: papel } }
      : { ok: false, response: fail("forbidden_role", `Requer role >= ${min}.`, 403, {}) },
  );
}

const pedido = (corpo?: unknown) =>
  new NextRequest("http://localhost/api", corpo === undefined ? {} : { method: "POST", body: JSON.stringify(corpo) });
const alvo = (user_id: string) => ({ params: Promise.resolve({ user_id }) });

beforeEach(() => vi.clearAllMocks());

describe("a rota que liga e desliga", () => {
  const vinculos = () => [
    { id: "v1", organization_id: ORG, user_id: FILIPE, role: "admin", revoked_at: null, recebe_atendimento: true, membro_da_agencia: true },
    { id: "v2", organization_id: OUTRA, user_id: FILIPE, role: "admin", revoked_at: null, recebe_atendimento: true },
  ];

  it("gerente desliga, inclusive membro da agência, e só na empresa da sessão", async () => {
    const linhas = vinculos();
    vi.mocked(createAdminClient).mockReturnValue(banco({ user_organizations: linhas }).cliente);
    sessao("manager");
    const { PATCH } = await import("@/app/api/v1/team/[user_id]/recebe-atendimento/route");
    const r = await PATCH(pedido({ recebe_atendimento: false }), alvo(FILIPE));
    expect(r.status).toBe(200);
    expect(linhas.map((l) => l.recebe_atendimento)).toEqual([false, true]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "team.recebe_atendimento_changed",
        organizationId: ORG,
        metadata: { target_user_id: FILIPE, recebe_atendimento: false },
      }),
    );
  });

  it("atendente recebe 403 e nada é gravado", async () => {
    const linhas = vinculos();
    vi.mocked(createAdminClient).mockReturnValue(banco({ user_organizations: linhas }).cliente);
    sessao("agent");
    const { PATCH } = await import("@/app/api/v1/team/[user_id]/recebe-atendimento/route");
    expect((await PATCH(pedido({ recebe_atendimento: false }), alvo(FILIPE))).status).toBe(403);
    expect(linhas[0]!.recebe_atendimento).toBe(true);
  });

  it("corpo com campo a mais ou de tipo errado é 422; pessoa de outra empresa é 404", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      banco({ user_organizations: [vinculos()[1]!] }).cliente,
    );
    sessao("admin");
    const { PATCH } = await import("@/app/api/v1/team/[user_id]/recebe-atendimento/route");
    expect((await PATCH(pedido({ recebe_atendimento: "nao" }), alvo(FILIPE))).status).toBe(422);
    expect((await PATCH(pedido({ recebe_atendimento: false, organization_id: OUTRA }), alvo(FILIPE))).status).toBe(422);
    expect((await PATCH(pedido({ recebe_atendimento: false }), alvo(FILIPE))).status).toBe(404);
  });

  it("antes de desligar diz o que está aberto, se é a última pessoa e que número fica sem ninguém", async () => {
    const tabelas = {
      user_organizations: [
        { organization_id: ORG, user_id: ANA, role: "agent", revoked_at: null, recebe_atendimento: true },
        { organization_id: ORG, user_id: FILIPE, role: "admin", revoked_at: null, recebe_atendimento: false },
        { organization_id: OUTRA, user_id: "x", role: "agent", revoked_at: null, recebe_atendimento: true },
      ],
      conversations: [
        { id: 1, organization_id: ORG, assigned_to_user_id: ANA, status: "claimed" },
        { id: 2, organization_id: ORG, assigned_to_user_id: ANA, status: "closed" },
        { id: 3, organization_id: OUTRA, assigned_to_user_id: ANA, status: "open" },
      ],
      crm_leads: [
        { id: 1, organization_id: ORG, owner_user_id: ANA, status: "open" },
        { id: 2, organization_id: ORG, owner_user_id: ANA, status: "open" },
        { id: 3, organization_id: ORG, owner_user_id: ANA, status: "won" },
      ],
      channel_sessions: [
        { id: "c1", organization_id: ORG, archived_at: null, display_name: "Vendas", provider: "waha" },
        { id: "c2", organization_id: ORG, archived_at: null, display_name: "Livre", provider: "waha" },
      ],
      calendar_event_types: [
        { id: "t1", organization_id: ORG, name: "Consulta", is_active: true, service_enabled: false, default_owner_user_id: ANA },
        { id: "t2", organization_id: ORG, name: "Corte", is_active: true, service_enabled: true, default_owner_user_id: null },
        { id: "t3", organization_id: ORG, name: "De outro", is_active: true, service_enabled: false, default_owner_user_id: FILIPE },
        { id: "t4", organization_id: ORG, name: "Inativo", is_active: false, service_enabled: false, default_owner_user_id: ANA },
        { id: "t5", organization_id: OUTRA, name: "Alheio", is_active: true, service_enabled: false, default_owner_user_id: ANA },
      ],
      calendar_service_professionals: [{ organization_id: ORG, event_type_id: "t2", user_id: ANA }],
      channel_routing_policies: [{ id: "p1", organization_id: ORG, channel_session_id: "c1", default_assignee_user_id: ANA }],
      channel_routing_responsibles: [
        { organization_id: ORG, policy_id: "p1", user_id: ANA },
        { organization_id: ORG, policy_id: "p1", user_id: FILIPE },
      ],
    };
    vi.mocked(createAdminClient).mockReturnValue(banco(tabelas).cliente);
    sessao("manager");
    const { GET } = await import("@/app/api/v1/team/[user_id]/recebe-atendimento/route");
    const corpo = await (await GET(pedido(), alvo(ANA))).json();
    expect(corpo.data).toEqual({
      conversas_abertas: 1,
      negocios_abertos: 2,
      ultima_pessoa: true,
      canais_sem_ninguem: ["Vendas"],
      canais_de_destino: ["Vendas"],
      tipos_de_agenda: ["Consulta", "Corte"],
    });
  });
});

describe("responder e assumir", () => {
  const envio = (cliente: never) =>
    assumirConversaAposEnvio({
      supabase: cliente,
      organizationId: ORG,
      conversationId: CONVERSA,
      via: "session",
      status: "sent",
      actor: { type: "user", id: FILIPE, role: "admin" },
      requestId: "r",
    } as never);

  const cenario = (fica: boolean, conversa: Linha = {}) => {
    const linha: Linha = {
      id: CONVERSA, organization_id: ORG, contact_id: "c", assigned_to_user_id: null, bot_silenced_until: "2026-12-30T12:05:00Z", ...conversa,
    };
    const tabelas: Record<string, Linha[]> = {
      organizations: [{ id: ORG, settings: { routing: { conversation_stays_with_attendant: fica } } }],
      conversations: [linha, { ...linha, id: "outra" }],
    };
    return { linha, tabelas, ...banco(tabelas, () => ({ data: null, error: RECUSA })) };
  };

  it("quem não recebe responde onde responder assumiria: a IA para sem prazo, a conversa segue sem dono e fica registrado", async () => {
    const { cliente, linha, tabelas, chamadas } = cenario(true);
    await expect(envio(cliente)).resolves.toBeUndefined();
    expect(chamadas.map((c) => c.nome)).toContain("fn_conversation_assign");
    expect(linha).toMatchObject({ bot_silenced_until: "infinity", assigned_to_user_id: null });
    expect(linha.bot_paused_at).toBeTruthy();
    expect(tabelas.conversations![1]!.bot_silenced_until).not.toBe("infinity");
    expect(vi.mocked(audit).mock.calls.map((c) => c[0].action)).toEqual(["conversation.ai_paused"]);

    // A segunda resposta encontra a conversa já calada: não registra outra pausa.
    await envio(cliente);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("onde responder não assume, só vale a janela curta; e quem assumiu no meio não é calado", async () => {
    const desligado = cenario(false);
    await envio(desligado.cliente);
    expect(desligado.linha.bot_silenced_until).toBe("2026-12-30T12:05:00Z");

    const comDono = cenario(true, { assigned_to_user_id: ANA });
    await envio(comDono.cliente);
    expect(comDono.linha).toMatchObject({ assigned_to_user_id: ANA, bot_silenced_until: "2026-12-30T12:05:00Z" });
    expect(audit).not.toHaveBeenCalled();
  });

  it("caixa travada até assumir: a resposta de quem não recebe para a IA; a de quem recebe, não", async () => {
    for (const recebe of [false, true]) {
      const c = cenario(false);
      c.tabelas.organizations![0]!.interface_settings = { bloquearAteAssumir: true };
      c.tabelas.user_organizations = [{ organization_id: ORG, user_id: FILIPE, recebe_atendimento: recebe }];
      await envio(c.cliente);
      expect(c.linha.bot_silenced_until).toBe(recebe ? "2026-12-30T12:05:00Z" : "infinity");
      expect(c.linha.assigned_to_user_id).toBeNull();
    }
  });

  it("transferir para quem não recebe é 422 com frase, não 500; outra falha do banco continua 500", async () => {
    sessao("admin");
    const { POST } = await import("@/app/api/v1/conversations/[id]/transfer/route");
    const tabelas = () => ({
      conversations: [{ id: CONVERSA, organization_id: ORG, assigned_to_user_id: null, status: "open" }],
      user_organizations: [{ organization_id: ORG, user_id: FILIPE, role: "admin", revoked_at: null }],
    });
    const chamar = async (erro: unknown) => {
      const { cliente } = banco(tabelas(), () => ({ data: null, error: erro }));
      vi.mocked(createClient).mockResolvedValue(cliente);
      vi.mocked(createAdminClient).mockReturnValue(cliente);
      return POST(pedido({ to_user_id: FILIPE }), { params: Promise.resolve({ id: CONVERSA }) });
    };
    const recusada = await chamar(RECUSA);
    expect(recusada.status).toBe(422);
    expect((await recusada.json()).error.message).toMatch(/não recebe atendimento/);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await chamar({ message: "boom", code: "XX000" })).status).toBe(500);
  });

  it("a caixa travada até assumir abre para quem não pode assumir, e segue travada para os demais", () => {
    const base = { ligada: true, donoDaConversa: null, atendenteId: FILIPE };
    expect(composerBloqueadoAteAssumir({ ...base, recebeAtendimento: false })).toBe(false);
    expect(composerBloqueadoAteAssumir({ ...base, recebeAtendimento: true })).toBe(true);
    expect(composerBloqueadoAteAssumir(base)).toBe(true);
  });
});

describe("quem entra na conta", () => {
  it("lista de escolha tira quem não recebe, menos quem já é o responsável; sem o campo, fica", () => {
    const pessoas = [
      { user_id: ANA, recebe_atendimento: true },
      { user_id: FILIPE, recebe_atendimento: false },
      { user_id: "antiga" },
    ];
    expect(quemPodeSerEscolhido(pessoas).map((p) => p.user_id)).toEqual([ANA, "antiga"]);
    expect(quemPodeSerEscolhido(pessoas, FILIPE)).toHaveLength(3);
    expect(quemPodeSerEscolhido(undefined)).toEqual([]);
  });

  it("a marca é lida na empresa certa, e falha de leitura não vira resposta", async () => {
    const { cliente } = banco({
      user_organizations: [
        { organization_id: OUTRA, user_id: FILIPE, recebe_atendimento: true },
        { organization_id: ORG, user_id: FILIPE, recebe_atendimento: false },
      ],
    });
    expect(await naoRecebeAtendimento(cliente, ORG, FILIPE)).toBe(true);
    expect(await naoRecebeAtendimento(cliente, OUTRA, FILIPE)).toBe(false);
    expect(await naoRecebeAtendimento(cliente, ORG, ANA)).toBe(false);
    const quebrado = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "fora" } }) }) }) }) }) };
    await expect(naoRecebeAtendimento(quebrado as never, ORG, FILIPE)).rejects.toThrow("fora");
  });

  it("de plantão e com folga, quem não recebe não é prometido ao cliente", () => {
    const pessoa: AtendenteDoRoster = {
      userId: FILIPE, papel: "admin", recebeAtendimento: true, disponivel: true, capacidade: 5,
      agenda: { timezone: "America/Sao_Paulo", windows: [] }, atualizadoEm: null, cargaAtual: 0, ultimoSinalEm: null, presente: true,
    };
    expect(podeAssumirAgora(pessoa, new Date())).toBe(true);
    expect(podeAssumirAgora({ ...pessoa, recebeAtendimento: false }, new Date())).toBe(false);
  });

  it("o rodízio não oferece quem não recebe", async () => {
    const vinculo = (user_id: string, recebe_atendimento: boolean) => ({ organization_id: ORG, user_id, role: "agent", revoked_at: null, recebe_atendimento });
    const disp = (user_id: string) => ({ organization_id: ORG, user_id, is_available: true, capacity: 5, schedule: {} });
    const { cliente } = banco({
      user_organizations: [vinculo(ANA, true), vinculo(FILIPE, false)],
      attendant_availability: [disp(ANA), disp(FILIPE)],
      conversations: [],
    });
    const quem = await loadEligibleAttendants(cliente, ORG, new Date(), { kind: "organization" } as never);
    expect(quem.map((e) => e.userId)).toEqual([ANA]);
  });
});
