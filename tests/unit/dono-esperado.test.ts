/**
 * DONO ESPERADO: a integração diz quem ela viu como responsável, e o CRM recusa
 * a escrita se outra pessoa assumiu nesse meio-tempo.
 *
 * O PATCH roda pela ROTA com o handler de verdade; o banco é um dublê que aplica
 * os filtros do `update` na hora de gravar, para a corrida (alguém assume entre a
 * leitura e o UPDATE) ser medida pelo que ficou gravado.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const LEAD = "33333333-3333-4333-8333-333333333333";
const LEAD_DE_OUTRO_CONTATO = "34343434-3434-4434-8434-343434343434";
const LEAD_DE_OUTRA_ORG = "35353535-3535-4535-8535-353535353535";
const FUNIL = "88888888-8888-4888-8888-888888888888";
const CONV = "44444444-4444-4444-8444-444444444444";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const OUTRO_CONTATO = "56565656-5656-4656-8656-565656565656";
const VENDEDOR = "11111111-1111-4111-8111-111111111111";
const COLEGA = "12121212-1212-4212-8212-121212121212";
const COM_LETRAS = "abcdefab-cdef-4abc-8def-abcdefabcdef";
const AGENTE_IA = "77777777-7777-4777-8777-777777777777";
const NAO_RECEBE = "13131313-1313-4313-8313-131313131313";

const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Record<string, unknown>[]>,
  updates: [] as { tabela: string; valores: Record<string, unknown> }[],
  rpcs: [] as { fn: string; args: Record<string, unknown> }[],
  /** Roda uma vez, imediatamente antes do primeiro UPDATE em `crm_leads`. */
  antesDoUpdate: null as null | (() => void),
  /** A N-ésima execução em `crm_leads` (1 = primeira leitura) falha com esta mensagem do banco. */
  falhaEm: null as null | number,
  execucoes: 0,
  /** `fn_carteira_vazia_ao_destinatario` devolve erro. */
  carteiraFalha: false,
  /** As próximas N chamadas de `fn_carteira_vazia_ao_destinatario` terminam em deadlock. */
  deadlocks: 0,
  /** Função do banco que devolve erro com o texto cru do Postgres. */
  rpcQueFalha: null as null | string,
  /** Tabela cuja N-ésima leitura de uma linha falha com o texto cru do Postgres. */
  leituraQueFalha: null as null | { tabela: string; vez: number },
}));

const cliente = vi.hoisted(() => ({
  from: (tabela: string) => {
    const filtros: ((l: Record<string, unknown>) => boolean)[] = [];
    let valores: Record<string, unknown> | null = null;
    let limite = Infinity;
    const linhas = () => (banco.tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
    const executar = () => {
      if (valores) {
        if (tabela === "crm_leads" && banco.antesDoUpdate) {
          const assumir = banco.antesDoUpdate;
          banco.antesDoUpdate = null;
          assumir();
        }
        const alvos = linhas();
        for (const l of alvos) Object.assign(l, valores);
        if (alvos.length > 0) banco.updates.push({ tabela, valores });
        return alvos;
      }
      return linhas().slice(0, limite);
    };
    const um = async () => {
      if (tabela === "crm_leads" && ++banco.execucoes === banco.falhaEm) {
        return { data: null, error: { message: 'column "segredo_interno" does not exist' } };
      }
      if (banco.leituraQueFalha?.tabela === tabela && --banco.leituraQueFalha.vez === 0) {
        return { data: null, error: { message: 'column "segredo_interno" does not exist' } };
      }
      return { data: executar()[0] ?? null, error: null };
    };
    const q: Record<string, unknown> = {
      eq: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), q),
      is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), q),
      in: (c: string, vs: unknown[]) => (filtros.push((l) => vs.includes(l[c])), q),
      // A forma que o PATCH usa: `coluna.is.null` e `coluna.eq.<valor>`, separadas por vírgula.
      or: (expressao: string) => {
        const partes = expressao.split(",").map((parte) => {
          const [coluna, operador, valor] = parte.split(".") as [string, string, string];
          if (operador !== "eq" && !(operador === "is" && valor === "null")) throw new Error(`or: ${parte}`);
          return { coluna, valor: operador === "is" ? null : valor };
        });
        filtros.push((l) => partes.some((p) => (l[p.coluna] ?? null) === p.valor));
        return q;
      },
      limit: (n: number) => ((limite = n), q),
      update: (v: Record<string, unknown>) => ((valores = v), q),
      maybeSingle: um,
      single: um,
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
        Promise.resolve({ data: executar(), error: null }).then(ok, falha),
    };
    const cadeia: unknown = new Proxy(q, { get: (t, p: string) => (p in t ? t[p] : () => cadeia) });
    for (const m of ["eq", "is", "in", "or", "limit", "update"]) {
      const original = q[m] as (...a: unknown[]) => unknown;
      q[m] = (...a: unknown[]) => (original(...a), cadeia);
    }
    return cadeia;
  },
  rpc: (fn: string, args: Record<string, unknown>) => {
    banco.rpcs.push({ fn, args });
    if (fn === banco.rpcQueFalha) {
      return Promise.resolve({ data: null, error: { message: 'column "segredo_interno" does not exist' } });
    }
    // `fn_conversation_assign`: a parte do contrato que importa aqui, o lock otimista.
    if (fn === "fn_conversation_assign") {
      const conversa = (banco.tabelas.conversations ?? []).find((c) => c.id === args.p_conversation_id);
      if (!conversa || (args.p_enforce_expected && conversa.assigned_to_user_id !== args.p_expected_assignee)) {
        return Promise.resolve({ data: [], error: null });
      }
      conversa.assigned_to_user_id = args.p_to_user_id;
      return Promise.resolve({ data: [conversa], error: null });
    }
    // `fn_carteira_vazia_ao_destinatario`: a conversa ainda é do destinatário e o contato não tem
    // dono. O Postgres devolve uuid em minúsculas, não o texto que recebeu.
    if (fn === "fn_carteira_vazia_ao_destinatario") {
      if (banco.deadlocks > 0) {
        banco.deadlocks--;
        return Promise.resolve({ data: null, error: { code: "40P01", message: "deadlock detected" } });
      }
      if (banco.carteiraFalha) return Promise.resolve({ data: null, error: { message: "carteira_fora_da_posse" } });
      const destinatario = String(args.p_destinatario).toLowerCase();
      const conversa = (banco.tabelas.conversations ?? []).find(
        (c) =>
          c.id === args.p_conversation &&
          c.organization_id === args.p_org &&
          String(c.assigned_to_user_id).toLowerCase() === destinatario,
      );
      const contato = (banco.tabelas.contacts ?? []).find(
        (c) => c.id === conversa?.contact_id && c.organization_id === args.p_org && c.carteira_user_id === null,
      );
      if (!contato) return Promise.resolve({ data: null, error: null });
      contato.carteira_user_id = destinatario;
      return Promise.resolve({ data: destinatario, error: null });
    }
    return Promise.resolve({ data: null, error: null });
  },
  auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } },
}));

vi.mock("@/lib/billing/planos/limites-com-cache-curto", () => ({
  limitesComCacheCurto: vi.fn(async () => ({ limites: {}, leituraFalhou: false })),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => cliente) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => cliente }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn(async () => undefined) }));
vi.mock("@/lib/mcp/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/mcp/rate-limit")>()),
  verificarTetoMcp: vi.fn(async () => undefined),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
  stageChangeReason: () => "movido",
}));
vi.mock("@/lib/mcp/auth", async (original) => ({
  ...(await original<typeof import("@/lib/mcp/auth")>()),
  validateBearerToken: vi.fn(async () => ({
    organizationId: ORG,
    role: "manager",
    actor: { type: "api_token", id: "tok-1", role: "manager" },
    apiTokenId: "tok-1",
    scopes: ["mcp:read", "mcp:write"],
  })),
}));

const { PATCH } = await import("@/app/api/v1/leads/[id]/route");
const { audit } = await import("@/lib/audit");
const { emitLeadActivity } = await import("@/lib/leads/activity-emitter");
const { pickToolsFromMcp } = await import("@/lib/ai/runtime/tools");
const { createMcpServer } = await import("@/lib/mcp/server");
const { crmAssignConversation } = await import("@/lib/mcp/tools/governance");

const lead = (id: string, contato: string, over: Linha = {}): Linha => ({
  id,
  organization_id: ORG,
  contact_id: contato,
  pipeline_id: FUNIL,
  owner_user_id: null,
  owner_agent_id: null,
  owner_kind: null,
  title: "Negócio",
  tags: [],
  custom_fields: {},
  contato_pessoal: false,
  created_at: "2026-01-01T00:00:00Z",
  ...over,
});

const negocio = () => banco.tabelas.crm_leads![0]!;
const conversa = () => banco.tabelas.conversations![0]!;
const auditadas = () => vi.mocked(audit).mock.calls.map(([a]) => a.action);

beforeEach(() => {
  vi.clearAllMocks();
  banco.tabelas = {
    organizations: [{ id: ORG, settings: {} }],
    crm_leads: [
      lead(LEAD, CONTATO),
      lead(LEAD_DE_OUTRO_CONTATO, OUTRO_CONTATO),
      lead(LEAD_DE_OUTRA_ORG, CONTATO, { organization_id: OUTRA_ORG }),
    ],
    contacts: [
      {
        id: CONTATO,
        organization_id: ORG,
        is_personal: false,
        is_merged_into: null,
        carteira_user_id: null,
        tags: [],
      },
    ],
    user_organizations: [
      { user_id: VENDEDOR, organization_id: ORG, role: "agent", revoked_at: null },
      { user_id: COLEGA, organization_id: ORG, role: "agent", revoked_at: null },
      { user_id: COM_LETRAS, organization_id: ORG, role: "agent", revoked_at: null },
      { user_id: NAO_RECEBE, organization_id: ORG, role: "agent", revoked_at: null, recebe_atendimento: false },
    ],
    conversations: [{ id: CONV, organization_id: ORG, contact_id: CONTATO, assigned_to_user_id: null }],
  };
  banco.updates = [];
  banco.rpcs = [];
  banco.antesDoUpdate = null;
  banco.carteiraFalha = false;
  banco.deadlocks = 0;
  banco.rpcQueFalha = null;
  banco.leituraQueFalha = null;
  banco.falhaEm = null;
  banco.execucoes = 0;
});

async function patch(corpo: unknown) {
  const res = await PATCH(
    new NextRequest(`http://localhost/api/v1/leads/${LEAD}`, {
      method: "PATCH",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json", authorization: "Bearer dsk_abc_def" },
    }),
    { params: Promise.resolve({ id: LEAD }) },
  );
  return { status: res.status, corpo: (await res.json()) as { error?: { code: string; message: string } } };
}

/** O corpo cheio: um campo de cada caminho de gravação do PATCH. */
const CORPO_CHEIO = {
  owner_user_id: VENDEDOR,
  title: "Outro título",
  custom_fields: { origem: "integração" },
  tags_adicionar: ["nova"],
};

function esperaNadaGravado() {
  expect(banco.updates).toEqual([]);
  expect(banco.rpcs.map((r) => r.fn).filter((f) => f !== "fn_service_observe_command")).toEqual([]);
  expect(emitLeadActivity).not.toHaveBeenCalled();
  expect(audit).not.toHaveBeenCalled();
  expect(negocio().title).toBe("Negócio");
}

describe("PATCH /api/v1/leads/{id} — expected_owner_user_id", () => {
  it.each([
    ["esperava sem dono, tem dono", COLEGA, null],
    ["esperava um dono, tem outro", COLEGA, VENDEDOR],
    ["esperava um dono, está sem", null, COLEGA],
  ])("%s: 409 owner_conflict e NADA do corpo é gravado", async (_nome, atual, esperado) => {
    negocio().owner_user_id = atual;
    const r = await patch({ ...CORPO_CHEIO, expected_owner_user_id: esperado });
    expect(r.status).toBe(409);
    expect(r.corpo.error).toMatchObject({
      code: "owner_conflict",
      message: "O responsável por este negócio mudou. Nada foi gravado.",
    });
    expect(negocio().owner_user_id).toBe(atual);
    esperaNadaGravado();
  });

  it.each([
    ["sem dono", null],
    ["com dono", COLEGA],
  ])("corrida (%s): alguém assume entre a leitura e o UPDATE → 409, sem gravar nada", async (_nome, atual) => {
    negocio().owner_user_id = atual;
    banco.antesDoUpdate = () => {
      negocio().owner_user_id = NAO_RECEBE;
    };
    const r = await patch({ ...CORPO_CHEIO, expected_owner_user_id: atual });
    expect(banco.antesDoUpdate).toBeNull(); // chegou ao UPDATE: quem recusou foi o filtro dele
    expect(r.status).toBe(409);
    expect(r.corpo.error?.code).toBe("owner_conflict");
    expect(negocio().owner_user_id).toBe(NAO_RECEBE);
    esperaNadaGravado();
  });

  it("negócio apagado entre a leitura e o UPDATE: 404, não conflito", async () => {
    banco.antesDoUpdate = () => {
      banco.tabelas.crm_leads = [];
    };
    const r = await patch({ title: "Outro título", expected_owner_user_id: null });
    expect(r.status).toBe(404);
  });

  it.each([
    ["sem dono (null)", null],
    ["o dono atual", COLEGA],
  ])("espera %s e confere: grava, e o campo não é persistido", async (_nome, atual) => {
    negocio().owner_user_id = atual;
    const r = await patch({ owner_user_id: VENDEDOR, title: "Outro título", expected_owner_user_id: atual });
    expect(r.status).toBe(200);
    expect(negocio()).toMatchObject({ owner_user_id: VENDEDOR, title: "Outro título" });
    expect(negocio()).not.toHaveProperty("expected_owner_user_id");
    expect(auditadas()).toEqual(["lead.updated"]);
  });

  it.each([
    ["o esperado era ninguém", null, VENDEDOR],
    ["o esperado era outra pessoa", COLEGA, VENDEDOR],
    ["soltar um negócio que já está sem dono", COLEGA, null],
  ])("quem está já é o pedido (%s): sem conflito, e os outros campos entram", async (_nome, esperado, pedido) => {
    negocio().owner_user_id = pedido;
    const r = await patch({ owner_user_id: pedido, title: "Outro título", expected_owner_user_id: esperado });
    expect(r.status).toBe(200);
    expect(negocio()).toMatchObject({ owner_user_id: pedido, title: "Outro título" });
  });

  it("corrida: o mesmo pedido já valeu entre a leitura e o UPDATE → sem conflito", async () => {
    banco.antesDoUpdate = () => {
      negocio().owner_user_id = VENDEDOR;
    };
    const r = await patch({ owner_user_id: VENDEDOR, title: "Outro título", expected_owner_user_id: null });
    expect(banco.antesDoUpdate).toBeNull();
    expect(r.status).toBe(200);
    expect(negocio()).toMatchObject({ owner_user_id: VENDEDOR, title: "Outro título" });
  });

  it("sem owner_user_id no corpo vale só o esperado", async () => {
    negocio().owner_user_id = COLEGA;
    const r = await patch({ title: "Outro título", expected_owner_user_id: null });
    expect(r.status).toBe(409);
    esperaNadaGravado();
  });

  it.each([
    ["atribuir esperando ninguém", { owner_user_id: VENDEDOR, expected_owner_user_id: null }, null],
    ["soltar esperando ninguém", { owner_user_id: null, expected_owner_user_id: null }, null],
    ["soltar esperando uma pessoa", { owner_user_id: null, expected_owner_user_id: COLEGA }, null],
    ["pessoa e agente na mesma linha", { title: "Outro título", expected_owner_user_id: COLEGA }, COLEGA],
  ])("negócio de um agente de IA tem dono (%s): 409, na leitura e na corrida", async (_nome, corpo, pessoa) => {
    Object.assign(negocio(), { owner_user_id: pessoa, owner_agent_id: AGENTE_IA });
    expect((await patch(corpo)).status).toBe(409);
    esperaNadaGravado();

    // O agente assume entre a leitura e o UPDATE.
    Object.assign(negocio(), { owner_user_id: corpo.expected_owner_user_id, owner_agent_id: null });
    banco.antesDoUpdate = () => {
      Object.assign(negocio(), { owner_user_id: pessoa, owner_agent_id: AGENTE_IA });
    };
    expect((await patch(corpo)).status).toBe(409);
    expect(banco.antesDoUpdate).toBeNull();
    expect(negocio().owner_agent_id).toBe(AGENTE_IA);
    esperaNadaGravado();
  });

  it("uuid em maiúsculas é o mesmo dono: não dá conflito, e grava em minúsculas", async () => {
    negocio().owner_user_id = COM_LETRAS;
    const r = await patch({ title: "Outro título", expected_owner_user_id: COM_LETRAS.toUpperCase() });
    expect(r.status).toBe(200);
    negocio().owner_user_id = null;
    expect((await patch({ owner_user_id: COM_LETRAS.toUpperCase() })).status).toBe(200);
    expect(negocio().owner_user_id).toBe(COM_LETRAS);
  });

  it.each([
    ["a leitura", 1],
    ["o UPDATE", 2],
    ["a releitura", 3],
  ])("falha do banco: %s: 500 sem o texto do banco", async (_nome, vez) => {
    banco.falhaEm = vez;
    // Para chegar à releitura, o UPDATE precisa não achar o dono esperado.
    if (vez === 3) banco.antesDoUpdate = () => Object.assign(negocio(), { owner_user_id: COLEGA });
    const r = await patch({ title: "Outro título", expected_owner_user_id: null });
    expect(banco.execucoes).toBe(vez);
    expect(r.status).toBe(500);
    expect(r.corpo.error?.code).toBe("internal_error");
    expect(JSON.stringify(r.corpo)).not.toContain("segredo_interno");
  });

  it.each<[string, { rpc?: string; leitura?: { tabela: string; vez: number } }, Linha]>([
    ["gravar os campos personalizados", { rpc: "fn_lead_anotar_campos" }, { custom_fields: { origem: "x" } }],
    ["gravar as etiquetas", { rpc: "fn_contato_adicionar_etiquetas" }, { tags_adicionar: ["nova"] }],
    ["ler as etiquetas do contato", { leitura: { tabela: "contacts", vez: 2 } }, { tags_adicionar: ["nova"] }],
    ["conferir o responsável", { leitura: { tabela: "user_organizations", vez: 1 } }, { owner_user_id: VENDEDOR }],
    ["conferir o agente", { leitura: { tabela: "ai_agents", vez: 1 } }, { owner_agent_id: AGENTE_IA }],
    ["conferir o contato novo", { leitura: { tabela: "contacts", vez: 1 } }, { contact_id: OUTRO_CONTATO }],
    ["conferir se é pessoal", { leitura: { tabela: "contacts", vez: 1 } }, { title: "Outro título" }],
    ["montar a resposta", { leitura: { tabela: "contacts", vez: 2 } }, { title: "Outro título" }],
  ])("falha do banco ao %s: 500 sem o texto do banco, na API e no MCP", async (_nome, falha, corpo) => {
    const injetar = () => {
      banco.rpcQueFalha = falha.rpc ?? null;
      banco.leituraQueFalha = falha.leitura ? { ...falha.leitura } : null;
    };
    const falhou = () => {
      if (falha.rpc) expect(banco.rpcs.map((r) => r.fn)).toContain(falha.rpc);
      else expect(banco.leituraQueFalha?.vez).toBe(0);
    };
    injetar();
    const r = await patch(corpo);
    falhou();
    expect(r.status).toBe(500);
    expect(r.corpo.error).toMatchObject({ code: "internal_error", message: "internal_error" });

    // O MCP não edita etiqueta por diferença nem troca o contato: só os corpos que ele aceita.
    if ("tags_adicionar" in corpo || "contact_id" in corpo) return;
    injetar();
    expect(await chamar("crm_update_lead", { lead_id: LEAD, ...corpo })).toEqual({
      erro: true,
      texto: "internal_error",
    });
    falhou();
  });

  it("omitido: troca o dono como sempre, sem conferir (nem na corrida)", async () => {
    negocio().owner_user_id = COLEGA;
    banco.antesDoUpdate = () => {
      negocio().owner_user_id = NAO_RECEBE;
    };
    const r = await patch({ owner_user_id: VENDEDOR });
    expect(r.status).toBe(200);
    expect(negocio().owner_user_id).toBe(VENDEDOR);
  });

  it("quem não recebe atendimento segue recusado, mesmo com o dono esperado certo", async () => {
    const r = await patch({ owner_user_id: NAO_RECEBE, expected_owner_user_id: null });
    expect(r.status).toBe(422);
    esperaNadaGravado();
  });
});

async function chamar(nome: string, argumentos: Record<string, unknown>, papel = "manager") {
  const server = createMcpServer(
    {
      organizationId: ORG,
      role: papel,
      actor: { type: "api_token", id: "tok-1", role: papel },
      apiTokenId: "tok-1",
      scopes: ["mcp:read", "mcp:write"],
    } as never,
    "req-1",
  );
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(doServidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(doCliente);
  const res = (await client.callTool({ name: nome, arguments: argumentos })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  await client.close();
  return { erro: res.isError === true, texto: res.content[0]!.text };
}

describe("crm_update_lead — expected_owner_user_id, pelo servidor MCP", () => {
  const editar = (extra: Record<string, unknown> = {}) =>
    chamar("crm_update_lead", { lead_id: LEAD, ...CORPO_DO_MCP, ...extra });
  const CORPO_DO_MCP = { owner_user_id: VENDEDOR, title: "Outro título", custom_fields: { origem: "x" } };

  it.each([
    ["esperava sem dono, tem dono", COLEGA, null],
    ["esperava um dono, está sem", null, COLEGA],
  ])("%s: owner_conflict, sem gravar nada", async (_nome, atual, esperado) => {
    negocio().owner_user_id = atual;
    expect(await editar({ expected_owner_user_id: esperado })).toEqual({ erro: true, texto: "owner_conflict" });
    expect(negocio().owner_user_id).toBe(atual);
    esperaNadaGravado();
  });

  it("corrida: alguém assume entre a leitura e o UPDATE → owner_conflict", async () => {
    banco.antesDoUpdate = () => {
      negocio().owner_user_id = COLEGA;
    };
    expect((await editar({ expected_owner_user_id: null })).texto).toBe("owner_conflict");
    expect(banco.antesDoUpdate).toBeNull();
    esperaNadaGravado();
  });

  it("quem está já é o pedido: sem conflito, e os outros campos entram", async () => {
    negocio().owner_user_id = VENDEDOR;
    expect((await editar({ expected_owner_user_id: null })).erro).toBe(false);
    expect(negocio()).toMatchObject({ owner_user_id: VENDEDOR, title: "Outro título" });
  });

  it("confere: grava; omitido: grava sem conferir", async () => {
    expect((await editar({ expected_owner_user_id: null })).erro).toBe(false);
    expect(negocio()).toMatchObject({ owner_user_id: VENDEDOR, title: "Outro título" });
    expect(negocio()).not.toHaveProperty("expected_owner_user_id");
    negocio().owner_user_id = COLEGA;
    expect((await editar()).erro).toBe(false);
    expect(negocio().owner_user_id).toBe(VENDEDOR);
  });

  it("uuid de aterro é recusado, nunca ignorado", async () => {
    negocio().owner_user_id = COLEGA;
    const r = await editar({ expected_owner_user_id: "00000000-0000-0000-0000-000000000000" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("omita expected_owner_user_id");
    esperaNadaGravado();
  });
});

const atribuir = (extra: Record<string, unknown> = {}) =>
  chamar("crm_assign_conversation", { conversation_id: CONV, to_user_id: VENDEDOR, ...extra });

describe("crm_assign_conversation — expected_assigned_to_user_id, pelo servidor MCP", () => {
  it.each([
    ["esperava sem dono, tem dono", COLEGA, null],
    ["esperava um dono, tem outro", COLEGA, NAO_RECEBE],
    ["esperava um dono, está sem", null, COLEGA],
  ])("%s: assignment_conflict, sem gravar nem auditar", async (_nome, atual, esperado) => {
    conversa().assigned_to_user_id = atual;
    expect(await atribuir({ expected_assigned_to_user_id: esperado })).toEqual({
      erro: true,
      texto: "assignment_conflict",
    });
    expect(conversa().assigned_to_user_id).toBe(atual);
    expect(banco.rpcs).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    ["sem dono", null],
    ["o dono atual", COLEGA],
  ])("espera %s e confere: atribui", async (_nome, atual) => {
    conversa().assigned_to_user_id = atual;
    const r = await atribuir({ expected_assigned_to_user_id: atual });
    expect(JSON.parse(r.texto)).toMatchObject({ assigned: true, idempotent: false });
    expect(conversa().assigned_to_user_id).toBe(VENDEDOR);
    expect(auditadas()).toEqual(["conversation.transferred"]);
  });

  it("devolver à fila só se ainda for de quem eu vi", async () => {
    conversa().assigned_to_user_id = COLEGA;
    const devolver = (esperado: string) =>
      chamar("crm_assign_conversation", {
        conversation_id: CONV,
        to_user_id: null,
        reason: "release",
        expected_assigned_to_user_id: esperado,
      });
    expect((await devolver(VENDEDOR)).texto).toBe("assignment_conflict");
    expect(conversa().assigned_to_user_id).toBe(COLEGA);
    expect((await devolver(COLEGA)).erro).toBe(false);
    expect(conversa().assigned_to_user_id).toBeNull();
  });

  it("omitido: transfere de quem estiver, como sempre", async () => {
    conversa().assigned_to_user_id = COLEGA;
    expect((await atribuir()).erro).toBe(false);
    expect(conversa().assigned_to_user_id).toBe(VENDEDOR);
  });

  it("repetir o pedido que já valeu é sucesso idempotente, mesmo com o esperado divergindo", async () => {
    await atribuir({ expected_assigned_to_user_id: null });
    vi.mocked(audit).mockClear();
    const r = await atribuir({ expected_assigned_to_user_id: null });
    expect(JSON.parse(r.texto)).toMatchObject({ assigned: true, idempotent: true });
    expect(audit).not.toHaveBeenCalled();
  });

  // Num campo opcional a higiene da fronteira APAGA o uuid de aterro; aqui isso
  // transformaria "confira" em "não confira".
  it("uuid de aterro no dono esperado é recusado, nunca ignorado", async () => {
    conversa().assigned_to_user_id = COLEGA;
    const r = await atribuir({ expected_assigned_to_user_id: "00000000-0000-0000-0000-000000000000" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("omita expected_assigned_to_user_id");
    expect(conversa().assigned_to_user_id).toBe(COLEGA);
  });
});

describe("crm_assign_conversation — a carteira vazia vai para o destinatário", () => {
  const contato = () => banco.tabelas.contacts![0]!;
  const ligar = () => {
    banco.tabelas.organizations = [
      { id: ORG, settings: { routing: { integration_assign_fills_empty_carteira: true } } },
    ];
  };
  const pediuCarteira = () => banco.rpcs.some((r) => r.fn === "fn_carteira_vazia_ao_destinatario");

  it("ligada: grava o destinatário, com a chave como autora", async () => {
    ligar();
    expect((await atribuir()).erro).toBe(false);
    expect(contato().carteira_user_id).toBe(VENDEDOR);
    expect(vi.mocked(audit).mock.calls.map(([a]) => a)).toContainEqual(
      expect.objectContaining({
        action: "contact.carteira_changed",
        organizationId: ORG,
        actorUserId: null,
        actorApiTokenId: "tok-1",
      }),
    );
  });

  it("desligada (padrão): atribui e a carteira continua vazia", async () => {
    expect((await atribuir()).erro).toBe(false);
    expect(conversa().assigned_to_user_id).toBe(VENDEDOR);
    expect(contato().carteira_user_id).toBeNull();
  });

  it.each([
    ["agent", false],
    ["ai_operator", false],
    ["manager", true],
    ["admin", true],
  ])("chave com papel %s: atribui a conversa, e a carteira muda = %s", async (papel, muda) => {
    ligar();
    const r = await chamar("crm_assign_conversation", { conversation_id: CONV, to_user_id: VENDEDOR }, papel);
    expect(r.erro).toBe(false);
    expect(conversa().assigned_to_user_id).toBe(VENDEDOR);
    expect(contato().carteira_user_id).toBe(muda ? VENDEDOR : null);
  });

  it("to_user_id em maiúsculas: a carteira é gravada e a auditoria dela sai", async () => {
    ligar();
    expect((await atribuir({ to_user_id: COM_LETRAS.toUpperCase() })).erro).toBe(false);
    expect(contato().carteira_user_id).toBe(COM_LETRAS);
    expect(auditadas()).toContain("contact.carteira_changed");
    // E a repetição, também em maiúsculas, é reconhecida como o mesmo dono.
    const r = await atribuir({
      to_user_id: COM_LETRAS.toUpperCase(),
      expected_assigned_to_user_id: COM_LETRAS.toUpperCase(),
    });
    expect(JSON.parse(r.texto)).toMatchObject({ idempotent: true });
  });

  it("conversa que já é do destinatário: a repetição preenche, sem nova atribuição", async () => {
    ligar();
    conversa().assigned_to_user_id = VENDEDOR;
    const r = await atribuir({ expected_assigned_to_user_id: VENDEDOR });
    expect(JSON.parse(r.texto)).toMatchObject({ assigned: true, idempotent: true });
    expect(contato().carteira_user_id).toBe(VENDEDOR);
    expect(banco.rpcs.map((c) => c.fn)).toEqual(["fn_carteira_vazia_ao_destinatario"]);
  });

  it("conflito de responsável: a carteira não muda", async () => {
    ligar();
    conversa().assigned_to_user_id = COLEGA;
    expect((await atribuir({ expected_assigned_to_user_id: null })).texto).toBe("assignment_conflict");
    expect(pediuCarteira()).toBe(false);
  });

  it.each([
    ["carteira de outra pessoa", { carteira_user_id: COLEGA }],
    ["contato pessoal", { is_personal: true }],
    ["contato mesclado", { is_merged_into: OUTRO_CONTATO }],
    ["contato de outra organização", { organization_id: OUTRA_ORG }],
  ])("%s: não muda", async (_nome, over) => {
    ligar();
    Object.assign(contato(), over);
    const antes = contato().carteira_user_id;
    expect((await atribuir()).erro).toBe(false);
    expect(contato().carteira_user_id).toBe(antes);
    expect(pediuCarteira()).toBe(false);
  });

  it("a opção ligada em outra organização não vale nesta", async () => {
    banco.tabelas.organizations!.unshift({
      id: OUTRA_ORG,
      settings: { routing: { integration_assign_fills_empty_carteira: true } },
    });
    await atribuir();
    expect(pediuCarteira()).toBe(false);
  });

  it("devolver à fila não mexe na carteira", async () => {
    ligar();
    conversa().assigned_to_user_id = COLEGA;
    expect((await atribuir({ to_user_id: null, reason: "release" })).erro).toBe(false);
    expect(pediuCarteira()).toBe(false);
  });

  it("falha na carteira não derruba a atribuição", async () => {
    ligar();
    banco.carteiraFalha = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await atribuir();
    expect(JSON.parse(r.texto)).toMatchObject({ assigned: true, idempotent: false });
    expect(conversa().assigned_to_user_id).toBe(VENDEDOR);
    expect(contato().carteira_user_id).toBeNull();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  const tentativas = () => banco.rpcs.filter((r) => r.fn === "fn_carteira_vazia_ao_destinatario").length;

  it("deadlock na primeira tentativa: tenta de novo uma vez e grava", async () => {
    ligar();
    banco.deadlocks = 1;
    expect((await atribuir()).erro).toBe(false);
    expect(tentativas()).toBe(2);
    expect(contato().carteira_user_id).toBe(VENDEDOR);
    expect(auditadas()).toContain("contact.carteira_changed");
  });

  it("dois deadlocks: para na segunda, a conversa fica atribuída e a carteira vazia", async () => {
    ligar();
    banco.deadlocks = 5;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await atribuir();
    expect(JSON.parse(r.texto)).toMatchObject({ assigned: true, idempotent: false });
    expect(tentativas()).toBe(2);
    expect(conversa().assigned_to_user_id).toBe(VENDEDOR);
    expect(contato().carteira_user_id).toBeNull();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("outro erro não é repetido", async () => {
    ligar();
    banco.carteiraFalha = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await atribuir()).erro).toBe(false);
    expect(tentativas()).toBe(1);
    log.mockRestore();
  });

  it("o turno do agente de IA do CRM não aciona; a chave que age como agente aciona", async () => {
    ligar();
    // O que o turno monta (`pickToolsFromMcp`): ator de IA e NENHUM escopo de token.
    const turno = {
      organizationId: ORG,
      role: "manager",
      actor: { type: "ai_agent", id: "run-1", role: "manager" },
      apiTokenId: "tok-1",
      requestId: "req-1",
      supabase: cliente,
    };
    const pedido = { conversation_id: CONV, to_user_id: VENDEDOR, reason: "transfer" };
    await crmAssignConversation.handler(pedido as never, turno as never);
    expect(conversa().assigned_to_user_id).toBe(VENDEDOR);
    expect(pediuCarteira()).toBe(false);

    await crmAssignConversation.handler(
      pedido as never,
      { ...turno, tokenScopes: ["mcp:write", "actor:ai_agent"] } as never,
    );
    expect(contato().carteira_user_id).toBe(VENDEDOR);
  });
});

describe("crm_list_leads — contact_id", () => {
  const ids = async (args: Record<string, unknown>) =>
    (JSON.parse((await chamar("crm_list_leads", args)).texto) as { leads: Linha[] }).leads.map((l) => l.id);

  it("só os negócios do contato, e nunca o de outra organização", async () => {
    expect(await ids({ contact_id: CONTATO })).toEqual([LEAD]);
  });

  it.each(["00000000-0000-0000-0000-000000000000", "ffffffff-ffff-ffff-ffff-ffffffffffff"])(
    "id de aterro (%s) vindo de fora é recusado, nunca vira 'todos'",
    async (aterro) => {
      const r = await chamar("crm_list_leads", { contact_id: aterro });
      expect(r.erro).toBe(true);
      expect(r.texto).toContain("omita o campo");
    },
  );

  it("no turno do agente o aterro é ignorado e o contato do turno vence", async () => {
    const quem = {
      organizationId: ORG,
      role: "ai_operator",
      actor: { type: "ai_agent", id: "run-1", role: "ai_operator" },
      apiTokenId: "tok-1",
    };
    const tools = await pickToolsFromMcp({
      supabase: cliente,
      toolIds: ["crm_list_leads"],
      pipelineIds: [FUNIL],
      auth: { ...quem, scopes: ["mcp:read"] },
      ctx: { ...quem, requestId: "req-1", supabase: cliente },
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      contatoDoTurno: CONTATO,
      // Só o operador monta a listagem no turno; o conversador nem a recebe (D-096).
      papelDoTurno: "operador",
    } as never);
    const saida = await (tools.crm_list_leads as never as { execute: (a: unknown, o: unknown) => Promise<unknown> })
      .execute({ contact_id: "00000000-0000-0000-0000-000000000000", limit: 20 }, { toolCallId: "t", messages: [] });
    const texto = JSON.stringify(saida);
    expect(texto).toContain(LEAD);
    expect(texto).not.toContain(LEAD_DE_OUTRO_CONTATO);
  });

  it("omitido: todos os da organização, como antes", async () => {
    expect(await ids({})).toEqual([LEAD, LEAD_DE_OUTRO_CONTATO]);
  });
});
