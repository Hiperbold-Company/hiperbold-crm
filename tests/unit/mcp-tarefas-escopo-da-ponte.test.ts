/**
 * A PONTE do turno (`lib/ai/runtime/tools.ts`) também amarra as tarefas ao
 * contato do turno — antes do handler, que confere de novo.
 *
 * Mede as duas tabelas que FALHAM FECHADO e que, sem entrada, matariam a
 * ferramenta no turno real com o teste do handler verde:
 * `ESCOPO_DAS_ESCRITAS` (escrita ausente é recusada) e `ESCOPO_DO_TURNO`
 * (dono do recurso `tarefa`). E a regra do dono: a tarefa presa só ao negócio
 * (`contact_id` nulo) é do contato do negócio.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { escritaCabeNoTurno } from "@/lib/ai/runtime/escopo-das-escritas";
import { ALVO_DE_FUNIL } from "@/lib/leads/escopo-de-funil";
import { donoDoRecurso } from "@/lib/mcp/dono-do-recurso";
import { aplicarEscopoDoTurno, ESCOPO_DO_TURNO } from "@/lib/mcp/escopo-do-turno";

const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CONTATO = "66666666-4444-4222-8111-999999999999";
const OUTRO = "67676767-4444-4222-8111-999999999999";
const TAREFA = "88888888-4444-4222-8111-999999999999";
const LEAD = "44444444-4444-4444-8444-444444444444";

/** Linhas por tabela; a cadeia filtra por igualdade, como o PostgREST. */
function supabaseFalso(tabelas: Record<string, Array<Record<string, unknown>>>): SupabaseClient {
  return {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      const cadeia = {
        select: () => cadeia,
        eq: (c: string, v: unknown) => {
          filtros.push([c, v]);
          return cadeia;
        },
        in: () => cadeia,
        maybeSingle: async () => ({
          data: (tabelas[tabela] ?? []).find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null,
          error: null,
        }),
      };
      return cadeia;
    },
  } as unknown as SupabaseClient;
}

const banco = (tarefa: Record<string, unknown>) =>
  supabaseFalso({
    crm_tasks: [{ id: TAREFA, organization_id: ORG, ...tarefa }],
    crm_leads: [{ id: LEAD, organization_id: ORG, contact_id: CONTATO }],
  });

describe("tarefas nas tabelas da ponte", () => {
  it("as escritas têm entrada (senão o turno recusa tudo) e criar/concluir estão classificadas no funil", () => {
    expect(ESCOPO_DO_TURNO.crm_complete_task).toBeDefined();
    expect(ESCOPO_DO_TURNO.crm_create_task).toBeDefined();
    expect(ALVO_DE_FUNIL.crm_create_task).toBe("funil_vem_do_lead");
    expect(ALVO_DE_FUNIL.crm_complete_task).toBe("sem_funil");
  });

  it("concluir: tarefa do contato passa; de outro contato é recusada", async () => {
    expect(
      await escritaCabeNoTurno(banco({ contact_id: CONTATO, lead_id: null }), ORG, CONTATO, "crm_complete_task", {
        task_id: TAREFA,
      }),
    ).toEqual({ permitido: true });
    const fora = await escritaCabeNoTurno(banco({ contact_id: OUTRO, lead_id: null }), ORG, CONTATO, "crm_complete_task", {
      task_id: TAREFA,
    });
    expect(fora.permitido).toBe(false);
  });

  it("tarefa presa só ao negócio do contato é do contato; avulsa não é de ninguém", async () => {
    expect(
      (await escritaCabeNoTurno(banco({ contact_id: null, lead_id: LEAD }), ORG, CONTATO, "crm_complete_task", { task_id: TAREFA }))
        .permitido,
    ).toBe(true);
    expect(await donoDoRecurso(banco({ contact_id: null, lead_id: LEAD }), ORG, "tarefa", TAREFA)).toBe(CONTATO);
    expect(await donoDoRecurso(banco({ contact_id: null, lead_id: null }), ORG, "tarefa", TAREFA)).toBeNull();
  });

  it("tarefa de outra organização: o dono não resolve e o escopo do turno recusa", async () => {
    const outraOrg = supabaseFalso({
      crm_tasks: [{ id: TAREFA, organization_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", contact_id: CONTATO }],
    });
    const { veredito } = await aplicarEscopoDoTurno({
      ferramenta: "crm_complete_task",
      argumentos: { task_id: TAREFA },
      contatoDoTurno: CONTATO,
      papel: "conversador",
      donoDoRecurso: (tipo, id) => donoDoRecurso(outraOrg, ORG, tipo, id),
    });
    expect(veredito.permitido).toBe(false);
  });
});
