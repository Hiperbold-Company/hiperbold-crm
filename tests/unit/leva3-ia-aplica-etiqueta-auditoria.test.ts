/**
 * Achados da auditoria da Leva 3 sobre "IA aplica sozinha" (1046):
 *
 *   - M1: a IA não contorna a régua por `crm_update_lead` / `crm_create_lead`
 *     com `tags` (a lista inteira). O que a lista ACRESCENTA passa pela régua; o
 *     que ela tira sai direto. Pessoa e integração seguem como antes.
 *   - M4: sugestão recusada pela equipe nos últimos 30 dias não renasce.
 *   - B3: imagem antes da migration (fila ausente, `PGRST205`/`42P01`) = régua
 *     inativa, a IA aplica como antes.
 *
 * Os handlers de negócio (`createLeadHandler`/`updateLeadHandler`) são dublês na
 * fronteira: aqui se mede o que a ferramenta MANDA para eles e o que ela grava na
 * fila. A régua, o vocabulário e o registro das sugestões são o código real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  update: vi.fn(),
  get: vi.fn(async (_s: unknown, _c: unknown, id: string) => ({ id, tags: [] })),
  recusaPessoal: vi.fn(async () => undefined),
  create: vi.fn(),
  audit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/app/api/v1/leads/_handler", () => ({
  listLeadsHandler: vi.fn(),
  getLeadHandler: h.get,
  moveLeadHandler: vi.fn(),
  retomarLeadHandler: vi.fn(),
  createLeadHandler: h.create,
  updateLeadHandler: h.update,
  recusaPessoalNaEscrita: h.recusaPessoal,
}));
vi.mock("@/lib/campos/chaves-restritas", () => ({
  chavesRestritasDaOrganizacao: vi.fn(async () => ({ ok: true, chaves: new Set<string>() })),
  // 1053: o recorte do agente de IA lê as chaves fora da IA (restritas + desmarcadas).
  chavesForaDaIaDaOrganizacao: vi.fn(async () => ({ ok: true, chaves: new Set<string>() })),
}));

import { crmManageTags } from "@/lib/mcp/tools/governance";
import { crmCreateLead, crmUpdateLead } from "@/lib/mcp/tools/leads";
import type { McpContext } from "@/lib/mcp/types";

const ORG = "22222222-2222-4222-8222-222222222222";
const LEAD = "44444444-4444-4444-8444-444444444444";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const AGENTE = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";
const PIPE = "88888888-8888-4888-8888-888888888888";
const ETAPA = "99999999-9999-4999-8999-999999999999";

interface Banco {
  settings: Record<string, unknown>;
  alvos: Record<string, { id: string; tags: string[]; contact_id?: string | null }>;
  emUso: string[];
  /** Recusas da equipe (`alvo|tag`) dentro da janela de 30 dias. */
  recusadas: string[];
  /** Código de erro da fila (tabela ausente), quando a imagem roda antes da migration. */
  erroDaFila: string | null;
  inserts: Array<{ table: string; values: Record<string, unknown> }>;
  updates: Array<{ table: string; values: Record<string, unknown> }>;
  /** Filtros de cada SELECT em `ai_tag_suggestions`. */
  consultasDaFila: Array<Record<string, unknown>>;
}

function novoBanco(over: Partial<Banco> = {}): Banco {
  return {
    alvos: {},
    emUso: [],
    recusadas: [],
    erroDaFila: null,
    inserts: [],
    updates: [],
    consultasDaFila: [],
    ...over,
    settings: { redesign: { ligado: true }, ...over.settings },
  };
}

function supabaseDe(db: Banco) {
  const from = (table: string) => {
    const filtros: Record<string, unknown> = {};
    let operacao: "select" | "update" = "select";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        filtros[col] = val;
        return chain;
      },
      gte: (col: string, val: unknown) => {
        filtros[`${col}>=`] = val;
        return chain;
      },
      limit: () => chain,
      update: (values: Record<string, unknown>) => {
        operacao = "update";
        db.updates.push({ table, values });
        return chain;
      },
      insert: (values: Record<string, unknown>) => {
        db.inserts.push({ table, values });
        if (table === "ai_tag_suggestions" && db.erroDaFila)
          return Promise.resolve({ data: null, error: { code: db.erroDaFila, message: "sem tabela" } });
        return Promise.resolve({ data: null, error: null });
      },
      maybeSingle: () => {
        if (table === "organizations")
          return Promise.resolve({ data: filtros.id === ORG ? { settings: db.settings } : null, error: null });
        if (filtros.organization_id !== ORG) return Promise.resolve({ data: null, error: null });
        const linha = db.alvos[table];
        return Promise.resolve({ data: linha && linha.id === filtros.id ? linha : null, error: null });
      },
      then: (res: (v: unknown) => unknown) => {
        if (table === "ai_tag_suggestions" && operacao === "select") {
          db.consultasDaFila.push({ ...filtros });
          if (db.erroDaFila) return Promise.resolve({ data: null, error: { code: db.erroDaFila, message: "x" } }).then(res);
          const alvo = (filtros.lead_id ?? filtros.contact_id ?? filtros.conversation_id) as string | undefined;
          const data =
            filtros.status === "dismissed"
              ? db.recusadas.filter((r) => r.startsWith(`${alvo}|`)).map((r) => ({ tag: r.split("|")[1] }))
              : [];
          return Promise.resolve({ data, error: null }).then(res);
        }
        return Promise.resolve({ data: null, error: null }).then(res);
      },
    };
    return chain;
  };
  return {
    from,
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "fn_vocabulario_de_tags_pagina") {
        const busca = String(args.p_busca ?? "");
        const items = db.emUso.filter((t) => t.toLowerCase().includes(busca)).map((tag) => ({ tag }));
        return Promise.resolve({ data: { total: items.length, items }, error: null });
      }
      // A escrita no CONTATO passa pelo módulo do contato: a junção da 0682.
      const contato = db.alvos.contacts;
      if (fn === "fn_contato_adicionar_etiquetas") {
        if (!contato || args.p_org !== ORG || args.p_contato !== contato.id) return Promise.resolve({ data: null, error: null });
        const adicionadas = (args.p_etiquetas as string[]).filter((t) => !contato.tags.includes(t));
        contato.tags = [...contato.tags, ...adicionadas];
        return Promise.resolve({ data: { tags: contato.tags, adicionadas }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
}

function ctxDe(db: Banco, actor: McpContext["actor"]): McpContext {
  return {
    organizationId: ORG,
    role: "ai_operator",
    actor,
    apiTokenId: "tok",
    requestId: RUN,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: supabaseDe(db) as any,
  } as McpContext;
}

const IA: McpContext["actor"] = { type: "ai_agent", id: RUN, agent_id: AGENTE, role: "ai_operator" };
const PESSOA: McpContext["actor"] = { type: "user", id: "11111111-1111-4111-8111-111111111111" };

/** Vocabulário padrão: "quente" marcada; "vip" do vocabulário e desmarcada. */
const VOCABULARIO = { tags: ["quente", { tag: "vip" }, "antiga"], tags_ia_aplica: ["quente", "antiga"] };

beforeEach(() => {
  vi.clearAllMocks();
  h.update.mockImplementation(async (_s: unknown, _c: unknown, id: string, input: Record<string, unknown>) => ({
    id,
    organization_id: ORG,
    tags: input.tags ?? [],
  }));
  h.create.mockImplementation(async (_s: unknown, _c: unknown, input: Record<string, unknown>) => ({
    id: LEAD,
    organization_id: ORG,
    tags: input.tags ?? [],
  }));
});

const tagsMandadasAoUpdate = () => (h.update.mock.calls[0]?.[3] as { tags?: string[] }).tags;
const sugestoes = (db: Banco) => db.inserts.filter((i) => i.table === "ai_tag_suggestions").map((i) => i.values);

describe("M1 — crm_update_lead com o agente de IA", () => {
  it("o que a lista acrescenta passa pela régua: marcada grava, desmarcada vira sugestão, fora do vocabulário é recusada", async () => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: { crm_leads: { id: LEAD, tags: ["antiga"], contact_id: CONTATO } },
    });
    const res = (await crmUpdateLead.handler(
      { lead_id: LEAD, tags: ["antiga", "Quente", "VIP", "inventada"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;

    // Só a que já estava e a marcada chegam ao handler.
    expect(tagsMandadasAoUpdate()).toEqual(["antiga", "Quente"]);
    expect(sugestoes(db)).toEqual([{ organization_id: ORG, lead_id: LEAD, tag: "vip", proposed_by_agent_id: AGENTE }]);
    expect(res).toMatchObject({ etiquetas_sugeridas: ["vip"], etiquetas_recusadas: ["inventada"] });
    expect(res.aviso).toMatch(/NÃO foram aplicadas/);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "tag_suggestion.created" }));
  });

  it("tirar pela lista (negócio sem contato legível): a desmarcada NÃO sai e volta recusada; a marcada sai", async () => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: { crm_leads: { id: LEAD, tags: ["vip", "antiga"], contact_id: CONTATO } },
    });
    const res = (await crmUpdateLead.handler({ lead_id: LEAD, tags: ["quente"] }, ctxDe(db, IA))) as Record<string, unknown>;
    // "antiga" é marcada "IA aplica sozinha": sai. "vip" é desmarcada: fica.
    expect(tagsMandadasAoUpdate()).toEqual(["quente", "vip"]);
    expect(sugestoes(db)).toEqual([]);
    expect(res).toMatchObject({ remocoes_recusadas: ["vip"] });
    expect(res.aviso_remocao).toMatch(/IA aplica sozinha/);
  });

  it("controle — régua inativa (visual antigo): a lista da IA tira como antes", async () => {
    const db = novoBanco({
      settings: { ...VOCABULARIO, redesign: { ligado: false } },
      alvos: { crm_leads: { id: LEAD, tags: ["vip", "antiga"], contact_id: null } },
    });
    const res = (await crmUpdateLead.handler({ lead_id: LEAD, tags: ["antiga"] }, ctxDe(db, IA))) as Record<string, unknown>;
    expect(tagsMandadasAoUpdate()).toEqual(["antiga"]);
    expect(res).not.toHaveProperty("remocoes_recusadas");
  });

  it("negócio COM contato (B3): a lista não passa pelo handler; a marcada é ACRESCENTADA ao contato, nenhuma sai", async () => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: {
        crm_leads: { id: LEAD, tags: [], contact_id: CONTATO },
        contacts: { id: CONTATO, tags: ["vip", "cliente-antigo"] },
      },
    });
    // A IA manda só "quente": a lista inteira, pelo PATCH, tiraria "vip" e "cliente-antigo" do contato.
    const res = (await crmUpdateLead.handler({ lead_id: LEAD, tags: ["quente"], title: "Novo" }, ctxDe(db, IA))) as {
      lead: Record<string, unknown>;
    };
    expect(tagsMandadasAoUpdate()).toBeUndefined();
    expect(db.alvos.contacts!.tags).toEqual(["vip", "cliente-antigo", "quente"]);
    expect(res.lead.tags).toEqual(["vip", "cliente-antigo", "quente"]);
  });

  it("só etiquetas num negócio com contato: sem o handler, a recusa de contato pessoal corre antes da escrita", async () => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: {
        crm_leads: { id: LEAD, tags: [], contact_id: CONTATO },
        contacts: { id: CONTATO, tags: [] },
      },
    });
    h.recusaPessoal.mockRejectedValueOnce(Object.assign(new Error("Contato marcado como pessoal."), { status: 403 }));
    await expect(crmUpdateLead.handler({ lead_id: LEAD, tags: ["quente"] }, ctxDe(db, IA))).rejects.toMatchObject({
      status: 403,
    });
    expect(h.recusaPessoal).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ organization_id: ORG }), CONTATO);
    expect(h.update).not.toHaveBeenCalled();
    expect(db.alvos.contacts!.tags).toEqual([]);
  });

  it("sem `tags` na chamada, nada da régua acontece", async () => {
    const db = novoBanco({ settings: VOCABULARIO, alvos: { crm_leads: { id: LEAD, tags: [], contact_id: CONTATO } } });
    await crmUpdateLead.handler({ lead_id: LEAD, title: "Novo título" }, ctxDe(db, IA));
    expect(tagsMandadasAoUpdate()).toBeUndefined();
    expect(db.consultasDaFila).toEqual([]);
  });

  it("pessoa pela MCP grava a lista inteira, sem vocabulário nem fila", async () => {
    const db = novoBanco({ settings: VOCABULARIO, alvos: { crm_leads: { id: LEAD, tags: [], contact_id: CONTATO } } });
    await crmUpdateLead.handler({ lead_id: LEAD, tags: ["vip", "inventada"] }, ctxDe(db, PESSOA));
    expect(tagsMandadasAoUpdate()).toEqual(["vip", "inventada"]);
    expect(sugestoes(db)).toEqual([]);
  });

  it("empresa no visual antigo: a IA grava como antes", async () => {
    const db = novoBanco({
      settings: { ...VOCABULARIO, redesign: { ligado: false } },
      alvos: { crm_leads: { id: LEAD, tags: [], contact_id: CONTATO } },
    });
    await crmUpdateLead.handler({ lead_id: LEAD, tags: ["vip", "inventada"] }, ctxDe(db, IA));
    expect(tagsMandadasAoUpdate()).toEqual(["vip", "inventada"]);
    expect(sugestoes(db)).toEqual([]);
  });
});

describe("M1 — crm_create_lead com o agente de IA", () => {
  it("o negócio nasce só com as marcadas; as desmarcadas viram sugestão no negócio criado", async () => {
    const db = novoBanco({ settings: VOCABULARIO, alvos: { crm_leads: { id: LEAD, tags: [], contact_id: null } } });
    const res = (await crmCreateLead.handler(
      { pipeline_id: PIPE, stage_id: ETAPA, title: "Negócio", tags: ["quente", "vip", "inventada"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;

    expect((h.create.mock.calls[0]?.[2] as { tags: string[] }).tags).toEqual(["quente"]);
    expect(sugestoes(db)).toEqual([{ organization_id: ORG, lead_id: LEAD, tag: "vip", proposed_by_agent_id: AGENTE }]);
    expect(res).toMatchObject({ etiquetas_sugeridas: ["vip"], etiquetas_recusadas: ["inventada"] });
  });

  it("pessoa cria com todas as etiquetas", async () => {
    const db = novoBanco({ settings: VOCABULARIO });
    await crmCreateLead.handler(
      { pipeline_id: PIPE, stage_id: ETAPA, title: "Negócio", tags: ["vip", "inventada"] },
      ctxDe(db, PESSOA),
    );
    expect((h.create.mock.calls[0]?.[2] as { tags: string[] }).tags).toEqual(["vip", "inventada"]);
  });
});

describe("M4 — recusada pela equipe não renasce", () => {
  it("recusa nos últimos 30 dias no mesmo alvo: não cria a sugestão e avisa o agente", async () => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: { contacts: { id: CONTATO, tags: [] } },
      recusadas: [`${CONTATO}|VIP `],
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["vip"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;

    expect(sugestoes(db)).toEqual([]);
    expect(res).toMatchObject({ sugeridas: [], recusadas_pela_equipe: ["vip"] });
    expect(res.aviso_recusadas_pela_equipe).toMatch(/Recusadas pela equipe/);
    // A consulta é do mesmo alvo, só as recusadas, com a janela de 30 dias.
    const consulta = db.consultasDaFila.find((c) => c.status === "dismissed");
    expect(consulta).toMatchObject({ organization_id: ORG, contact_id: CONTATO });
    const desde = Date.parse(String(consulta?.["decided_at>="]));
    expect(Date.now() - desde).toBeGreaterThan(29 * 86_400_000);
    expect(Date.now() - desde).toBeLessThan(31 * 86_400_000);
  });

  it("recusa em OUTRO alvo não impede a sugestão aqui", async () => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: { contacts: { id: CONTATO, tags: [] } },
      recusadas: [`${LEAD}|vip`],
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["vip"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;
    expect(res).toMatchObject({ sugeridas: ["vip"] });
    expect(sugestoes(db)).toHaveLength(1);
  });
});

describe("B3 — fila ausente (imagem antes da migration) = régua inativa", () => {
  it.each(["PGRST205", "42P01"])("erro %s: a IA aplica como antes, inclusive a desmarcada", async (codigo) => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: { contacts: { id: CONTATO, tags: [] } },
      erroDaFila: codigo,
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["vip", "inventada"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;
    expect(res).toEqual({ target_kind: "contact", target_id: CONTATO, tags: ["vip", "inventada"] });
    expect(sugestoes(db)).toEqual([]);
  });

  it("no crm_update_lead também", async () => {
    const db = novoBanco({
      settings: VOCABULARIO,
      alvos: { crm_leads: { id: LEAD, tags: [], contact_id: CONTATO } },
      erroDaFila: "PGRST205",
    });
    await crmUpdateLead.handler({ lead_id: LEAD, tags: ["vip"] }, ctxDe(db, IA));
    expect(tagsMandadasAoUpdate()).toEqual(["vip"]);
  });
});
