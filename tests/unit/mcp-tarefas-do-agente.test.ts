/**
 * TAREFAS PELO AGENTE DE IA — `crm_create_task`, `crm_list_tasks`, `crm_complete_task`.
 *
 * Decisão do dono (02/12/2026): o agente cria, lista e conclui as tarefas do
 * contato que está atendendo; não exclui; a chave de API continua sem tarefas.
 *
 * O instrumento é um `Db` falso que ANOTA o SQL e os parâmetros (o padrão de
 * `lib/tarefas/criar-tarefa.test.ts`): o criador compartilhado
 * (`criarTarefaInterna`), a linha do tempo (`registraAtividadeDaTarefa`) e a
 * conclusão (`efeitosDaConclusao`) rodam DE VERDADE — o que se mede é o que
 * chegaria ao banco, não uma chamada de dublê do próprio código. Só o audit, o
 * push e a próxima ocorrência da série (que tem teste próprio) são dublês.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const audit = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => audit(...a) }));
/** A ordem em que a transação fechou e o push saiu: o push tem de vir DEPOIS do commit. */
const ordem: string[] = [];
const enviarPush = vi.fn(async (..._a: unknown[]): Promise<undefined> => {
  ordem.push("push");
  return undefined;
});
vi.mock("@/lib/notifications/web_push", () => ({ enviarPushAoUsuario: (...a: unknown[]) => enviarPush(...a) }));
const criarProximaSemDerrubar = vi.fn(async (..._a: unknown[]) => null);
vi.mock("@/lib/tarefas/recorrencia", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tarefas/recorrencia")>()),
  criarProximaSemDerrubar: (...a: unknown[]) => criarProximaSemDerrubar(...a),
}));

interface Escrita {
  sql: string;
  parametros: readonly unknown[];
}

/** Respostas por padrão de SQL; o que não casa devolve vazio. */
class BancoFalso {
  readonly escritas: Escrita[] = [];
  constructor(
    private readonly respostas: {
      negocio?: Record<string, unknown> | null;
      criadasPelaIa?: number;
      daOrganizacaoNaHora?: number;
      statusDepois?: string;
      timezone?: string | null;
      conversa?: { assigned_to_user_id: string | null } | null;
      tarefa?: Record<string, unknown> | null;
      lista?: Record<string, unknown>[];
      atualizou?: boolean;
    } = {},
  ) {
    this.criadas = respostas.criadasPelaIa ?? 0;
  }
  /** Contagem VIVA: cada INSERT soma, como no banco — é o que a corrida mede. */
  criadas: number;
  async query<T>(sql: string, parametros: readonly unknown[] = []): Promise<T[]> {
    this.escritas.push({ sql, parametros });
    if (/insert into crm_tasks/i.test(sql)) {
      // Um respiro entre ler e gravar: sem a trava, duas criações paralelas
      // passariam pela mesma contagem antes de qualquer INSERT.
      await new Promise((r) => setTimeout(r, 5));
      this.criadas += 1;
      return [{ id: TAREFA_NOVA }] as T[];
    }
    if (/update crm_tasks/i.test(sql)) return (this.respostas.atualizou === false ? [] : [{ id: TAREFA }]) as T[];
    if (/from crm_tasks t/i.test(sql)) return (this.respostas.lista ?? []) as T[];
    return [];
  }
  async queryOne<T>(sql: string, parametros: readonly unknown[] = []): Promise<T | null> {
    this.escritas.push({ sql, parametros });
    // A conclusão cita `crm_leads` no join e no predicado: a tarefa vem antes.
    if (/from crm_tasks t/i.test(sql)) return (this.respostas.tarefa ?? null) as T | null;
    if (/select status from crm_tasks/i.test(sql)) return { status: this.respostas.statusDepois ?? "done" } as T;
    if (/from crm_leads/i.test(sql) && /owner_user_id, pipeline_id/i.test(sql)) {
      return (this.respostas.negocio ?? null) as T | null;
    }
    if (/from crm_leads/i.test(sql)) return (this.respostas.negocio ?? null) as T | null;
    if (/from contacts/i.test(sql)) return { id: CONTATO, name: "Ana", display_name: null } as T;
    if (/count\(\*\)/i.test(sql)) {
      await new Promise((r) => setTimeout(r, 5));
      return { do_contato: this.criadas, da_organizacao: this.respostas.daOrganizacaoNaHora ?? 0 } as T;
    }
    if (/from organizations/i.test(sql)) return { timezone: this.respostas.timezone ?? "America/Sao_Paulo" } as T;
    if (/from conversations/i.test(sql)) return (this.respostas.conversa ?? null) as T | null;
    return null;
  }
  doTipo(re: RegExp): Escrita[] {
    return this.escritas.filter((e) => re.test(e.sql));
  }
}

let banco = new BancoFalso();
/**
 * A transação do teste SERIALIZA como a trava `pg_advisory_xact_lock` da
 * organização serializa no banco: uma de cada vez, na ordem de chegada.
 */
let fila: Promise<unknown> = Promise.resolve();
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  portaDaAplicacao: () => banco,
  emTransacao: <T,>(fn: (db: BancoFalso) => Promise<T>): Promise<T> => {
    const vez = fila.then(async () => {
      try {
        return await fn(banco);
      } finally {
        ordem.push("commit");
      }
    });
    fila = vez.catch(() => undefined);
    return vez;
  },
}));

import {
  crmCompleteTask,
  crmCreateTask,
  crmListTasks,
  instanteDoPrazo,
  TETO_DA_LISTA,
  TETO_DE_TAREFAS_DA_IA_POR_CONTATO,
  TETO_DE_TAREFAS_DA_IA_POR_ORGANIZACAO_HORA,
} from "@/lib/mcp/tools/tarefas";
import type { McpContext } from "@/lib/mcp/types";

const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CONTATO = "66666666-4444-4222-8111-999999999999";
const OUTRO_CONTATO = "67676767-4444-4222-8111-999999999999";
const LEAD = "44444444-4444-4444-8444-444444444444";
const FUNIL = "12121212-1212-4121-8121-121212121212";
const TAREFA = "88888888-4444-4222-8111-999999999999";
const TAREFA_NOVA = "89898989-4444-4222-8111-999999999999";
const ATENDENTE = "11111111-2222-4333-8444-555555555555";
const OUTRO_MEMBRO = "22222222-2222-4333-8444-555555555555";
const AGENTE = "33333333-3333-4333-8333-333333333333";
/** Um dia daqui a 30 dias (dentro do teto de 366), como data civil AAAA-MM-DD. */
const DIA_FUTURO = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

function contexto(extra: Partial<McpContext> = {}): McpContext {
  return {
    organizationId: ORG,
    role: "ai_operator",
    actor: { type: "ai_agent", id: "run-1", role: "ai_operator", agent_id: AGENTE },
    apiTokenId: "tok-efemero",
    requestId: "req-1",
    supabase: {} as McpContext["supabase"],
    contatoDoTurno: CONTATO,
    funisDoTurno: [FUNIL],
    ...extra,
  };
}

/** O INSERT da tarefa, coluna por coluna (a ordem do `insert into crm_tasks`). */
function insertDaTarefa(b: BancoFalso) {
  const [ins] = b.doTipo(/insert into crm_tasks/i);
  if (!ins) return null;
  const p = ins.parametros;
  return {
    organization_id: p[0],
    title: p[1],
    description: p[2],
    due_date: p[3],
    lead_id: p[6],
    contact_id: p[7],
    assigned_to: p[9],
    created_by: p[10],
    source_kind: p[12],
  };
}

beforeEach(() => {
  audit.mockClear();
  criarProximaSemDerrubar.mockClear();
  enviarPush.mockClear();
  enviarPush.mockImplementation(async () => {
    ordem.push("push");
    return undefined;
  });
  ordem.length = 0;
  banco = new BancoFalso();
});

// ─────────────────────────────────────────────────────────────────────────────
describe("crm_create_task", () => {
  it("cria a tarefa do CONTATO DO TURNO, com o dono da conversa, origem ai_agent, audit e linha do tempo como IA", async () => {
    banco = new BancoFalso({
      conversa: { assigned_to_user_id: ATENDENTE },
      negocio: { id: LEAD, owner_user_id: OUTRO_MEMBRO, pipeline_id: FUNIL, contact_id: CONTATO, title: "Orçamento" },
    });
    const r = (await crmCreateTask.handler(
      { title: "Ligar para confirmar o orçamento", due_at: `${DIA_FUTURO}T14:30`, lead_id: LEAD },
      contexto(),
    )) as { task: { id: string; assigned_to: string | null } };

    expect(r.task.id).toBe(TAREFA_NOVA);
    const ins = insertDaTarefa(banco);
    expect(ins).toMatchObject({
      organization_id: ORG,
      title: "Ligar para confirmar o orçamento",
      contact_id: CONTATO,
      lead_id: LEAD,
      assigned_to: ATENDENTE,
      source_kind: "ai_agent",
      created_by: null,
    });
    // 14:30 em São Paulo (UTC-3) = 17:30 UTC: o modelo não calcula fuso.
    expect(ins?.due_date).toBe(`${DIA_FUTURO}T17:30:00.000Z`);

    // O negócio foi lido COM a organização E o contato do turno no filtro.
    const [leitura] = banco.doTipo(/owner_user_id, pipeline_id/i);
    expect(leitura?.parametros).toEqual([LEAD, ORG, CONTATO]);

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "crm_task.created", organizationId: ORG, resourceId: TAREFA_NOVA }),
    );
    const [atividade] = banco.doTipo(/insert into crm_lead_activities/i);
    expect(atividade, "a tarefa da IA entra na linha do tempo do negócio").toBeDefined();
    expect(atividade!.parametros[3]).toBe("task_created");
    // Sem lastro (run_ids) a constraint 0071 recusaria 'ai': o emissor grava
    // 'system' MANTENDO o agente em actor_agent_id — o agente fica registrado.
    expect(atividade!.parametros[6]).toBe("system");
    expect(atividade!.parametros[7], "o agente que criou fica na linha").toBe(AGENTE);
  });

  it("sem conversa atribuída, fica com o dono do negócio; sem os dois, sem responsável", async () => {
    banco = new BancoFalso({
      conversa: { assigned_to_user_id: null },
      negocio: { id: LEAD, owner_user_id: OUTRO_MEMBRO, pipeline_id: FUNIL, contact_id: CONTATO },
    });
    await crmCreateTask.handler({ title: "Retornar", lead_id: LEAD }, contexto());
    expect(insertDaTarefa(banco)?.assigned_to).toBe(OUTRO_MEMBRO);

    banco = new BancoFalso({ conversa: null });
    await crmCreateTask.handler({ title: "Retornar" }, contexto());
    const ins = insertDaTarefa(banco);
    expect(ins?.assigned_to).toBeNull();
    expect(ins?.due_date, "sem prazo pedido, a tarefa nasce sem prazo (a tela permite)").toBeNull();
    expect(ins?.lead_id).toBeNull();
    expect(ins?.contact_id).toBe(CONTATO);
  });

  it("recusa o negócio de OUTRO contato (ou de outra organização) sem gravar nada", async () => {
    banco = new BancoFalso({ negocio: null });
    await expect(
      crmCreateTask.handler({ title: "Retornar", lead_id: LEAD }, contexto()),
    ).rejects.toThrow(/não é do cliente/);
    expect(banco.doTipo(/insert into crm_tasks/i)).toEqual([]);
  });

  it("recusa negócio de funil fora do escopo do agente", async () => {
    banco = new BancoFalso({
      negocio: { id: LEAD, owner_user_id: null, pipeline_id: "99999999-9999-4999-8999-999999999999", contact_id: CONTATO },
    });
    await expect(
      crmCreateTask.handler({ title: "Retornar", lead_id: LEAD }, contexto()),
    ).rejects.toThrow();
    expect(banco.doTipo(/insert into crm_tasks/i)).toEqual([]);
  });

  it("B1: o modelo não escolhe o responsável — o campo nem existe, e o enviado é ignorado", async () => {
    expect("assigned_to" in crmCreateTask.inputSchema).toBe(false);
    banco = new BancoFalso({ conversa: { assigned_to_user_id: ATENDENTE } });
    const entrada = z.object(crmCreateTask.inputSchema).parse({ title: "Retornar", assigned_to: OUTRO_MEMBRO });
    const r = (await crmCreateTask.handler(entrada, contexto())) as { task: Record<string, unknown> };
    expect(insertDaTarefa(banco)?.assigned_to).toBe(ATENDENTE);
    expect("assigned_to" in r.task, "o id do responsável não volta ao modelo").toBe(false);
  });

  it(`para no teto de ${TETO_DE_TAREFAS_DA_IA_POR_CONTATO} tarefas por contato, contado no banco pela origem ai_agent`, async () => {
    banco = new BancoFalso({ criadasPelaIa: TETO_DE_TAREFAS_DA_IA_POR_CONTATO });
    await expect(crmCreateTask.handler({ title: "Mais uma" }, contexto())).rejects.toThrow(/Não crie outra/);
    expect(banco.doTipo(/insert into crm_tasks/i)).toEqual([]);
    const [contagem] = banco.doTipo(/count\(\*\)/i);
    expect(contagem?.parametros.slice(0, 3)).toEqual([ORG, CONTATO, "ai_agent"]);
  });

  it("B2: duas criações em paralelo no limite do teto gravam UMA, sob a trava da organização", async () => {
    banco = new BancoFalso({ criadasPelaIa: TETO_DE_TAREFAS_DA_IA_POR_CONTATO - 1 });
    const resultados = await Promise.allSettled([
      crmCreateTask.handler({ title: "Primeira" }, contexto()),
      crmCreateTask.handler({ title: "Segunda" }, contexto()),
    ]);
    expect(resultados.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(resultados.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(banco.doTipo(/insert into crm_tasks/i)).toHaveLength(1);
    const travas = banco.doTipo(/pg_advisory_xact_lock/i);
    expect(travas).toHaveLength(2);
    expect(String(travas[0]!.parametros[0])).toContain(ORG);
  });

  it(`B3: para no teto de ${TETO_DE_TAREFAS_DA_IA_POR_ORGANIZACAO_HORA} tarefas da IA por empresa por hora`, async () => {
    banco = new BancoFalso({ daOrganizacaoNaHora: TETO_DE_TAREFAS_DA_IA_POR_ORGANIZACAO_HORA });
    await expect(crmCreateTask.handler({ title: "Mais uma" }, contexto())).rejects.toThrow(/na última hora/);
    expect(banco.doTipo(/insert into crm_tasks/i)).toEqual([]);
  });

  it("prazo no passado ou inválido é recusado", async () => {
    await expect(crmCreateTask.handler({ title: "X", due_at: "2001-01-01" }, contexto())).rejects.toThrow(/já passou/);
    await expect(crmCreateTask.handler({ title: "X", due_at: `${DIA_FUTURO.slice(0, 4)}-02-31` }, contexto())).rejects.toThrow(/não existe/);
    await expect(crmCreateTask.handler({ title: "X", due_at: "amanhã" }, contexto())).rejects.toThrow(/Prazo inválido/);
    expect(banco.doTipo(/insert into crm_tasks/i)).toEqual([]);
  });

  it("sem contato do turno (chave de API, rota) recusa antes de tocar o banco", async () => {
    const { contatoDoTurno: _fora, ...semTurno } = contexto();
    await expect(crmCreateTask.handler({ title: "X" }, semTurno as McpContext)).rejects.toThrow(/só existe durante o atendimento/);
    expect(banco.escritas).toEqual([]);
  });

  it("o schema não aceita contato do modelo e limita o texto", () => {
    const schema = z.object(crmCreateTask.inputSchema);
    expect("contact_id" in crmCreateTask.inputSchema).toBe(false);
    expect(schema.safeParse({ title: "x".repeat(161) }).success).toBe(false);
    expect(schema.safeParse({ title: "ok", description: "y".repeat(1001) }).success).toBe(false);
    expect(schema.safeParse({ title: "   " }).success).toBe(false);
    expect(schema.safeParse({ title: "ok", lead_id: "nao-uuid" }).success).toBe(false);
  });
});

describe("crm_create_task: o push sai fora da trava da organização", () => {
  const negocio = { id: LEAD, owner_user_id: OUTRO_MEMBRO, pipeline_id: FUNIL, contact_id: CONTATO, title: "Orçamento" };

  it("o push ao responsável só sai DEPOIS que a transação terminou", async () => {
    banco = new BancoFalso({ conversa: { assigned_to_user_id: ATENDENTE }, negocio });
    await crmCreateTask.handler({ title: "Retornar", lead_id: LEAD }, contexto());
    expect(enviarPush).toHaveBeenCalledTimes(1);
    expect(enviarPush.mock.calls[0]![1]).toBe(ATENDENTE);
    expect(ordem).toEqual(["commit", "push"]);
  });

  it("falha do push não desfaz a tarefa nem muda o resultado", async () => {
    banco = new BancoFalso({ conversa: { assigned_to_user_id: ATENDENTE }, negocio });
    enviarPush.mockImplementation(async () => {
      throw new Error("push fora do ar");
    });
    const r = (await crmCreateTask.handler({ title: "Retornar", lead_id: LEAD }, contexto())) as {
      task: { id: string };
    };
    expect(r.task.id).toBe(TAREFA_NOVA);
  });
});

describe("instanteDoPrazo", () => {
  const agora = new Date("2026-12-02T12:00:00Z");
  it("só a data vence às 09:00 locais", () => {
    const r = instanteDoPrazo("2026-12-03", "America/Sao_Paulo", agora);
    expect(r.ok && r.instante.toISOString()).toBe("2026-12-03T12:00:00.000Z");
  });
  it("respeita o fuso da organização", () => {
    const r = instanteDoPrazo("2026-12-03T09:00", "Europe/Lisbon", agora);
    expect(r.ok && r.instante.toISOString()).toBe("2026-12-03T09:00:00.000Z");
  });
  it("recusa mais de um ano à frente", () => {
    expect(instanteDoPrazo("2028-12-03", "America/Sao_Paulo", agora).ok).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("crm_list_tasks", () => {
  it("lista só as tarefas do contato do turno, da organização, abertas por padrão, sem descrição", async () => {
    banco = new BancoFalso({ lista: [{ id: TAREFA, title: "Retornar", status: "pending" }] });
    const r = (await crmListTasks.handler({ situacao: "abertas", limite: 10 }, contexto())) as { tasks: unknown[] };
    expect(r.tasks).toHaveLength(1);
    const [consulta] = banco.doTipo(/from crm_tasks t/i);
    expect(consulta!.parametros[0]).toBe(ORG);
    expect(consulta!.parametros[1]).toBe(CONTATO);
    expect(consulta!.parametros[2], "M2: só as que o agente criou").toBe("ai_agent");
    expect(consulta!.parametros[3]).toEqual(["pending", "in_progress"]);
    expect(consulta!.sql).toMatch(/t\.source_kind = \$3/);
    expect(consulta!.sql, "M2: o id do responsável não vai ao modelo").not.toMatch(/assigned_to/);
    expect(consulta!.sql).toMatch(/t\.organization_id = \$1/);
    expect(consulta!.sql).toMatch(/t\.contact_id = \$2/);
    expect(consulta!.sql, "nota interna da equipe não vai ao modelo").not.toMatch(/description/);
  });

  it(`limite máximo ${TETO_DA_LISTA} no schema`, () => {
    const schema = z.object(crmListTasks.inputSchema);
    expect(schema.safeParse({ limite: TETO_DA_LISTA + 1 }).success).toBe(false);
    expect("contact_id" in crmListTasks.inputSchema).toBe(false);
  });

  it("sem contato do turno recusa (não lista a organização inteira)", async () => {
    const { contatoDoTurno: _fora, ...semTurno } = contexto();
    await expect(crmListTasks.handler({ situacao: "todas", limite: 10 }, semTurno as McpContext)).rejects.toThrow();
    expect(banco.escritas).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("crm_complete_task", () => {
  const aberta = {
    id: TAREFA,
    title: "Retornar",
    due_date: "2099-01-01T12:00:00.000Z",
    priority: "medium",
    status: "pending",
    lead_id: LEAD,
    contact_id: CONTATO,
    recurrence_source_id: null,
    pipeline_id: FUNIL,
    source_kind: "ai_agent",
  };

  it("conclui a tarefa do contato: UPDATE com organização, audit, linha do tempo e próxima da série", async () => {
    banco = new BancoFalso({ tarefa: aberta });
    const r = (await crmCompleteTask.handler({ task_id: TAREFA }, contexto())) as { ja_estava_concluida: boolean };
    expect(r.ja_estava_concluida).toBe(false);

    const [leitura] = banco.doTipo(/from crm_tasks t/i);
    expect(leitura!.parametros).toEqual([TAREFA, ORG, CONTATO]);
    const [upd] = banco.doTipo(/update crm_tasks/i);
    expect(upd!.parametros, "M1: só a da IA e só se ainda aberta").toEqual([TAREFA, ORG, "ai_agent", ["pending", "in_progress"]]);
    expect(upd!.sql).toMatch(/source_kind = \$3/);
    expect(upd!.sql).toMatch(/status = any\(\$4::text\[\]\)/);

    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "crm_task.updated", resourceId: TAREFA }));
    const [atividade] = banco.doTipo(/insert into crm_lead_activities/i);
    expect(atividade!.parametros[3]).toBe("task_completed");
    expect(atividade!.parametros[7]).toBe(AGENTE);
    expect(criarProximaSemDerrubar).toHaveBeenCalledTimes(1);
  });

  it("tarefa de OUTRO contato ou de outra organização: mesma recusa, nada é escrito", async () => {
    banco = new BancoFalso({ tarefa: null });
    await expect(crmCompleteTask.handler({ task_id: TAREFA }, contexto())).rejects.toThrow(/não é do cliente/);
    expect(banco.doTipo(/update crm_tasks/i)).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("já concluída: não escreve de novo (sem segunda linha na timeline nem segunda ocorrência)", async () => {
    banco = new BancoFalso({ tarefa: { ...aberta, status: "done" } });
    const r = (await crmCompleteTask.handler({ task_id: TAREFA }, contexto())) as { ja_estava_concluida: boolean };
    expect(r.ja_estava_concluida).toBe(true);
    expect(banco.doTipo(/update crm_tasks/i)).toEqual([]);
    expect(criarProximaSemDerrubar).not.toHaveBeenCalled();
  });

  it("corrida: outra conclusão chegou antes do UPDATE — nenhum efeito duplicado", async () => {
    banco = new BancoFalso({ tarefa: aberta, atualizou: false });
    const r = (await crmCompleteTask.handler({ task_id: TAREFA }, contexto())) as { ja_estava_concluida: boolean };
    expect(r.ja_estava_concluida).toBe(true);
    expect(audit).not.toHaveBeenCalled();
    expect(banco.doTipo(/insert into crm_lead_activities/i)).toEqual([]);
  });

  it("M1: tarefa da EQUIPE do mesmo cliente não é concluída pelo agente", async () => {
    banco = new BancoFalso({ tarefa: { ...aberta, title: "Cobrar boleto atrasado", source_kind: null } });
    await expect(crmCompleteTask.handler({ task_id: TAREFA }, contexto())).rejects.toThrow(/é da equipe/);
    expect(banco.doTipo(/update crm_tasks/i)).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("M1: cancelada entre a leitura e a escrita não vira concluída nem é dada como concluída", async () => {
    banco = new BancoFalso({ tarefa: aberta, atualizou: false, statusDepois: "cancelled" });
    await expect(crmCompleteTask.handler({ task_id: TAREFA }, contexto())).rejects.toThrow(/mudou de situação/);
    expect(audit).not.toHaveBeenCalled();
  });

  it("cancelada pela equipe não é concluída pelo agente", async () => {
    banco = new BancoFalso({ tarefa: { ...aberta, status: "cancelled" } });
    await expect(crmCompleteTask.handler({ task_id: TAREFA }, contexto())).rejects.toThrow(/cancelada/);
    expect(banco.doTipo(/update crm_tasks/i)).toEqual([]);
  });

  it("negócio da tarefa em funil fora do escopo do agente é recusado", async () => {
    banco = new BancoFalso({ tarefa: aberta });
    await expect(
      crmCompleteTask.handler({ task_id: TAREFA }, contexto({ funisDoTurno: [] })),
    ).rejects.toThrow();
    expect(banco.doTipo(/update crm_tasks/i)).toEqual([]);
  });

  it("sem contato do turno recusa", async () => {
    const { contatoDoTurno: _fora, ...semTurno } = contexto();
    await expect(crmCompleteTask.handler({ task_id: TAREFA }, semTurno as McpContext)).rejects.toThrow();
    expect(banco.escritas).toEqual([]);
  });

  it("não há ferramenta de excluir tarefa", async () => {
    const { allTools } = await import("@/lib/mcp/tools");
    expect(allTools.map((t) => t.name)).not.toContain("crm_delete_task");
    void OUTRO_CONTATO;
  });
});
