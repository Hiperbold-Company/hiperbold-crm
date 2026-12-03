/**
 * "A IA pode ler este campo" (1053, trazido do repositório oficial e adaptado ao campo da
 * organização). Marcado chega ao agente de IA; desmarcado não; restrito NUNCA, mesmo marcado; chave
 * que nenhuma definição declara segue lida como antes. Token de pessoa continua vendo conforme o papel.
 *
 * Dublês só na FRONTEIRA: o cliente Supabase (que aplica de verdade os filtros `eq`) e o núcleo REST
 * dos negócios (`app/api/v1/leads/_handler`, que é banco puro). O corte, a leitura das chaves e as
 * ferramentas MCP são o código real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

const LEAD_ID = "11111111-2222-4333-8444-555555555555";
const ORG = "org-ia-le";
const VALORES = {
  marcado: "valor-marcado",
  desmarcado: "valor-desmarcado",
  segredo: "valor-restrito",
  nao_declarado: "valor-sem-definicao",
};
const lead = () => ({
  id: LEAD_ID,
  organization_id: ORG,
  pipeline_id: null,
  contact_id: null,
  stage_id: null,
  owner_user_id: null,
  custom_fields: { ...VALORES },
});

vi.mock("@/app/api/v1/leads/_handler", () => ({
  listLeadsHandler: vi.fn(async () => ({ leads: [lead()], cursor: null, has_more: false })),
  getLeadHandler: vi.fn(async () => lead()),
  createLeadHandler: vi.fn(async () => lead()),
  updateLeadHandler: vi.fn(async () => lead()),
  moveLeadHandler: vi.fn(async () => lead()),
  retomarLeadHandler: vi.fn(async () => lead()),
}));

import { normalizarFontesDoAtendimento } from "@/lib/agent-engine/agent/contexto-do-atendimento";
import { chavesForaDaIaDaOrganizacao, chavesRestritasDaOrganizacao } from "@/lib/campos/chaves-restritas";
import { recortarValores } from "@/lib/campos/recorte-por-papel";
import { crmGetLead, crmListLeads, crmMoveLeadStage } from "@/lib/mcp/tools/leads";

type Linha = Record<string, unknown>;

/** As definições da organização: uma marcada, uma desmarcada e uma restrita JÁ marcada. */
const DEFINICOES: Linha[] = [
  { organization_id: ORG, key: "marcado", publico: true, ia_pode_ler: true },
  { organization_id: ORG, key: "desmarcado", publico: true, ia_pode_ler: false },
  { organization_id: ORG, key: "segredo", publico: false, ia_pode_ler: true },
];

/** Supabase em memória: aplica os `eq` de verdade em `custom_field_definitions`. */
function banco(opcoes: { falhaNaMarca?: boolean; settingsDaOrganizacao?: Linha } = {}): SupabaseClient {
  const from = (tabela: string) => {
    const filtros: Array<[string, unknown]> = [];
    const executar = () => {
      if (tabela === "custom_field_definitions") {
        if (opcoes.falhaNaMarca && filtros.some(([c]) => c === "ia_pode_ler")) {
          return { data: null, error: { message: "fora do ar" } };
        }
        return { data: DEFINICOES.filter((l) => filtros.every(([c, v]) => l[c] === v)), error: null };
      }
      if (tabela === "crm_pipelines") return { data: [], error: null };
      return { data: [], error: null };
    };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "in", "is", "neq", "order", "limit"]) q[m] = () => q;
    q.eq = (c: string, v: unknown) => (filtros.push([c, v]), q);
    q.maybeSingle = async () =>
      tabela === "organizations" && opcoes.settingsDaOrganizacao
        ? { data: { settings: opcoes.settingsDaOrganizacao }, error: null }
        : { data: null, error: null };
    q.single = q.maybeSingle;
    q.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(executar()).then(ok, ko);
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

function ctx(ator: "ia" | "admin" | "manager", supabase = banco()) {
  return {
    organizationId: ORG,
    role: ator === "ia" ? "manager" : ator,
    actor: ator === "ia" ? { type: "ai_agent", id: "run-1", role: "manager" } : { type: "user", id: "u1", role: ator },
    scopes: ["mcp:read", "mcp:write"],
    requestId: "req",
    supabase,
  } as never;
}

beforeEach(() => vi.clearAllMocks());

describe("o filtro central: chaves que a IA não lê", () => {
  it("soma às restritas as desmarcadas; a restrita fica de fora mesmo marcada", async () => {
    const r = await chavesForaDaIaDaOrganizacao(banco(), ORG);
    expect(r).toEqual({ ok: true, chaves: new Set(["segredo", "desmarcado"]) });
    if (!r.ok) return;
    expect(recortarValores({ ...VALORES }, r.chaves, "ia")).toEqual({
      marcado: "valor-marcado",
      nao_declarado: "valor-sem-definicao",
    });
  });

  it("as chaves restritas de sempre NÃO ganham a marca (automação, campanha e telas seguem iguais)", async () => {
    expect(await chavesRestritasDaOrganizacao(banco(), ORG)).toEqual({ ok: true, chaves: new Set(["segredo"]) });
  });

  it("a chave de um campo EXCLUÍDO que a IA não lia continua fora dela (marca na organização)", async () => {
    const r = await chavesForaDaIaDaOrganizacao(
      banco({ settingsDaOrganizacao: { campos_excluidos_fora_da_ia: { Antigo: true, religado: false } } }),
      ORG,
    );
    expect(r).toEqual({ ok: true, chaves: new Set(["segredo", "desmarcado", "antigo"]) });
    // A marca é só da IA: as restritas de pessoa não mudam.
    expect(
      await chavesRestritasDaOrganizacao(banco({ settingsDaOrganizacao: { campos_excluidos_fora_da_ia: { antigo: true } } }), ORG),
    ).toEqual({ ok: true, chaves: new Set(["segredo"]) });
  });

  it("sem conseguir ler as desmarcadas, volta declarado (ok: false), como as restritas", async () => {
    expect((await chavesForaDaIaDaOrganizacao(banco({ falhaNaMarca: true }), ORG)).ok).toBe(false);
  });
});

describe("ferramentas de negócio no turno do agente", () => {
  it("crm_get_lead pelo agente de IA devolve só o marcado e o não declarado", async () => {
    const r = (await crmGetLead.handler({ lead_id: LEAD_ID }, ctx("ia"))) as { lead: Linha };
    expect(r.lead.custom_fields).toEqual({ marcado: "valor-marcado", nao_declarado: "valor-sem-definicao" });
  });

  it("crm_list_leads pelo agente de IA aplica o mesmo corte", async () => {
    const r = (await crmListLeads.handler({ limit: 10 } as never, ctx("ia"))) as { leads: Linha[] };
    expect(r.leads[0]?.custom_fields).toEqual({ marcado: "valor-marcado", nao_declarado: "valor-sem-definicao" });
  });

  it("a resposta de uma ESCRITA (crm_move_lead_stage) também não devolve o desmarcado", async () => {
    const r = (await crmMoveLeadStage.handler(
      { lead_id: LEAD_ID, to_stage_id: "22222222-2222-4222-8222-222222222222" } as never,
      ctx("ia"),
    )) as { lead: Linha };
    expect(r.lead.custom_fields).toEqual({ marcado: "valor-marcado", nao_declarado: "valor-sem-definicao" });
  });

  it("sem conseguir ler a marca, o agente não recebe custom_fields nenhum (falha fechada)", async () => {
    const r = (await crmGetLead.handler({ lead_id: LEAD_ID }, ctx("ia", banco({ falhaNaMarca: true })))) as { lead: Linha };
    expect("custom_fields" in r.lead).toBe(false);
  });

  it("token de PESSOA não é a IA: admin vê tudo; gerente vê o desmarcado e não o restrito", async () => {
    const admin = (await crmGetLead.handler({ lead_id: LEAD_ID }, ctx("admin"))) as { lead: Linha };
    expect(admin.lead.custom_fields).toEqual(VALORES);
    const gerente = (await crmGetLead.handler({ lead_id: LEAD_ID }, ctx("manager"))) as { lead: Linha };
    expect(gerente.lead.custom_fields).toEqual({
      marcado: "valor-marcado",
      desmarcado: "valor-desmarcado",
      nao_declarado: "valor-sem-definicao",
    });
  });
});

describe("o contexto do atendimento (perfil que o agente recebe)", () => {
  it("leva o campo marcado; não leva o desmarcado nem o restrito marcado", () => {
    const TENANT = "org-1";
    const contexto = normalizarFontesDoAtendimento(
      {
        contato: { id: "c1", organization_id: TENANT },
        negocios: [
          {
            id: "l1",
            organization_id: TENANT,
            contact_id: "c1",
            status: "open",
            title: "N",
            custom_fields: { ...VALORES },
            field_definitions: [
              { key: "marcado", label: "Marcado", type: "text" },
              { key: "desmarcado", label: "Desmarcado", type: "text" },
              { key: "segredo", label: "Segredo", type: "text", publico: false },
            ],
            chaves_fora_da_ia: ["desmarcado"],
          },
        ],
        notas: [],
        atividades: [],
        propostas: [],
        agenda: [],
        retornos: [],
        caso: [],
        job: null,
        conversa: { organization_id: TENANT, contact_id: "c1" },
      } as never,
      TENANT,
    );
    const texto = JSON.stringify(contexto);
    expect(texto).toContain("valor-marcado");
    expect(texto).not.toContain("valor-desmarcado");
    expect(texto).not.toContain("valor-restrito");
  });
});
