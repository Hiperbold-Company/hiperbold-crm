import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O AGENTE FECHA A CONVERSA RESOLVIDA E CORRIGE A FICHA (decisão do dono, 02/12/2026).
 *
 * A cadeia de verdade: as ferramentas montadas como o turno monta (`pickToolsFromMcp`, com os
 * escopos da ponte), o `patchContactHandler` real, a `fecharAtendimentoDaConversa` real e a régua
 * real `iaVetadaNoEnvio`, sobre um banco falso que APLICA os filtros (`eq`, `in`). Dublês só nas
 * bordas: o gravador da auditoria, a consulta de CPF (cliente de serviço) e o pool `pg` (a régua
 * de "pessoa assumiu" faz SQL direto; o dublê responde as duas consultas dela).
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * - Ler a conversa/contato do argumento em vez do turno: os casos "sem turno" gravam.
 * - Tirar o `.eq("organization_id", …)` da leitura da conversa ou da ficha: os casos de outra
 *   organização fecham/gravam.
 * - Tirar a régua de pessoa responsável: "conversa com pessoa não fecha" cai.
 * - Aceitar campo restrito/desmarcado/excluído: os casos de campo recusado gravam.
 * - Deixar `phone_number` passar: "campo protegido" cai.
 */

const auditados: Array<Record<string, unknown>> = [];
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async (e: Record<string, unknown>) => void auditados.push(e)) }));
const chamadasMcp: Array<Record<string, unknown>> = [];
vi.mock("@/lib/mcp/audit", () => ({
  auditMcpToolCall: vi.fn(async (e: Record<string, unknown>) => void chamadasMcp.push(e)),
}));
vi.mock("@/lib/contacts/cpf-do-contato", async (original) => ({
  ...(await original<typeof import("@/lib/contacts/cpf-do-contato")>()),
  idsComCpf: async () => ({ ids: new Set<string>(), error: null }),
  idsPorHashDeCpf: async () => ({ ids: [], error: null }),
}));
const pool = { handoff: false };
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: () => ({
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes("as handoff")) return { rows: [{ handoff: pool.handoff }] };
      const conversa = tabelas.conversations!.find((c) => c.organization_id === params[0] && c.id === params[1]);
      return { rows: conversa ? [{ assignee_kind: conversa.assignee_kind }] : [] };
    },
  }),
}));

const { pickToolsFromMcp } = await import("@/lib/ai/runtime/tools");
const { catalogEntry } = await import("@/lib/mcp/tools/catalog");
const { podePedirConfirmacao } = await import("@/lib/ai/confirmacao/ferramentas");
const { podeSerDesligada } = await import("@/lib/ai/ferramentas/desligadas");
const { FERRAMENTAS_COM_DONO, FERRAMENTAS_SEM_DONO } = await import("@/lib/mcp/visibilidade-do-token");
const { codigoDaRecusa } = await import("@/lib/ai/confirmacao/executar");
const { MODULOS_OPCIONAIS } = await import("@/lib/instalacao/modulos");
const { CAPACIDADES_DA_ORGANIZACAO } = await import("@/lib/organizacao/capacidades");

const ORG = "11111111-1111-4111-8111-111111111111";
const ORG_B = "55555555-5555-4555-8555-555555555555";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const OUTRO_CONTATO = "66666666-6666-4666-8666-666666666666";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CONVERSA_DE_OUTRO = "44444444-4444-4444-8444-444444444444";
const CONVERSA_ORG_B = "77777777-7777-4777-8777-777777777777";
const FECHAR = "crm_close_conversation";
const EDITAR = "crm_update_contact";

type Linha = Record<string, unknown>;
let tabelas: Record<string, Linha[]>;
let updates: Array<{ tabela: string; patch: Linha; filtros: Linha }>;
let rpcs: Array<{ nome: string; args: Linha }>;
let erroNoUpdate: { code: string; message: string; constraint?: string } | null;
/** Gatilho opcional ao LER uma tabela: simula alguém mexendo entre duas leituras. */
let aoLer: Record<string, () => void>;

const definicao = (key: string, extra: Linha = {}): Linha => ({
  organization_id: ORG,
  key,
  label: key,
  type: "text",
  entidade: "contato",
  publico: true,
  ia_pode_ler: true,
  descricao: null,
  config: {},
  position: 1,
  ...extra,
});

beforeEach(() => {
  auditados.length = 0;
  chamadasMcp.length = 0;
  pool.handoff = false;
  updates = [];
  rpcs = [];
  erroNoUpdate = null;
  aoLer = {};
  tabelas = {
    contact_field_proposals: [],
    custom_field_definitions: [
      definicao("profissao"),
      definicao("renda_secreta", { publico: false }),
      definicao("observacao_ia", { ia_pode_ler: false }),
      definicao("orcamento", { entidade: "negocio" }),
      definicao("profissao", { organization_id: ORG_B }),
    ],
    crm_pipelines: [],
    organizations: [
      { id: ORG, settings: { campos_excluidos_fora_da_ia: { campo_antigo: true } } },
      { id: ORG_B, settings: {} },
    ],
    contacts: [
      {
        id: CONTATO,
        organization_id: ORG,
        name: "Maria",
        email: null,
        phone_number: "+5511999998888",
        custom_fields: { campo_antigo: "x" },
        is_personal: false,
        is_anonymized: false,
        tags: [],
      },
      { id: OUTRO_CONTATO, organization_id: ORG, name: "João", email: "joao@exemplo.com", email_normalized: "joao@exemplo.com", custom_fields: {}, is_personal: false, is_anonymized: false, tags: [] },
      { id: CONTATO, organization_id: ORG_B, name: "Clone", email: null, custom_fields: {}, is_personal: false, is_anonymized: false, tags: [] },
    ],
    conversations: [
      { id: CONVERSA, organization_id: ORG, contact_id: CONTATO, status: "ai_handling", service_revision: 4, assignee_kind: "ai", assigned_to_user_id: null },
      { id: CONVERSA_DE_OUTRO, organization_id: ORG, contact_id: OUTRO_CONTATO, status: "open", service_revision: 1, assignee_kind: null, assigned_to_user_id: null },
      { id: CONVERSA_ORG_B, organization_id: ORG_B, contact_id: CONTATO, status: "open", service_revision: 1, assignee_kind: null, assigned_to_user_id: null },
    ],
    agent_cases: [],
  };
});

function bancoFalso() {
  const from = (tabela: string) => {
    aoLer[tabela]?.();
    let linhas = [...(tabelas[tabela] ?? [])];
    let patch: Linha | null = null;
    const filtros: Linha = {};
    const resolver = () => {
      if (patch) {
        if (erroNoUpdate) return { data: null, error: erroNoUpdate };
        updates.push({ tabela, patch, filtros: { ...filtros } });
        for (const l of linhas) Object.assign(l, patch);
      }
      return { data: linhas, error: null };
    };
    const alvo: Record<string, unknown> = {
      eq: (coluna: string, valor: unknown) => {
        filtros[coluna] = valor;
        linhas = linhas.filter((l) => l[coluna] === valor);
        return cadeia;
      },
      in: (coluna: string, valores: unknown[]) => {
        linhas = linhas.filter((l) => valores.includes(l[coluna]));
        return cadeia;
      },
      update: (p: Linha) => {
        patch = p;
        return cadeia;
      },
      insert: (nova: Linha) => {
        const linha = { id: `prop-${(tabelas[tabela] ??= []).length + 1}`, ...nova };
        tabelas[tabela]!.push(linha);
        linhas = [linha];
        return cadeia;
      },
      single: () => Promise.resolve({ data: linhas[0] ?? null, error: null }),
      maybeSingle: () => {
        const r = resolver();
        return Promise.resolve({ data: (r.data as Linha[] | null)?.[0] ?? null, error: r.error });
      },
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => Promise.resolve(resolver()).then(ok, falha),
    };
    const cadeia: unknown = new Proxy(alvo, { get: (t, p: string) => (p in t ? t[p] : () => cadeia) });
    return cadeia;
  };
  const rpc = (nome: string, args: Linha) => {
    rpcs.push({ nome, args });
    if (nome === "fn_contato_anotar_campos") {
      const linha = tabelas.contacts!.find((c) => c.organization_id === args.p_org && c.id === args.p_contato)!;
      linha.custom_fields = { ...(linha.custom_fields as Linha), ...(args.p_campos as Linha) };
      return Promise.resolve({ data: linha.custom_fields, error: null });
    }
    if (nome === "fn_service_status") {
      const c = tabelas.conversations!.find((x) => x.organization_id === args.p_org && x.id === args.p_conversation);
      if (!c) return Promise.resolve({ data: null, error: { code: "P0002", message: "service_not_found" } });
      if (args.p_expected !== c.service_revision) return Promise.resolve({ data: null, error: { code: "PT409", message: "service_stale" } });
      Object.assign(c, { status: args.p_status, service_revision: (c.service_revision as number) + 1 });
      return Promise.resolve({ data: { ...c }, error: null });
    }
    return Promise.resolve({ data: null, error: null });
  };
  return { from, rpc };
}

function montar(toolIds: string[], turno: { contato?: string; conversa?: string } = { contato: CONTATO, conversa: CONVERSA }, org = ORG) {
  const supabase = bancoFalso();
  const ator = { type: "ai_agent", id: "run-1", agent_id: "ag-1", role: "ai_operator", api_token_id: "tok-1" };
  return pickToolsFromMcp({
    toolIds,
    auth: { organizationId: org, role: "ai_operator", scopes: ["mcp:read", "mcp:write"], actor: ator, apiTokenId: "tok-1" },
    ctx: { organizationId: org, role: "ai_operator", actor: ator, apiTokenId: "tok-1", requestId: "req-1", supabase },
    supabase,
    modulosLigados: MODULOS_OPCIONAIS,
    capacidadesLigadas: CAPACIDADES_DA_ORGANIZACAO,
    handoffToolEnabled: true,
    handoffSignal: { triggered: false },
    pipelineIds: [],
    ...(turno.contato ? { contatoDoTurno: turno.contato } : {}),
    ...(turno.conversa ? { conversaDoTurno: turno.conversa } : {}),
  } as never);
}

async function chamar(nome: string, args: Linha, turno?: { contato?: string; conversa?: string }, org?: string) {
  const ferramentas = montar([nome], turno, org);
  return (await ferramentas[nome]!.execute!(args, { toolCallId: "c1", messages: [] } as never)) as Linha;
}

const conversa = (id: string, org = ORG) => tabelas.conversations!.find((c) => c.id === id && c.organization_id === org)!;
const ficha = (id: string, org = ORG) => tabelas.contacts!.find((c) => c.id === id && c.organization_id === org)!;

describe("crm_close_conversation", () => {
  it("fecha a conversa do turno pela transição da tela e audita quem fechou e o motivo", async () => {
    const r = await chamar(FECHAR, { motivo: "resolvido" });
    expect(r).toMatchObject({ encerrada: true });
    expect(conversa(CONVERSA).status).toBe("closed");
    expect(rpcs.find((x) => x.nome === "fn_service_status")!.args).toEqual({
      p_org: ORG,
      p_conversation: CONVERSA,
      p_status: "closed",
      p_expected: 4,
    });
    const linha = auditados.find((a) => a.action === "conversation.closed")!;
    expect(linha).toMatchObject({ actorUserId: null, actorApiTokenId: "tok-1", resourceId: CONVERSA, organizationId: ORG });
    expect(linha.metadata).toMatchObject({ actor_type: "ai_agent", agent_id: "ag-1", motivo: "resolvido" });
    expect(chamadasMcp.find((c) => c.toolName === FECHAR)!.args).toEqual({ motivo: "resolvido" });
  });

  it("não recebe conversa do modelo: um id no argumento é ignorado e a conversa do turno é a fechada", async () => {
    await chamar(FECHAR, { motivo: "resolvido", conversation_id: CONVERSA_DE_OUTRO });
    expect(conversa(CONVERSA_DE_OUTRO).status).toBe("open");
    expect(conversa(CONVERSA).status).toBe("closed");
  });

  it("sem turno de conversa (chave de API, MCP externo) recusa e não escreve", async () => {
    const r = await chamar(FECHAR, { motivo: "resolvido" }, {});
    expect(r).toMatchObject({ encerrada: false, motivo: "sem_conversa" });
    expect(rpcs.some((x) => x.nome === "fn_service_status")).toBe(false);
  });

  it("conversa do turno que não é do contato do turno é recusada", async () => {
    const r = await chamar(FECHAR, { motivo: "resolvido" }, { contato: CONTATO, conversa: CONVERSA_DE_OUTRO });
    expect(r).toMatchObject({ encerrada: false, motivo: "fora_da_conversa" });
    expect(conversa(CONVERSA_DE_OUTRO).status).toBe("open");
  });

  it("conversa de OUTRA organização não é achada", async () => {
    const r = await chamar(FECHAR, { motivo: "resolvido" }, { contato: CONTATO, conversa: CONVERSA_ORG_B });
    expect(r).toMatchObject({ encerrada: false, motivo: "fora_da_conversa" });
    expect(conversa(CONVERSA_ORG_B, ORG_B).status).toBe("open");
  });

  it("conversa com pessoa responsável não fecha", async () => {
    Object.assign(conversa(CONVERSA), { assignee_kind: "user", assigned_to_user_id: "99999999-9999-4999-8999-999999999999" });
    const r = await chamar(FECHAR, { motivo: "resolvido" });
    expect(r).toMatchObject({ encerrada: false, motivo: "pessoa_cuidando" });
    expect(conversa(CONVERSA).status).toBe("ai_handling");
  });

  it("contato travado em atendimento humano (a régua do envio) não fecha", async () => {
    pool.handoff = true;
    const r = await chamar(FECHAR, { motivo: "resolvido" });
    expect(r).toMatchObject({ encerrada: false, motivo: "pessoa_cuidando" });
    expect(conversa(CONVERSA).status).toBe("ai_handling");
  });

  it("caso aberto para a equipe na conversa impede o fechamento; caso resolvido não", async () => {
    tabelas.agent_cases!.push({ id: "c1", organization_id: ORG, conversation_id: CONVERSA, status: "resolved" });
    tabelas.agent_cases!.push({ id: "c2", organization_id: ORG, conversation_id: CONVERSA, status: "awaiting_human" });
    const r = await chamar(FECHAR, { motivo: "resolvido" });
    expect(r).toMatchObject({ encerrada: false, motivo: "caso_aberto" });
    tabelas.agent_cases!.pop();
    expect(await chamar(FECHAR, { motivo: "resolvido" })).toMatchObject({ encerrada: true });
  });

  it("já encerrada não escreve nem audita", async () => {
    conversa(CONVERSA).status = "closed";
    const r = await chamar(FECHAR, { motivo: "resolvido" });
    expect(r).toMatchObject({ encerrada: true, ja_estava_encerrada: true });
    expect(rpcs.some((x) => x.nome === "fn_service_status")).toBe(false);
    expect(auditados.some((a) => a.action === "conversation.closed")).toBe(false);
  });
});

describe("crm_close_conversation — correções da auditoria", () => {
  it("B4: motivo em texto livre é recusado e não chega a nenhuma auditoria", async () => {
    const r = await chamar(FECHAR, { motivo: "cliente disse que a mãe está internada" });
    expect(r).toMatchObject({ permitido: false, encerrada: false, motivo: "motivo_invalido" });
    expect(conversa(CONVERSA).status).toBe("ai_handling");
    expect(JSON.stringify([auditados, chamadasMcp])).not.toContain("internada");
  });

  it("B3: uma pessoa que assume entre as conferências e o fechamento impede o fechamento", async () => {
    // "Assumir" não sobe a revisão: o CAS não pega. Quem pega é a reconferência antes do RPC.
    aoLer.agent_cases = () => Object.assign(conversa(CONVERSA), { assignee_kind: "user", assigned_to_user_id: "99999999-9999-4999-8999-999999999999" });
    const r = await chamar(FECHAR, { motivo: "resolvido" });
    expect(r).toMatchObject({ encerrada: false, motivo: "pessoa_cuidando" });
    expect(rpcs.some((x) => x.nome === "fn_service_status")).toBe(false);
    expect(conversa(CONVERSA).status).toBe("ai_handling");
  });

  it("B2: a aprovação de um fechamento recusado (pessoa responsável) fica registrada como recusa, não ok", async () => {
    Object.assign(conversa(CONVERSA), { assignee_kind: "user", assigned_to_user_id: "99999999-9999-4999-8999-999999999999" });
    const r = await chamar(FECHAR, { motivo: "resolvido" });
    expect(codigoDaRecusa(r)).toBe("recusada:pessoa_cuidando");
    expect(codigoDaRecusa(await chamar(FECHAR, { motivo: "resolvido" }, {}))).toBe("recusada:sem_conversa");
  });
});

describe("crm_update_contact", () => {
  it("grava nome e e-mail pela escrita da ficha e audita contact.updated; mcp.tool_called sem os valores", async () => {
    const r = await chamar(EDITAR, { campos: { name: "  Maria Souza ", email: "maria@exemplo.com" } });
    expect(r).toMatchObject({ atualizado: true, campos_gravados: ["name", "email"] });
    expect(ficha(CONTATO)).toMatchObject({ name: "Maria Souza", email: "maria@exemplo.com" });
    expect(updates[0]!.filtros).toMatchObject({ organization_id: ORG, id: CONTATO });
    expect(auditados.find((a) => a.action === "contact.updated")).toBeDefined();
    const chamada = chamadasMcp.find((c) => c.toolName === EDITAR)!;
    expect(JSON.stringify(chamada.args)).not.toContain("maria@exemplo.com");
    expect(chamada.args).toEqual({ campos: { name: "[redigido]", email: "[redigido]" } });
  });

  it("grava campo personalizado do contato liberado para a IA, mesclando no banco", async () => {
    const r = await chamar(EDITAR, { campos: { profissao: "Dentista" } });
    expect(r).toMatchObject({ atualizado: true, campos_gravados: ["profissao"] });
    expect(ficha(CONTATO).custom_fields).toEqual({ campo_antigo: "x", profissao: "Dentista" });
  });

  it("recusa telefone, documento, bloqueio, etiquetas e responsável por nome, sem gravar", async () => {
    const r = await chamar(EDITAR, {
      campos: { phone_number: "+5511000000000", cpf: "12345678909", is_blocked: true, tags: ["vip"], owner_user_id: "x" },
    });
    expect(r).toMatchObject({ atualizado: false, motivo: "nada_gravado" });
    const motivos = (r.campos_nao_gravados as Array<{ motivo: string }>).map((x) => x.motivo);
    expect(new Set(motivos)).toEqual(new Set(["campo_protegido"]));
    expect(updates).toHaveLength(0);
    expect(ficha(CONTATO).phone_number).toBe("+5511999998888");
  });

  it("recusa campo restrito, desmarcado para a IA, excluído, do negócio e inexistente", async () => {
    const r = await chamar(EDITAR, {
      campos: { renda_secreta: "10", observacao_ia: "y", campo_antigo: "z", orcamento: "5", inventado: "w" },
    });
    expect(r).toMatchObject({ atualizado: false });
    const recusas = r.campos_nao_gravados as Array<{ campo: string; motivo: string; mensagem: string }>;
    expect(recusas.map((x) => x.campo).sort()).toEqual(["campo_antigo", "inventado", "observacao_ia", "orcamento", "renda_secreta"]);
    expect(new Set(recusas.map((x) => x.motivo))).toEqual(new Set(["campo_nao_editavel"]));
    // A lista de editáveis não revela as chaves que a IA não lê.
    expect(recusas[0]!.mensagem).not.toContain("renda_secreta,");
    expect(ficha(CONTATO).custom_fields).toEqual({ campo_antigo: "x" });
  });

  it("valor inválido é recusado pelo mesmo Zod do cadastro (e-mail)", async () => {
    const r = await chamar(EDITAR, { campos: { email: "não é e-mail" } });
    expect(r).toMatchObject({ atualizado: false });
    expect((r.campos_nao_gravados as Array<{ motivo: string }>)[0]!.motivo).toBe("valor_invalido");
    expect(updates).toHaveLength(0);
  });

  it("sem turno (chave de API) recusa; o contato nunca vem do argumento", async () => {
    const r = await chamar(EDITAR, { campos: { name: "Outro" }, contact_id: OUTRO_CONTATO }, {});
    expect(r).toMatchObject({ atualizado: false, motivo: "sem_conversa" });
    expect(ficha(OUTRO_CONTATO).name).toBe("João");
  });

  it("organização do turno decide a ficha: o mesmo id em outra organização não é tocado", async () => {
    await chamar(EDITAR, { campos: { name: "Maria B" } });
    expect(ficha(CONTATO, ORG_B).name).toBe("Clone");
  });

  it("contato anonimizado recusa antes de escrever", async () => {
    ficha(CONTATO).is_anonymized = true;
    const r = await chamar(EDITAR, { campos: { name: "Maria" + " Nova" } });
    expect(r).toMatchObject({ atualizado: false, motivo: "contato_anonimizado" });
    expect(updates).toHaveLength(0);
  });
});

describe("crm_update_contact — e-mail sem pessoa no meio (M1, B1, B2)", () => {
  it("M1: troca de e-mail de ficha que já tem e-mail NÃO grava: vira proposta para a equipe", async () => {
    ficha(CONTATO).email = "maria@antigo.com";
    const r = await chamar(EDITAR, { campos: { email: "vitima@x.com", name: "Maria Lima" } });
    expect(ficha(CONTATO).email).toBe("maria@antigo.com");
    expect(ficha(CONTATO).name).toBe("Maria Lima");
    expect(r).toMatchObject({ atualizado: true, campos_gravados: ["name"], campos_em_conferencia: ["email"] });
    expect(tabelas.contact_field_proposals).toHaveLength(1);
    expect(tabelas.contact_field_proposals![0]).toMatchObject({ organization_id: ORG, contact_id: CONTATO, campo: "email", valor_proposto: "vitima@x.com" });
    expect(auditados.some((a) => a.action === "contact.field_proposed")).toBe(true);
  });

  it("M1: ficha SEM e-mail grava direto", async () => {
    const r = await chamar(EDITAR, { campos: { email: "maria@exemplo.com" } });
    expect(r).toMatchObject({ atualizado: true, campos_gravados: ["email"] });
    expect(tabelas.contact_field_proposals).toHaveLength(0);
  });

  it("B1: e-mail que já é de outra ficha devolve o MESMO desfecho neutro da troca e abre proposta", async () => {
    erroNoUpdate = { code: "23505", message: "duplicate key value violates unique constraint \"uniq_contacts_org_email\"", constraint: "uniq_contacts_org_email" };
    const conflito = await chamar(EDITAR, { campos: { email: "joao@exemplo.com" } });
    erroNoUpdate = null;
    ficha(CONTATO).email = "maria@antigo.com";
    const troca = await chamar(EDITAR, { campos: { email: "outro@exemplo.com" } });
    const forma = (r: Linha) => ({ ...r, campos_em_conferencia: r.campos_em_conferencia });
    expect(forma(conflito)).toEqual(forma(troca));
    expect(JSON.stringify(conflito)).not.toContain(OUTRO_CONTATO);
    expect(JSON.stringify(conflito)).not.toContain("outra_ficha");
    expect(tabelas.contact_field_proposals!.map((p) => p.valor_proposto)).toEqual(["joao@exemplo.com", "outro@exemplo.com"]);
    // Em conferência não é recusa: a aprovação de uma confirmação registra "ok".
    expect(codigoDaRecusa(conflito)).toBeNull();
  });

  it("troca de e-mail abre UM item na Central levando à ficha, sem o e-mail nem auditoria própria", async () => {
    ficha(CONTATO).email = "maria@antigo.com";
    await chamar(EDITAR, { campos: { email: "maria@novo.com" } });
    const itens = () => (tabelas.agent_inbox_items ?? []).filter((i) => i.kind === "troca_de_email_proposta");
    expect(itens()).toHaveLength(1);
    expect(itens()[0]).toMatchObject({
      organization_id: ORG,
      ref_kind: "contact",
      ref_id: CONTATO,
      status: "open",
      title: "Troca de e-mail proposta pela IA",
    });
    expect(JSON.stringify(itens()[0])).not.toContain("maria@novo.com");
    expect(JSON.stringify(itens()[0])).not.toContain("maria@antigo.com");
    // O item não grava auditoria própria: a única é a da proposta, que já existia.
    expect(auditados.map((a) => a.action)).toEqual(["contact.field_proposed"]);
    // A repetição da MESMA proposta pendente é recusada pelo banco (`uq_contact_field_proposals_uma_viva`
    // → `ja_existe_proposta`, que não abre item) e o item repetido pelo índice da 1077; este banco
    // falso não tem índice único, então essa metade é provada em `tests/invariants/aviso-de-troca-de-email.test.ts`.
  });

  it("e-mail em ficha vazia (gravado direto ou em conflito com outra ficha) NÃO abre item na Central", async () => {
    await chamar(EDITAR, { campos: { email: "maria@exemplo.com" } });
    ficha(CONTATO).email = null;
    erroNoUpdate = { code: "23505", message: "duplicate key value violates unique constraint \"uniq_contacts_org_email\"", constraint: "uniq_contacts_org_email" };
    await chamar(EDITAR, { campos: { email: "joao@exemplo.com" } });
    erroNoUpdate = null;
    expect((tabelas.agent_inbox_items ?? []).filter((i) => i.kind === "troca_de_email_proposta")).toHaveLength(0);
  });

  it("B2: recusa total da edição é reconhecida como recusa pela execução da confirmação", async () => {
    const r = await chamar(EDITAR, { campos: { phone_number: "+5511000000000" } });
    expect(codigoDaRecusa(r)).toBe("recusada:nada_gravado");
    ficha(CONTATO).is_anonymized = true;
    expect(codigoDaRecusa(await chamar(EDITAR, { campos: { name: "X Y" } }))).toBe("recusada:contato_anonimizado");
  });
});

describe("as duas no catálogo e nas chaves da organização", () => {
  it("são escrita: entram em confirmação e em liga/desliga; classificadas na visibilidade do token", () => {
    for (const nome of [FECHAR, EDITAR]) {
      expect(catalogEntry(nome)?.category).toBe("write");
      expect(podePedirConfirmacao(nome)).toBe(true);
      expect(podeSerDesligada(nome)).toBe(true);
    }
    expect(FERRAMENTAS_COM_DONO.has(FECHAR)).toBe(true);
    expect(FERRAMENTAS_SEM_DONO.has(EDITAR)).toBe(true);
  });

  it("pausar, retomar e reabrir NÃO existem para o agente", () => {
    for (const nome of ["crm_pause_ai", "crm_resume_ai", "crm_reopen_conversation"]) {
      expect(catalogEntry(nome)).toBeUndefined();
    }
  });
});
