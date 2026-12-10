import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ActionCtx } from "@/lib/automation/types";

vi.mock("@/lib/tarefas/criar-tarefa", () => ({ criarTarefaInterna: vi.fn() }));

import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";
import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/create-task";

const criar = vi.mocked(criarTarefaInterna);
const CONFIG = { titulo: "Ligar", vence_em_dias: 1, atribuir_a: "dono_do_lead", prioridade: "high" };

function ctx(): ActionCtx {
  return {
    admin: {} as ActionCtx["admin"],
    organizationId: "org-1",
    ruleId: "rule-1",
    ruleName: "Regra",
    requestId: "evt-1",
    event: {
      id: "evt-1",
      organization_id: "org-1",
      event_type: "lead.created",
      entity_kind: "crm_lead",
      entity_id: "lead-1",
      payload: {},
      metadata: {},
      consumed_by: [],
      attempts: 0,
    },
    context: { lead: { id: "lead-1" } },
  };
}

// O `status` decide se o operador vê falha de infra ou recusa de configuração:
// INSERT que não entrou é `failed`; regra sem dono é `skipped` (reenviar não adianta).
describe("create_task: status da recusa", () => {
  beforeEach(() => criar.mockReset());

  it("INSERT falho (codigo falha) vira failed com o erro", async () => {
    criar.mockResolvedValue({ ok: false, codigo: "falha", erro: "connection reset" });
    const r = await getAction("create_task")!.execute(ctx(), CONFIG);
    expect(r).toEqual({ type: "create_task", status: "failed", error: "connection reset" });
  });

  it("recusa de configuração (sem_dono) continua skipped", async () => {
    criar.mockResolvedValue({ ok: false, codigo: "sem_dono" });
    const r = await getAction("create_task")!.execute(ctx(), CONFIG);
    expect(r).toEqual({ type: "create_task", status: "skipped", detail: { reason: "sem_dono" } });
  });
});

// A32 — "dono da carteira": o responsável é o dono do CONTATO, sem negócio no meio.
describe("create_task: atribuir_a = dono_da_carteira", () => {
  beforeEach(() => criar.mockReset());
  const CARTEIRA = { ...CONFIG, atribuir_a: "dono_da_carteira" };
  const DONO = "9b1d3a52-1a4e-4a77-9a0e-0d2f6a1c7e10";
  /** `user_organizations` de mentira: quem está em `membros` é membro ativo. */
  function adminComMembros(membros: string[], falha = false) {
    return {
      from(tabela: string) {
        if (tabela !== "user_organizations") throw new Error(`tabela inesperada ${tabela}`);
        const filtros: Record<string, unknown> = {};
        const q = {
          select: () => q,
          eq: (col: string, v: unknown) => ((filtros[col] = v), q),
          is: (col: string, v: unknown) => ((filtros[col] = v), q),
          maybeSingle: async () =>
            falha
              ? { data: null, error: { message: "indisponível" } }
              : {
                  data:
                    filtros.organization_id === "org-1" && filtros.revoked_at === null && membros.includes(String(filtros.user_id))
                      ? { user_id: filtros.user_id }
                      : null,
                  error: null,
                },
        };
        return q;
      },
    } as unknown as ActionCtx["admin"];
  }
  const comContato = (contact: Record<string, unknown> | undefined, admin = adminComMembros([DONO])) => ({
    ...ctx(),
    admin,
    context: contact ? { contact } : {},
  });

  it("dono da carteira que saiu da equipe: tratado como contato sem dono (sem_dono), nada é gravado", async () => {
    const r = await getAction("create_task")!.execute(
      comContato({ id: "c-1", carteira_user_id: DONO }, adminComMembros([])),
      CARTEIRA,
    );
    expect(r).toEqual({ type: "create_task", status: "skipped", detail: { reason: "sem_dono" } });
    expect(criar).not.toHaveBeenCalled();
  });

  it("consulta de membro que não volta: failed membro_indeterminado, não 'sem dono'", async () => {
    const r = await getAction("create_task")!.execute(
      comContato({ id: "c-1", carteira_user_id: DONO }, adminComMembros([DONO], true)),
      CARTEIRA,
    );
    expect(r).toEqual({ type: "create_task", status: "failed", error: "membro_indeterminado" });
    expect(criar).not.toHaveBeenCalled();
  });

  it("usa a carteira do contato como responsável fixo, sem negócio", async () => {
    criar.mockResolvedValue({ ok: true, tarefa_id: "t-1", assigned_to: DONO });
    const r = await getAction("create_task")!.execute(comContato({ id: "c-1", carteira_user_id: DONO }), CARTEIRA);
    expect(r.status).toBe("success");
    expect(criar.mock.calls[0]?.[1]).toMatchObject({ atribuirA: { usuario_id: DONO }, contactId: "c-1", leadId: null });
  });

  it("contato sem dono: skipped sem_dono, e nada é gravado", async () => {
    const r = await getAction("create_task")!.execute(comContato({ id: "c-1", carteira_user_id: null }), CARTEIRA);
    expect(r).toEqual({ type: "create_task", status: "skipped", detail: { reason: "sem_dono" } });
    expect(criar).not.toHaveBeenCalled();
  });

  it("gatilho sem contato (só negócio): skipped sem_dono, não inventa responsável", async () => {
    const r = await getAction("create_task")!.execute(ctx(), CARTEIRA);
    expect(r).toEqual({ type: "create_task", status: "skipped", detail: { reason: "sem_dono" } });
    expect(criar).not.toHaveBeenCalled();
  });

  it("dono_do_lead segue igual: não lê a carteira do contato", async () => {
    criar.mockResolvedValue({ ok: true, tarefa_id: "t-2", assigned_to: null });
    await getAction("create_task")!.execute(comContato({ id: "c-1", carteira_user_id: DONO }), CONFIG);
    expect(criar.mock.calls[0]?.[1]).toMatchObject({ atribuirA: "dono_do_lead" });
  });
});
