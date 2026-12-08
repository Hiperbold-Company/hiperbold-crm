// @vitest-environment node
/**
 * PARTE 2a DA UNIFICAÇÃO DAS ETIQUETAS NO CONTATO — as ESCRITAS do núcleo.
 *
 * Decisão do dono: a etiqueta mora no CONTATO. Negócio com contato grava no
 * contato (o PATCH e a criação de `/api/v1/leads`, o lote do funil); negócio sem
 * contato segue com as próprias etiquetas, como sempre.
 *
 * O banco aqui é falso, mas as duas funções de etiqueta (`fn_contato_*`) têm a
 * semântica das do SQL (0682 compara texto exato; 1180 compara sem caixa e sem
 * espaço nas pontas) — é o que permite provar que o módulo normaliza ANTES de
 * chamar o banco, e não confiar que o banco normaliza.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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
const estado = vi.hoisted(() => ({ banco: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => (estado.banco as Banco).cliente),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => (estado.banco as Banco).cliente),
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => false),
}));
vi.mock("@/lib/atendimento/origem", () => ({
  observeServiceOrigin: vi.fn(async () => "humano"),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
  stageChangeReason: () => "movido",
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
// A guarda do acompanhamento de suporte lê a sessão; aqui não há sessão de suporte.
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));

import { createLeadHandler, updateLeadHandler } from "@/app/api/v1/leads/_handler";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { requireRole } from "@/lib/auth/require-role";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import {
  adicionarEtiquetasAoContato,
  alterarEtiquetasDoContato,
  ContatoDaEtiquetaNaoEncontrado,
  planoDaListaInteira,
  removerEtiquetasDoContato,
} from "@/lib/tags/etiquetas-do-contato";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "abababab-abab-4bab-8bab-abababababab";
const PIPELINE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ETAPA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CONTATO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const LEAD = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const LEAD_2 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";
const LEAD_SEM_CONTATO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3";
const USUARIO = "11111111-1111-4111-8111-111111111111";

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: USUARIO },
  requestId: "req-1",
  idioma: "pt-BR",
};

function lead(id: string, extra: Linha = {}): Linha {
  return {
    id,
    organization_id: ORG,
    pipeline_id: PIPELINE,
    stage_id: ETAPA,
    title: "Negócio",
    contact_id: CONTATO,
    tags: [],
    custom_fields: {},
    status: "open",
    owner_user_id: null,
    owner_agent_id: null,
    updated_at: "2026-12-07T10:00:00.000Z",
    ...extra,
  };
}

function montar(opcoes: { tagsDoContato?: string[]; leads?: Linha[] } = {}): Banco {
  const banco = bancoFalso({
    contacts: [
      { id: CONTATO, organization_id: ORG, tags: opcoes.tagsDoContato ?? [], is_personal: false },
    ],
    crm_leads: opcoes.leads ?? [lead(LEAD)],
    crm_stages: [{ id: ETAPA, pipeline_id: PIPELINE, organization_id: ORG, is_won: false, is_lost: false }],
    organizations: [{ id: ORG, currency: "BRL" }],
  });
  estado.banco = banco;
  return banco;
}

const contatoDe = (b: Banco) => b.tabelas.contacts![0]!.tags as string[];
const leadDe = (b: Banco, id = LEAD) => b.tabelas.crm_leads!.find((l) => l.id === id)!;
const eventosDo = (b: Banco, tipo: string) => b.eventos.filter((e) => e.type === tipo);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("lib/tags/etiquetas-do-contato — o módulo", () => {
  it("normaliza antes do banco: 'VIP' legado não ganha um 'vip' ao lado, e só o novo entra", async () => {
    const b = montar({ tagsDoContato: ["VIP"] });
    const r = await adicionarEtiquetasAoContato({
      supabase: b.cliente as never,
      organizationId: ORG,
      contactId: CONTATO,
      tags: ["  vip ", "Nova Etiqueta"],
    });
    expect(contatoDe(b)).toEqual(["VIP", "nova etiqueta"]);
    expect(r.adicionadas).toEqual(["nova etiqueta"]);
    const chamada = b.rpcs.find((c) => c.nome === "fn_contato_adicionar_etiquetas");
    expect(chamada?.args.p_etiquetas).toEqual(["nova etiqueta"]);
  });

  it("teto de 20 no CONTATO: o que não cabe volta em recusadas_por_teto", async () => {
    const dezenove = Array.from({ length: 19 }, (_, i) => `t${i}`);
    const b = montar({ tagsDoContato: dezenove });
    const r = await adicionarEtiquetasAoContato({
      supabase: b.cliente as never,
      organizationId: ORG,
      contactId: CONTATO,
      tags: ["a", "b", "c"],
    });
    expect(r.adicionadas).toEqual(["a"]);
    expect(r.recusadas_por_teto).toEqual(["b", "c"]);
    expect(contatoDe(b)).toHaveLength(20);
  });

  it("vindo de um negócio: par contact.tag_added + lead.tag_added com o mesmo tag_write_id e o metadata do contexto", async () => {
    const b = montar({ tagsDoContato: ["vip"] });
    await adicionarEtiquetasAoContato({
      supabase: b.cliente as never,
      organizationId: ORG,
      contactId: CONTATO,
      tags: ["quente"],
      contexto: {
        leadId: LEAD,
        via: "automacao",
        metadata: { request_id: "req-9", caused_by_rule: "r-1", origin_proven: true },
      },
    });
    const [doContato] = eventosDo(b, "contact.tag_added");
    const [doNegocio] = eventosDo(b, "lead.tag_added");
    expect(doContato).toMatchObject({
      entity_kind: "contact",
      entity_id: CONTATO,
      payload: { added_tags: ["quente"], tags: ["vip", "quente"], service_origin: "humano" },
      metadata: { request_id: "req-9", caused_by_rule: "r-1", origin_proven: true, via: "automacao", par_lead_id: LEAD },
    });
    expect(doNegocio).toMatchObject({
      entity_kind: "crm_lead",
      entity_id: LEAD,
      payload: { added_tags: ["quente"], tags: ["vip", "quente"], contact_id: CONTATO },
      metadata: { request_id: "req-9", caused_by_rule: "r-1", via: "automacao" },
    });
    expect(typeof doContato!.metadata.tag_write_id).toBe("string");
    expect(doNegocio!.metadata.tag_write_id).toBe(doContato!.metadata.tag_write_id);
    expect(doNegocio!.metadata).not.toHaveProperty("par_lead_id");
  });

  it("sem negócio: só contact.tag_added", async () => {
    const b = montar();
    await adicionarEtiquetasAoContato({ supabase: b.cliente as never, organizationId: ORG, contactId: CONTATO, tags: ["x"] });
    expect(eventosDo(b, "contact.tag_added")).toHaveLength(1);
    expect(eventosDo(b, "lead.tag_added")).toHaveLength(0);
  });

  it("nada novo: nenhuma escrita e nenhum evento", async () => {
    const b = montar({ tagsDoContato: ["vip"] });
    const r = await adicionarEtiquetasAoContato({
      supabase: b.cliente as never,
      organizationId: ORG,
      contactId: CONTATO,
      tags: ["VIP"],
      contexto: { leadId: LEAD },
    });
    expect(r.adicionadas).toEqual([]);
    expect(b.rpcs.map((c) => c.nome)).toEqual([]);
  });

  it("remover: sem caixa, sem evento", async () => {
    const b = montar({ tagsDoContato: ["VIP", "fica"] });
    const r = await removerEtiquetasDoContato({ supabase: b.cliente as never, organizationId: ORG, contactId: CONTATO, tags: ["vip"] });
    expect(contatoDe(b)).toEqual(["fica"]);
    expect(r.removidas).toEqual(["vip"]);
    expect(b.eventos).toHaveLength(0);
  });

  it("alterar remove ANTES de acrescentar: a troca cabe num contato cheio", async () => {
    const vinte = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const b = montar({ tagsDoContato: vinte });
    const r = await alterarEtiquetasDoContato({
      supabase: b.cliente as never,
      organizationId: ORG,
      contactId: CONTATO,
      adicionar: ["nova"],
      remover: ["t0"],
    });
    expect(r).toMatchObject({ adicionadas: ["nova"], removidas: ["t0"], recusadas_por_teto: [] });
    expect(contatoDe(b)).toHaveLength(20);
  });

  it("contato de outra organização: não grava e avisa", async () => {
    const b = montar({ tagsDoContato: ["vip"] });
    await expect(
      adicionarEtiquetasAoContato({ supabase: b.cliente as never, organizationId: OUTRA_ORG, contactId: CONTATO, tags: ["x"] }),
    ).rejects.toBeInstanceOf(ContatoDaEtiquetaNaoEncontrado);
    expect(contatoDe(b)).toEqual(["vip"]);
  });

  it("plano da lista inteira compara com a EFETIVA, normalizada", () => {
    expect(
      planoDaListaInteira({ pedidas: ["VIP", "antiga", "Nova"], doContato: ["vip", "sai"], doNegocio: ["Antiga"] }),
    ).toEqual({ adicionar: ["nova"], remover: ["sai"], contatoDepois: ["vip", "nova"] });
  });
});

describe("PATCH /api/v1/leads/{id} — negócio com contato grava no contato", () => {
  it("a lista inteira (a efetiva que o cliente viu) não duplica nada e não grava em crm_leads.tags", async () => {
    const b = montar({ tagsDoContato: ["vip"], leads: [lead(LEAD, { tags: ["Antiga"] })] });
    const resposta = await updateLeadHandler(b.cliente as never, ctx, LEAD, { tags: ["vip", "antiga", "Nova"] });

    expect(contatoDe(b)).toEqual(["vip", "nova"]);
    expect(leadDe(b).tags).toEqual(["Antiga"]);
    expect(b.escritas.filter((e) => e.tabela === "crm_leads").some((e) => "tags" in e.valores)).toBe(false);
    const [ev] = eventosDo(b, "lead.tag_added");
    expect(eventosDo(b, "lead.tag_added")).toHaveLength(1);
    expect(ev).toMatchObject({ entity_id: LEAD, payload: { added_tags: ["nova"], contact_id: CONTATO } });
    expect(ev!.metadata).toMatchObject({ request_id: "req-1", actor_type: "user" });
    expect(eventosDo(b, "contact.tag_added")[0]!.metadata.par_lead_id).toBe(LEAD);
    // A resposta já traz a efetiva, a crua e a do contato (o quadro não recalcula).
    expect(resposta).toMatchObject({ tags: ["vip", "nova", "antiga"], tags_do_negocio: ["Antiga"], contact_tags: ["vip", "nova"] });
    // A timeline diz que as tags mudaram, mesmo sem `tags` no UPDATE.
    const atividade = vi.mocked(emitLeadActivity).mock.calls.at(-1)?.[1] as unknown as { payload: { fields: string[] } };
    expect(atividade.payload.fields).toContain("tags");
  });

  it("tirar uma etiqueta do contato pelo negócio a tira do CONTATO, sem evento", async () => {
    const b = montar({ tagsDoContato: ["vip", "fica"] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD, { tags: ["fica"] });
    expect(contatoDe(b)).toEqual(["fica"]);
    expect(b.eventos.filter((e) => e.type.endsWith("tag_added"))).toHaveLength(0);
  });

  it("⚠️ etiqueta que só existe na coluna do negócio não sai pelo PATCH (pendência da migração de dados)", async () => {
    const b = montar({ tagsDoContato: ["vip"], leads: [lead(LEAD, { tags: ["so-do-negocio"] })] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD, { tags: ["vip"] });
    expect(leadDe(b).tags).toEqual(["so-do-negocio"]);
  });

  it("passar de 20 no contato: 422 e nada gravado", async () => {
    const vinte = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const b = montar({ tagsDoContato: vinte });
    await expect(updateLeadHandler(b.cliente as never, ctx, LEAD, { tags: [...vinte, "mais"] })).rejects.toMatchObject({
      status: 422,
    });
    expect(contatoDe(b)).toEqual(vinte);
    expect(b.escritas).toHaveLength(0);
  });

  it("ligar um contato ao negócio leva as etiquetas do negócio para o contato", async () => {
    const b = montar({ tagsDoContato: ["vip"], leads: [lead(LEAD, { contact_id: null, tags: ["Do Negocio"] })] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD, { contact_id: CONTATO });
    expect(contatoDe(b)).toEqual(["vip", "do negocio"]);
    expect(leadDe(b).tags).toEqual([]);
  });

  it("controle — negócio SEM contato: grava na própria coluna e emite o lead.tag_added de sempre", async () => {
    const b = montar({ leads: [lead(LEAD_SEM_CONTATO, { contact_id: null, tags: ["Velha"] })] });
    const resposta = await updateLeadHandler(b.cliente as never, ctx, LEAD_SEM_CONTATO, { tags: ["Velha", "Nova"] });
    expect(leadDe(b, LEAD_SEM_CONTATO).tags).toEqual(["Velha", "Nova"]);
    expect(contatoDe(b)).toEqual([]);
    expect(eventosDo(b, "lead.tag_added")).toHaveLength(1);
    expect(eventosDo(b, "contact.tag_added")).toHaveLength(0);
    expect(resposta.tags).toEqual(["Velha", "Nova"]);
  });
});

describe("criação de negócio com contato", () => {
  it("as etiquetas vão para o contato; o negócio nasce sem; sai só contact.tag_added", async () => {
    const b = montar({ tagsDoContato: ["vip"], leads: [] });
    await createLeadHandler(b.cliente as never, ctx, {
      pipeline_id: PIPELINE,
      stage_id: ETAPA,
      title: "Novo",
      contact_id: CONTATO,
      tags: ["Indicação"],
      source: "manual",
    });
    const inserido = b.escritas.find((e) => e.tabela === "crm_leads" && e.op === "insert");
    expect(inserido?.valores.tags).toEqual([]);
    expect(contatoDe(b)).toEqual(["vip", "indicação"]);
    expect(eventosDo(b, "contact.tag_added")).toHaveLength(1);
    expect(eventosDo(b, "lead.tag_added")).toHaveLength(0);
  });

  it("controle — sem contato: as etiquetas ficam no negócio, como sempre", async () => {
    const b = montar({ leads: [] });
    await createLeadHandler(b.cliente as never, ctx, {
      pipeline_id: PIPELINE,
      stage_id: ETAPA,
      title: "Novo",
      tags: ["Indicação"],
      source: "manual",
    });
    const inserido = b.escritas.find((e) => e.tabela === "crm_leads" && e.op === "insert");
    expect(inserido?.valores.tags).toEqual(["Indicação"]);
    expect(contatoDe(b)).toEqual([]);
  });
});

describe("POST /api/v1/leads/bulk — tag agrupada por contato", () => {
  function sessao() {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: {
        id: USUARIO,
        email: "u@example.com",
        full_name: null,
        avatar_url: null,
        is_platform_admin: false,
        idioma: "pt-BR",
        organizations: [{ organization_id: ORG, organization_name: "Org", role: "manager" }],
      },
      org: { orgId: ORG, name: "Org", role: "manager" },
    } as never);
  }

  it("dois negócios do mesmo contato: uma escrita, um lead.tag_added (no primeiro selecionado), via bulk", async () => {
    const b = montar({
      tagsDoContato: ["vip"],
      leads: [lead(LEAD), lead(LEAD_2), lead(LEAD_SEM_CONTATO, { contact_id: null, tags: [] })],
    });
    sessao();
    const { POST } = await import("@/app/api/v1/leads/bulk/route");
    const res = await POST(
      new NextRequest("http://localhost/api/v1/leads/bulk", {
        method: "POST",
        body: JSON.stringify({
          action: "tag",
          lead_ids: [LEAD_2, LEAD, LEAD_SEM_CONTATO],
          params: { add: ["Quente"] },
        }),
      }),
    );
    expect(res.status).toBe(200);

    expect(b.rpcs.filter((c) => c.nome === "fn_contato_adicionar_etiquetas")).toHaveLength(1);
    expect(contatoDe(b)).toEqual(["vip", "quente"]);
    // Os negócios com contato não ganham a etiqueta na própria coluna.
    expect(leadDe(b).tags).toEqual([]);
    expect(leadDe(b, LEAD_2).tags).toEqual([]);
    // O sem contato segue o caminho antigo.
    expect(leadDe(b, LEAD_SEM_CONTATO).tags).toEqual(["Quente"]);

    const doNegocio = eventosDo(b, "lead.tag_added");
    const doPar = doNegocio.filter((e) => e.payload.contact_id === CONTATO);
    expect(doPar).toHaveLength(1);
    expect(doPar[0]!.entity_id).toBe(LEAD_2);
    expect(doPar[0]!.metadata.via).toBe("bulk");
    expect(eventosDo(b, "contact.tag_added")[0]!.metadata.via).toBe("bulk");
    expect(doNegocio.filter((e) => e.entity_id === LEAD_SEM_CONTATO)).toHaveLength(1);
  });
});

describe("PATCH /api/v1/leads/{id} com a DIFERENÇA (tags_adicionar / tags_remover) — o editor da tela do negócio", () => {
  it("negócio com contato: acrescenta no contato e emite o par — o gatilho 'Tag adicionada › Negócio' recebe lead.tag_added", async () => {
    const b = montar({ tagsDoContato: ["vip", "cliente"] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD, { tags_adicionar: ["Visita"], tags_remover: [] });
    // Nada do contato que a tela não citou sai.
    expect(contatoDe(b)).toEqual(["vip", "cliente", "visita"]);
    expect(eventosDo(b, "lead.tag_added")).toHaveLength(1);
    expect(eventosDo(b, "lead.tag_added")[0]).toMatchObject({ entity_id: LEAD, payload: { added_tags: ["visita"] } });
    expect(eventosDo(b, "contact.tag_added")[0]!.metadata.par_lead_id).toBe(LEAD);
    expect(b.escritas.filter((e) => e.tabela === "crm_leads").some((e) => "tags" in e.valores)).toBe(false);
  });

  it("tirar: só a pedida sai do contato, sem evento", async () => {
    const b = montar({ tagsDoContato: ["vip", "fica"] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD, { tags_remover: ["VIP"] });
    expect(contatoDe(b)).toEqual(["fica"]);
    expect(b.eventos.filter((e) => e.type.endsWith("tag_added"))).toHaveLength(0);
  });

  it("etiqueta que a lista EFETIVA já tem (na coluna do negócio) não é reacrescentada nem dispara", async () => {
    const b = montar({ tagsDoContato: [], leads: [lead(LEAD, { tags: ["Antiga"] })] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD, { tags_adicionar: ["antiga"] });
    expect(contatoDe(b)).toEqual([]);
    expect(b.eventos.filter((e) => e.type.endsWith("tag_added"))).toHaveLength(0);
  });

  it("passar de 20 no contato: 422 e nada gravado", async () => {
    const vinte = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const b = montar({ tagsDoContato: vinte });
    await expect(updateLeadHandler(b.cliente as never, ctx, LEAD, { tags_adicionar: ["mais"] })).rejects.toMatchObject({
      status: 422,
    });
    expect(contatoDe(b)).toEqual(vinte);
  });

  it("lista inteira E diferença na mesma chamada: 422", async () => {
    const b = montar();
    await expect(
      updateLeadHandler(b.cliente as never, ctx, LEAD, { tags: ["a"], tags_adicionar: ["b"] }),
    ).rejects.toMatchObject({ status: 422 });
    expect(b.escritas).toHaveLength(0);
  });

  it("negócio SEM contato: a diferença vira a lista do próprio negócio, com o lead.tag_added de sempre", async () => {
    const b = montar({ leads: [lead(LEAD_SEM_CONTATO, { contact_id: null, tags: ["Velha", "Sai"] })] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD_SEM_CONTATO, { tags_adicionar: ["Nova"], tags_remover: ["sai"] });
    expect(leadDe(b, LEAD_SEM_CONTATO).tags).toEqual(["Velha", "nova"]);
    expect(eventosDo(b, "lead.tag_added")).toHaveLength(1);
    expect(eventosDo(b, "lead.tag_added")[0]!.payload.added_tags).toEqual(["nova"]);
  });

  it("negócio SEM contato: a diferença que passa de 20 é recusada (422), nada gravado", async () => {
    const vinte = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const b = montar({ leads: [lead(LEAD_SEM_CONTATO, { contact_id: null, tags: vinte })] });
    await expect(
      updateLeadHandler(b.cliente as never, ctx, LEAD_SEM_CONTATO, { tags_adicionar: ["mais"] }),
    ).rejects.toMatchObject({ status: 422 });
    expect(leadDe(b, LEAD_SEM_CONTATO).tags).toEqual(vinte);
  });

  it("negócio SEM contato acima do teto (legado): tirar continua possível", async () => {
    const vinteECinco = Array.from({ length: 25 }, (_, i) => `t${i}`);
    const b = montar({ leads: [lead(LEAD_SEM_CONTATO, { contact_id: null, tags: vinteECinco })] });
    await updateLeadHandler(b.cliente as never, ctx, LEAD_SEM_CONTATO, { tags_remover: ["t0"] });
    expect(leadDe(b, LEAD_SEM_CONTATO).tags).toEqual(vinteECinco.slice(1));
  });

  it("a rota aceita os dois campos no corpo (schema do PATCH)", async () => {
    const { updateLeadSchema } = await import("@/lib/schemas/leads");
    expect(updateLeadSchema.parse({ tags_adicionar: ["x"], tags_remover: ["y"] })).toEqual({
      tags_adicionar: ["x"],
      tags_remover: ["y"],
    });
  });
});

describe("aplicarDiferencaDeEtiquetas — negócio sem contato", () => {
  it("tira sem caixa, acrescenta normalizada só o que falta, e o resto fica como estava", async () => {
    const { aplicarDiferencaDeEtiquetas } = await import("@/app/api/v1/leads/_handler");
    expect(aplicarDiferencaDeEtiquetas(["Novo Paciente", "VIP"], ["vip", "Retorno"], ["novo paciente"])).toEqual([
      "VIP",
      "retorno",
    ]);
  });
});
