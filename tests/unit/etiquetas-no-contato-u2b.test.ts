// @vitest-environment node
/**
 * PARTE 2b DA UNIFICAÇÃO DAS ETIQUETAS NO CONTATO — os escritores que sobravam.
 *
 * Todo lugar que põe (ou tira) etiqueta a partir de um NEGÓCIO com contato grava
 * no CONTATO, só o que pediu: a automação visual (o bloqueador — ela montava a
 * lista de `crm_leads.tags` e o PATCH apagava as do contato), a porta das
 * etiquetas da IA (`aplicarEtiquetas`), a regra antiga (`add_tag`) e o
 * recadastro por webhook. Negócio sem contato segue no caminho antigo. E uma
 * escrita (dois eventos) não inicia a mesma automação duas vezes; planilha não
 * dispara nada.
 *
 * O banco é falso, mas as funções `fn_contato_*` têm a semântica do SQL, e o
 * módulo do contato roda DE VERDADE (nada dele é dublê).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

interface Evento {
  type: string;
  entity_kind: string;
  entity_id: string | null;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
}

function bancoFalso(semente: Record<string, Linha[]>) {
  const tabelas: Record<string, Linha[]> = JSON.parse(JSON.stringify(semente));
  const eventos: Evento[] = [];
  const rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const escritas: Array<{ tabela: string; op: "update" | "insert"; valores: Linha }> = [];

  const from = (tabela: string) => {
    const filtros: Array<(r: Linha) => boolean> = [];
    let op: "select" | "update" | "insert" | "delete" = "select";
    let valores: Linha = {};
    const linhas = () => (tabelas[tabela] ??= []);
    const alvo = () => linhas().filter((r) => filtros.every((f) => f(r)));
    const executar = (): Linha[] => {
      if (op === "update") {
        const afetadas = alvo();
        for (const r of afetadas) Object.assign(r, valores);
        escritas.push({ tabela, op, valores });
        return afetadas.map((r) => ({ ...r }));
      }
      if (op === "insert") {
        const nova = { id: `novo-${linhas().length + 1}`, ...valores };
        linhas().push(nova);
        escritas.push({ tabela, op, valores });
        return [{ ...nova }];
      }
      if (op === "delete") {
        const fora = alvo();
        tabelas[tabela] = linhas().filter((r) => !fora.includes(r));
        return fora;
      }
      return alvo().map((r) => ({ ...r }));
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => (filtros.push((r) => r[c] === v), q),
      neq: (c: string, v: unknown) => (filtros.push((r) => r[c] !== v), q),
      in: (c: string, vs: unknown[]) => (filtros.push((r) => vs.includes(r[c])), q),
      is: (c: string, v: unknown) => (filtros.push((r) => (r[c] ?? null) === v), q),
      not: () => q,
      order: () => q,
      limit: () => q,
      range: () => q,
      update: (v: Linha) => ((op = "update"), (valores = v), q),
      insert: (v: Linha) => ((op = "insert"), (valores = v), q),
      delete: () => ((op = "delete"), q),
      maybeSingle: async () => ({ data: executar()[0] ?? null, error: null }),
      single: async () => {
        const d = executar()[0];
        return d ? { data: d, error: null } : { data: null, error: { message: "sem linha", code: "PGRST116" } };
      },
      then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
        Promise.resolve({ data: executar(), error: null }).then(ok, erro),
    };
    return q;
  };

  const contato = (org: unknown, id: unknown) =>
    (tabelas.contacts ?? []).find((c) => c.organization_id === org && c.id === id);
  const chave = (t: string) => t.trim().toLowerCase();

  const rpc = (nome: string, args: Record<string, unknown>) => {
    rpcs.push({ nome, args });
    let data: unknown = null;
    if (nome === "emit_event") {
      eventos.push({
        type: args.p_event_type as string,
        entity_kind: args.p_entity_kind as string,
        entity_id: (args.p_entity_id as string | null) ?? null,
        payload: args.p_payload as Record<string, unknown>,
        metadata: args.p_metadata as Record<string, unknown>,
      });
    } else if (nome === "fn_contato_adicionar_etiquetas") {
      // 0682: texto EXATO, sem normalizar.
      const c = contato(args.p_org, args.p_contato);
      if (c) {
        const antes = (c.tags as string[] | null) ?? [];
        const adicionadas = (args.p_etiquetas as string[]).filter((t) => !antes.includes(t));
        c.tags = [...antes, ...adicionadas];
        data = { tags: c.tags, adicionadas };
      }
    } else if (nome === "fn_contato_remover_etiquetas") {
      // 1180: sem caixa e sem espaço nas pontas.
      const c = contato(args.p_org, args.p_contato);
      if (c) {
        const pedidas = (args.p_etiquetas as string[]).map(chave);
        const antes = (c.tags as string[] | null) ?? [];
        const removidas = antes.filter((t) => pedidas.includes(chave(t)));
        c.tags = antes.filter((t) => !pedidas.includes(chave(t)));
        data = { tags: c.tags, removidas };
      }
    } else if (nome === "fn_lead_anotar_campos") {
      data = {};
    }
    return Promise.resolve({ data, error: null });
  };

  return { cliente: { from, rpc }, tabelas, eventos, rpcs, escritas };
}

type Banco = ReturnType<typeof bancoFalso>;

vi.mock("@/lib/atendimento/origem", () => ({ observeServiceOrigin: vi.fn(async () => "humano") }));
vi.mock("@/lib/atendimento/origem-automacao", () => ({ originFromAutomationEvent: vi.fn(async () => "automacao") }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: vi.fn(() => false) }));
vi.mock("@/lib/leads/activity-emitter", async (orig) => ({
  ...((await orig()) as object),
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));

import {
  alterarEtiquetasPeloNegocio,
  adicionarEtiquetasAoContato,
  parDeEventosDeEtiqueta,
} from "@/lib/tags/etiquetas-do-contato";
import { criarExecutorDeEfeitos, executarOperacoes, type Contexto } from "@/lib/automacoes/efeitos";
import { aplicarEtiquetas } from "@/lib/tags/aplicar-etiquetas";
import { mesclarTagsNoLead } from "@/lib/webhooks/recadastro";
import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/add-tag";
import { automacaoQueCausou, execucaoQueCausou, fatosDoEvento } from "@/lib/automacoes/gatilhos";
import { escritaGemeaIniciaPeloNegocio } from "@/lib/automacoes/gatilhos.handler";
import { runAutomationForEvent } from "@/lib/automation/engine";
import { ORIGEM_DA_PLANILHA } from "@/lib/leads/planilha";
import type { EventRow } from "@/lib/event-log/dispatcher";
import type { ActionCtx } from "@/lib/automation/types";
import type { AutomacaoTriggerConfig } from "@/lib/automacoes/schemas";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONTATO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const LEAD = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const LEAD_SEM_CONTATO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3";
const POINTER = "11111111-1111-4111-8111-111111111111";
const EXECUCAO = "22222222-2222-4222-8222-222222222222";

function montar(o: { contato?: string[]; negocio?: string[]; anonimizado?: boolean; status?: string } = {}): Banco {
  return bancoFalso({
    contacts: [{ id: CONTATO, organization_id: ORG, tags: o.contato ?? [], is_anonymized: o.anonimizado ?? false }],
    crm_leads: [
      { id: LEAD, organization_id: ORG, contact_id: CONTATO, tags: o.negocio ?? [], status: o.status ?? "open" },
      { id: LEAD_SEM_CONTATO, organization_id: ORG, contact_id: null, tags: ["velha"], status: "open" },
    ],
  });
}
const doContato = (b: Banco) => b.tabelas.contacts![0]!.tags as string[];
const doNegocio = (b: Banco, id = LEAD) => b.tabelas.crm_leads!.find((l) => l.id === id)!.tags as string[];
const escritasNoNegocio = (b: Banco) => b.escritas.filter((e) => e.tabela === "crm_leads" && "tags" in e.valores);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("alterarEtiquetasPeloNegocio — a porta dos escritores", () => {
  it("com contato: acrescenta no contato só o que a lista EFETIVA não tem; a coluna do negócio fica intacta", async () => {
    const b = montar({ contato: ["vip"], negocio: ["Antiga"] });
    const r = await alterarEtiquetasPeloNegocio({
      supabase: b.cliente as never,
      organizationId: ORG,
      leadId: LEAD,
      adicionar: ["antiga", "Quente"],
      remover: [],
    });
    expect(r.caminho).toBe("contato");
    expect(doContato(b)).toEqual(["vip", "quente"]);
    expect(doNegocio(b)).toEqual(["Antiga"]);
    expect(escritasNoNegocio(b)).toHaveLength(0);
    // "antiga" (já na coluna do negócio) não volta a disparar "ganhou etiqueta".
    // O do negócio sai PRIMEIRO (o do contato cede a vez a ele, pelo `par_lead_id`).
    expect(b.eventos.map((e) => [e.type, e.payload.added_tags])).toEqual([
      ["lead.tag_added", ["quente"]],
      ["contact.tag_added", ["quente"]],
    ]);
  });

  it("sem contato: não grava nada e devolve a coluna crua para o caminho antigo", async () => {
    const b = montar();
    const r = await alterarEtiquetasPeloNegocio({
      supabase: b.cliente as never,
      organizationId: ORG,
      leadId: LEAD_SEM_CONTATO,
      adicionar: ["x"],
      remover: [],
    });
    expect(r).toEqual({ caminho: "sem_contato", tagsDoNegocio: ["velha"] });
    expect(b.escritas).toHaveLength(0);
    expect(b.eventos).toHaveLength(0);
  });

  it("contato anonimizado (LGPD): não ganha etiqueta e não sai evento", async () => {
    const b = montar({ anonimizado: true });
    const r = await adicionarEtiquetasAoContato({
      supabase: b.cliente as never,
      organizationId: ORG,
      contactId: CONTATO,
      tags: ["vip"],
    });
    expect(r.adicionadas).toEqual([]);
    expect(doContato(b)).toEqual([]);
    expect(b.eventos).toHaveLength(0);
    expect(b.rpcs.some((c) => c.nome === "fn_contato_adicionar_etiquetas")).toBe(false);
  });
});

function pedidoDaAutomacao(acao: Record<string, unknown>) {
  return {
    enrollment: { id: EXECUCAO, organization_id: ORG, contact_id: CONTATO, pointer_id: POINTER },
    node: {
      id: "acao-1",
      type: "crm_action",
      label: "Tags",
      position: { x: 0, y: 0 },
      config: { actions: [acao], on_error: "route" },
    },
    fatos: {
      contato: { id: CONTATO, name: "Maria", email: null, phone_number: null, birthdate: null, tags: [], custom_fields: {} },
      // A foto dos fatos traz a coluna crua (vazia): montar a lista a partir dela
      // e mandá-la pelo PATCH era o que apagava as etiquetas do contato.
      negocio: { id: LEAD, tags: [], owner_user_id: null },
      negocios: [],
      vars: {},
    },
    chave: "acao-1:1",
  } as never;
}

describe("automação visual — alterar o valor de um negócio com vendas registradas (1305)", () => {
  it("o valor é pulado e dito no histórico; os outros campos da ação são gravados", async () => {
    const b = montar();
    const linha = b.tabelas.crm_leads!.find((l) => l.id === LEAD)!;
    Object.assign(linha, { value_cents: 10_000, valor_pelas_vendas: true, title: "Antes" });
    const alterar = (key: string, value: string) =>
      ({ target: { scope: "lead", key }, op: "set", value }) as never;
    const r = await executarOperacoes(contextoDasOperacoes(b), [alterar("title", "Depois"), alterar("value_cents", "500")]);
    expect(r).toMatchObject({ ok: true, detalhe: { pulados: ["value_cents"] } });
    expect(linha).toMatchObject({ title: "Depois", value_cents: 10_000 });
  });
});

describe("automação visual — add_tags / remove_tags com alvo negócio (o bloqueador)", () => {
  it("add_tags num negócio com contato: só a tag da regra entra no contato; nenhuma do contato sai", async () => {
    const b = montar({ contato: ["vip", "cliente"] });
    const executor = criarExecutorDeEfeitos(b.cliente as never, { podeProduzir: async () => true });
    const r = await executor.executar(pedidoDaAutomacao({ type: "add_tags", target: "lead", tags: ["Quente"] }));
    expect(r.desfecho).toEqual({ ok: true });
    expect(doContato(b)).toEqual(["vip", "cliente", "quente"]);
    expect(escritasNoNegocio(b)).toHaveLength(0);
    // O anti-laço das automações reconhece a causa nos DOIS eventos do par.
    const par = b.eventos.filter((e) => e.type.endsWith("tag_added"));
    expect(par).toHaveLength(2);
    for (const ev of par) {
      expect(automacaoQueCausou({ metadata: ev.metadata } as never)).toBe(POINTER);
      expect(execucaoQueCausou({ metadata: ev.metadata } as never)).toBe(EXECUCAO);
    }
  });

  it("remove_tags num negócio com contato: tira só a tag pedida do contato, sem evento", async () => {
    const b = montar({ contato: ["vip", "frio"] });
    const executor = criarExecutorDeEfeitos(b.cliente as never, { podeProduzir: async () => true });
    const r = await executor.executar(pedidoDaAutomacao({ type: "remove_tags", target: "lead", tags: ["FRIO"] }));
    expect(r.desfecho).toEqual({ ok: true });
    expect(doContato(b)).toEqual(["vip"]);
    expect(b.eventos.filter((e) => e.type.endsWith("tag_added"))).toHaveLength(0);
  });

  it("a tag já está no contato: sem_mudanca, nada gravado", async () => {
    const b = montar({ contato: ["quente"] });
    const executor = criarExecutorDeEfeitos(b.cliente as never, { podeProduzir: async () => true });
    const r = await executor.executar(pedidoDaAutomacao({ type: "add_tags", target: "lead", tags: ["quente"] }));
    expect(r.detalhes?.[0]).toMatchObject({ resultado: "sem_mudanca", ok: true });
    expect(b.rpcs.some((c) => c.nome.startsWith("fn_contato"))).toBe(false);
  });
});

describe("aplicarEtiquetas (crm_manage_tags e aprovação de sugestão) — alvo negócio", () => {
  const base = {
    organizationId: ORG,
    requestId: "req-1",
    actor: { type: "ai_agent", id: "run-1", agent_id: "ag-1" } as never,
    apiTokenId: null,
    alvo: "lead" as const,
    via: "mcp" as const,
  };

  it("com contato: add vai para o contato (par de eventos), remove tira só a pedida; devolve a lista efetiva", async () => {
    const b = montar({ contato: ["vip", "frio"], negocio: ["do-negocio"] });
    const r = await aplicarEtiquetas({
      ...base,
      supabase: b.cliente as never,
      alvoId: LEAD,
      adicionar: ["quente"],
      remover: ["frio"],
    });
    expect(doContato(b)).toEqual(["vip", "quente"]);
    expect(doNegocio(b)).toEqual(["do-negocio"]);
    expect(escritasNoNegocio(b)).toHaveLength(0);
    expect(r).toEqual({ tags: ["vip", "quente", "do-negocio"], adicionadas: ["quente"] });
    expect(b.eventos.map((e) => e.type)).toEqual(["lead.tag_added", "contact.tag_added"]);
  });

  it("com contato: o teto de 20 é medido no CONTATO e recusa antes de gravar", async () => {
    const vinte = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const b = montar({ contato: vinte });
    await expect(
      aplicarEtiquetas({ ...base, supabase: b.cliente as never, alvoId: LEAD, adicionar: ["nova"], remover: [] }),
    ).rejects.toThrow();
    expect(doContato(b)).toHaveLength(20);
    expect(b.rpcs.some((c) => c.nome.startsWith("fn_contato"))).toBe(false);
  });

  it("controle — sem contato: grava na coluna do negócio, como sempre", async () => {
    const b = montar();
    await aplicarEtiquetas({
      ...base,
      supabase: b.cliente as never,
      alvoId: LEAD_SEM_CONTATO,
      adicionar: ["nova"],
      remover: [],
    });
    expect(doNegocio(b, LEAD_SEM_CONTATO)).toEqual(["velha", "nova"]);
    expect(doContato(b)).toEqual([]);
  });
});

describe("regra antiga (add_tag, destino card) e recadastro", () => {
  function ctxDaRegra(b: Banco, lead: Record<string, unknown>) {
    return {
      admin: b.cliente,
      organizationId: ORG,
      ruleId: "regra-1",
      ruleName: "R",
      event: { metadata: {} } as unknown as EventRow,
      context: { lead },
      requestId: "rule:regra-1",
    } as unknown as ActionCtx;
  }

  it("add_tag num negócio com contato: grava no contato, com caused_by_rule no par", async () => {
    const b = montar({ contato: ["vip"] });
    const lead = { id: LEAD, contact_id: CONTATO, tags: ["vip"] };
    const r = await getAction("add_tag")!.execute(ctxDaRegra(b, lead), { tags: ["Quente"] });
    expect(r).toMatchObject({ status: "success", detail: { added: ["quente"] } });
    expect(doContato(b)).toEqual(["vip", "quente"]);
    expect(b.rpcs.some((c) => c.nome === "fn_lead_adicionar_etiquetas")).toBe(false);
    expect(b.eventos).toHaveLength(2);
    expect(b.eventos.every((e) => e.metadata.caused_by_rule === "regra-1")).toBe(true);
    expect(lead.tags).toEqual(["vip", "quente"]);
  });

  it("recadastro num negócio aberto com contato: soma no contato, sem tocar a coluna do negócio", async () => {
    const b = montar({ contato: ["vip"], negocio: ["do-negocio"] });
    const r = await mesclarTagsNoLead(b.cliente as never, {
      organizationId: ORG,
      leadId: LEAD,
      tags: ["Do-Negocio", "evento-x"],
      sourceId: "fonte-1",
      requestId: "req-1",
      origemProvada: true,
    });
    expect(r.adicionadas).toEqual(["evento-x"]);
    expect(doContato(b)).toEqual(["vip", "evento-x"]);
    expect(escritasNoNegocio(b)).toHaveLength(0);
    expect(b.eventos[0]!.metadata).toMatchObject({
      actor_type: "webhook_source",
      actor_id: "fonte-1",
      origin_proven: true,
    });
  });

  it("recadastro num negócio fechado: não mexe em nada", async () => {
    const b = montar({ status: "won" });
    const r = await mesclarTagsNoLead(b.cliente as never, {
      organizationId: ORG,
      leadId: LEAD,
      tags: ["x"],
      sourceId: "fonte-1",
      requestId: "req-1",
      origemProvada: false,
    });
    expect(r.adicionadas).toEqual([]);
    expect(b.escritas).toHaveLength(0);
    expect(b.eventos).toHaveLength(0);
  });
});

describe("uma escrita, dois eventos: a mesma automação não inicia duas vezes", () => {
  const linhaDoContato = (par: string | null) =>
    ({
      id: "ev-1",
      organization_id: ORG,
      event_type: "contact.tag_added",
      entity_kind: "contact",
      entity_id: CONTATO,
      payload: { added_tags: ["quente"] },
      metadata: { tag_write_id: "w-1", ...(par ? { par_lead_id: par } : {}) },
    }) as unknown as EventRow;
  const cfg = (alvos: Array<"lead" | "contact">) =>
    ({ triggers: alvos.map((target) => ({ kind: "tag_added", target, tags: ["quente"] })) }) as unknown as AutomacaoTriggerConfig;

  it("gatilho no contato E no negócio: o evento do contato cede ao do negócio (que traz o lead_id)", () => {
    const row = linhaDoContato(LEAD);
    const [fato] = fatosDoEvento(row);
    expect(escritaGemeaIniciaPeloNegocio(row, fato!, cfg(["contact", "lead"]))).toBe(true);
  });

  it("só gatilho de contato: inicia pelo evento do contato", () => {
    const row = linhaDoContato(LEAD);
    const [fato] = fatosDoEvento(row);
    expect(escritaGemeaIniciaPeloNegocio(row, fato!, cfg(["contact"]))).toBe(false);
  });

  it("escrita direto no contato (sem par): inicia pelo evento do contato", () => {
    const row = linhaDoContato(null);
    const [fato] = fatosDoEvento(row);
    expect(escritaGemeaIniciaPeloNegocio(row, fato!, cfg(["contact", "lead"]))).toBe(false);
  });
});

describe("planilha importada não dispara automação nem regra (A3)", () => {
  const linha = (event_type: string, entity_kind: string) =>
    ({
      id: "ev-2",
      organization_id: ORG,
      event_type,
      entity_kind,
      entity_id: entity_kind === "contact" ? CONTATO : LEAD,
      payload: { added_tags: ["importada"] },
      metadata: { via: ORIGEM_DA_PLANILHA },
      created_at: new Date().toISOString(),
    }) as unknown as EventRow;

  it("automações: contact.tag_added e lead.tag_added da planilha não viram gatilho", () => {
    expect(fatosDoEvento(linha("contact.tag_added", "contact"))).toEqual([]);
    expect(fatosDoEvento(linha("lead.tag_added", "crm_lead"))).toEqual([]);
  });

  it("regras antigas: o evento de etiqueta da planilha é pulado antes de ler regra nenhuma", async () => {
    const semBanco = new Proxy(
      {},
      {
        get() {
          throw new Error("acesso ao banco inesperado");
        },
      },
    );
    const r = await runAutomationForEvent(semBanco as never, linha("contact.tag_added", "contact"));
    expect(r).toMatchObject({ status: "skipped", detail: "via_planilha" });
  });
});

// ---------------------------------------------------------------------------
// PARTE 2c — correções da auditoria da 2b
// ---------------------------------------------------------------------------

function contextoDasOperacoes(b: Banco, fatos: Partial<{ contato: string[]; negocio: string[] }> = {}): Contexto {
  return {
    admin: b.cliente as never,
    org: ORG,
    pointerId: POINTER,
    enrollmentId: EXECUCAO,
    chave: "op-1:1",
    contatoId: CONTATO,
    fatos: {
      contato: {
        id: CONTATO,
        name: "Maria",
        email: null,
        phone_number: null,
        birthdate: null,
        // Foto VELHA de propósito: a escrita parte do banco, nunca daqui.
        tags: fatos.contato ?? [],
        custom_fields: {},
      },
      negocio: {
        id: LEAD,
        title: "Negócio",
        pipeline_id: "funil-1",
        stage_id: "etapa-1",
        status: "open",
        value_cents: null,
        owner_user_id: null,
        source: "manual",
        tags: fatos.negocio ?? [],
        expected_close_date: null,
        custom_fields: {},
      },
      negocios: [],
      vars: {},
    },
    handler: { organization_id: ORG, actor: { type: "webhook_source", id: POINTER }, requestId: "auto:1" } as never,
    agora: new Date("2026-12-08T12:00:00Z"),
  };
}

describe("H1 — 'Alterar campo' em Negócio › Tags num negócio COM contato nunca tira etiqueta do contato", () => {
  const op = (o: "set" | "append" | "clear", value?: string) =>
    ({ target: { scope: "lead", key: "tags" }, op: o, ...(value ? { value } : {}) }) as never;

  it("set ACRESCENTA ao contato as listadas; as do contato que a lista não cita ficam", async () => {
    const b = montar({ contato: ["vip", "cliente"] });
    const r = await executarOperacoes(contextoDasOperacoes(b), [op("set", "Quente")]);
    expect(r.ok).toBe(true);
    expect(doContato(b)).toEqual(["vip", "cliente", "quente"]);
    expect(escritasNoNegocio(b)).toHaveLength(0);
  });

  it("append pelo caminho do bloco HTTP (literal) também só acrescenta", async () => {
    const b = montar({ contato: ["vip"] });
    const r = await executarOperacoes(contextoDasOperacoes(b), [op("append", "{{x}}")], true);
    expect(r.ok).toBe(true);
    expect(doContato(b)).toEqual(["vip", "{{x}}"]);
  });

  it("clear limpa só a coluna do negócio (legado); as do contato ficam", async () => {
    const b = montar({ contato: ["vip"], negocio: ["velha"] });
    const r = await executarOperacoes(contextoDasOperacoes(b, { negocio: ["velha"] }), [op("clear")]);
    expect(r.ok).toBe(true);
    expect(doNegocio(b)).toEqual([]);
    expect(doContato(b)).toEqual(["vip"]);
    expect(b.rpcs.some((c) => c.nome === "fn_contato_remover_etiquetas")).toBe(false);
  });

  it("uma operação inválida mais adiante não deixa a etiqueta gravada pela metade", async () => {
    const b = montar({ contato: ["vip"] });
    const r = await executarOperacoes(contextoDasOperacoes(b), [
      op("set", "quente"),
      { target: { scope: "var", path: "x" }, op: "set", value: "1" } as never,
    ]);
    expect(r.ok).toBe(false);
    expect(doContato(b)).toEqual(["vip"]);
  });
});

describe("Contato › Tags e o bloco de tags com alvo contato: delta contra o banco (M-a)", () => {
  it("set em Contato › Tags substitui contra o BANCO, não contra a foto velha dos fatos", async () => {
    const b = montar({ contato: ["a", "b"] });
    const r = await executarOperacoes(contextoDasOperacoes(b, { contato: ["a"] }), [
      { target: { scope: "contact", key: "tags" }, op: "set", value: "b, c" } as never,
    ]);
    expect(r.ok).toBe(true);
    expect(doContato(b)).toEqual(["b", "c"]);
  });

  it("bloco [add_tags negócio 'x', add_tags contato 'y']: o contato termina com x E y", async () => {
    const b = montar({ contato: ["vip"] });
    const executor = criarExecutorDeEfeitos(b.cliente as never, { podeProduzir: async () => true });
    const pedido = pedidoDaAutomacao({ type: "add_tags", target: "lead", tags: ["x"] }) as {
      node: { config: { actions: unknown[] } };
    };
    pedido.node.config.actions.push({ type: "add_tags", target: "contact", tags: ["y"] });
    const r = await executor.executar(pedido as never);
    expect(r.desfecho).toEqual({ ok: true });
    expect(doContato(b)).toEqual(["vip", "x", "y"]);
  });
});

describe("B2 — o evento do negócio sai antes do gêmeo do contato", () => {
  it("parDeEventosDeEtiqueta: lead.tag_added primeiro, o do contato com par_lead_id", () => {
    const par = parDeEventosDeEtiqueta({ contactId: CONTATO, leadId: LEAD, adicionadas: ["x"], tagsDepois: ["x"] });
    expect(par.map((e) => e.eventType)).toEqual(["lead.tag_added", "contact.tag_added"]);
    expect(par[1]!.metadata.par_lead_id).toBe(LEAD);
  });

  it("o do negócio falhou ao ser emitido: o do contato sai SEM par_lead_id (inicia a automação do contato)", async () => {
    const b = montar();
    const rpcOriginal = b.cliente.rpc;
    b.cliente.rpc = (nome: string, args: Record<string, unknown>) =>
      nome === "emit_event" && args.p_event_type === "lead.tag_added"
        ? Promise.resolve({ data: null, error: { message: "fora do ar" } } as never)
        : rpcOriginal(nome, args);
    await alterarEtiquetasPeloNegocio({
      supabase: b.cliente as never,
      organizationId: ORG,
      leadId: LEAD,
      adicionar: ["quente"],
      remover: [],
    });
    expect(b.eventos.map((e) => e.type)).toEqual(["contact.tag_added"]);
    expect(b.eventos[0]!.metadata).not.toHaveProperty("par_lead_id");
  });
});

describe("B1 — contato anonimizado: a regra antiga com destino contato não etiqueta", () => {
  it("add_tag destino contato num contato anonimizado: nenhuma escrita, nenhum evento", async () => {
    const b = montar({ anonimizado: true });
    const ctx = {
      admin: b.cliente,
      organizationId: ORG,
      ruleId: "regra-1",
      ruleName: "R",
      event: { metadata: {} } as unknown as EventRow,
      context: { lead: { id: LEAD, contact_id: CONTATO, tags: [] } },
      requestId: "rule:regra-1",
    } as unknown as ActionCtx;
    const r = await getAction("add_tag")!.execute(ctx, { tags: ["vip"], destino: "contato" });
    expect(r).toMatchObject({ status: "success", detail: { added: [] } });
    expect(doContato(b)).toEqual([]);
    expect(b.rpcs.some((c) => c.nome === "fn_contato_adicionar_etiquetas")).toBe(false);
    expect(b.eventos).toHaveLength(0);
  });

  it("a migration e o apêndice do baseline guardam o anonimizado DENTRO da função", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const nome = readdirSync("supabase/migrations").find((f) => f.endsWith("_contato_anonimizado_nao_recebe_etiqueta.sql"))!;
    const sql = readFileSync(`supabase/migrations/${nome}`, "utf8");
    expect(sql.split("\n")[0]).toMatch(/^-- manifest: /);
    expect(sql).toMatch(/if v_anonimizado is true then/);
    const baseline = readFileSync("supabase/baseline.sql", "utf8");
    const i = baseline.lastIndexOf("create or replace function public.fn_contato_adicionar_etiquetas(");
    const corpo = baseline.slice(i, baseline.indexOf("$fn$;", i));
    expect(corpo).toMatch(/if v_anonimizado is true then/);
    // Fica ANTES da varredura de anon da 0116 (nenhuma função nasce depois dela).
    expect(i).toBeLessThan(baseline.indexOf("-- ---- VARREDURA anon: função nova nasce exposta em quem ATUALIZA (migration 0116) ----"));
  });
});

describe("contato do negócio que não se lê: o caminho antigo, sem laço", () => {
  it("contact_id que não aponta para contato desta organização grava na coluna do negócio", async () => {
    const b = bancoFalso({
      contacts: [],
      crm_leads: [{ id: LEAD, organization_id: ORG, contact_id: CONTATO, tags: ["velha"], status: "open" }],
    });
    const r = await alterarEtiquetasPeloNegocio({
      supabase: b.cliente as never,
      organizationId: ORG,
      leadId: LEAD,
      adicionar: ["x"],
      remover: [],
    });
    expect(r).toEqual({ caminho: "sem_contato", tagsDoNegocio: ["velha"] });
    expect(b.escritas).toHaveLength(0);
  });
});
