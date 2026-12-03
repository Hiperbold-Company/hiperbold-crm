/**
 * O gatilho da 1005 (`fn_regra_convertida_nao_religa`) recusa religar uma regra que já virou automação ligada,
 * com o código PT409. A operação traduz para 409 com texto legível (e não para 500), na língua de quem pede.
 *
 * Roda `alterarRegra` DE VERDADE com um banco falso que devolve o erro do Postgres.
 */
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api/types";

import {
  alterarRegra,
  conferirMotivoNoVocabulario,
  MENSAGEM_FUNIL_DE_OUTRA_EMPRESA,
  MENSAGEM_DA_REGRA_CONVERTIDA,
  type DepsDeRegras,
} from "./regras-automaticas-admin";

function bancoQueRecusaAoAtualizar(erro: {
  code?: string;
  message: string;
}): DepsDeRegras["supabase"] {
  const leitura = {
    select: () => leitura,
    eq: () => leitura,
    maybeSingle: () =>
      Promise.resolve({
        data: { id: "r1", trigger_event: "lead.created", trigger_config: null, actions: [] },
        error: null,
      }),
  };
  const escrita = {
    eq: () => escrita,
    select: () => escrita,
    single: () => Promise.resolve({ data: null, error: erro }),
  };
  return {
    from: () => ({ select: leitura.select, update: () => escrita }),
  } as unknown as DepsDeRegras["supabase"];
}

const deps = (erro: { code?: string; message: string }, t?: (s: string) => string) =>
  ({
    supabase: bancoQueRecusaAoAtualizar(erro),
    admin: {} as DepsDeRegras["admin"],
    organizationId: "org-1",
    actor: { type: "user", id: "u-1" },
    responsavel: "u-1",
    requestId: "req-1",
    t,
  }) as unknown as DepsDeRegras;

async function recusaDe(d: DepsDeRegras): Promise<ApiError> {
  try {
    await alterarRegra(d, "r1", { is_active: true });
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("deveria ter recusado");
}

describe("alterarRegra: religar regra já convertida em automação ligada", () => {
  it("PT409 do gatilho vira 409 com a mensagem legível", async () => {
    const err = await recusaDe(
      deps({ code: "PT409", message: "regra_convertida_com_automacao_ligada" }),
    );
    expect(err.status).toBe(409);
    expect(err.code).toBe("rule_converted_to_automation");
    expect(err.message).toBe(
      "Esta regra foi convertida em uma automação. Desligue a automação antes de religar a regra.",
    );
    expect(err.message).toBe(MENSAGEM_DA_REGRA_CONVERTIDA);
  });

  it("a mensagem passa pelo tradutor de quem pediu (en/es)", async () => {
    const err = await recusaDe(deps({ code: "PT409", message: "x" }, (texto) => `[en] ${texto}`));
    expect(err.message).toBe(`[en] ${MENSAGEM_DA_REGRA_CONVERTIDA}`);
  });

  it("qualquer outro erro do banco continua sendo 500 interno (não vira 409)", async () => {
    const err = await recusaDe(deps({ code: "23505", message: "duplicate key" }));
    expect(err.status).toBe(500);
    expect(err.code).toBe("internal_error");
  });
});

describe("conferirMotivoNoVocabulario: o funil é lido COM a organização (B1)", () => {
  function bancoDeFunis(funis: Array<{ id: string; organization_id: string; settings?: unknown }>) {
    const lidas: Array<Record<string, unknown>> = [];
    const supabase = {
      from: (tabela: string) => {
        const filtros: Record<string, unknown> = {};
        const q = {
          select: () => q,
          eq: (c: string, v: unknown) => {
            filtros[c] = v;
            return q;
          },
          maybeSingle: () => {
            lidas.push({ tabela, ...filtros });
            const linha = tabela === "crm_pipelines"
              ? funis.find((f) => Object.entries(filtros).every(([c, v]) => (f as Record<string, unknown>)[c] === v))
              : undefined;
            return Promise.resolve({ data: linha ?? null, error: null });
          },
        };
        return q;
      },
    };
    return { supabase: supabase as unknown as DepsDeRegras["supabase"], lidas };
  }
  const acao = (pipeline_id: string) => [{ type: "create_or_move_lead", config: { pipeline_id, lost_reason: "Motivo qualquer" } }];
  const depsCom = (supabase: DepsDeRegras["supabase"]) =>
    ({ supabase, admin: {}, organizationId: "org-1", actor: { type: "user", id: "u" }, responsavel: "u", requestId: "r" }) as unknown as DepsDeRegras;

  it("funil de OUTRA organização: 422 e a leitura leva organization_id (nada do vocabulário alheio vaza)", async () => {
    const { supabase, lidas } = bancoDeFunis([{ id: "f-alheio", organization_id: "org-2", settings: { lost_reasons: ["X"] } }]);
    const erro = await conferirMotivoNoVocabulario(depsCom(supabase), acao("f-alheio")).catch((e) => e);
    expect(erro).toBeInstanceOf(ApiError);
    expect((erro as ApiError).status).toBe(422);
    expect((erro as ApiError).message).toBe(MENSAGEM_FUNIL_DE_OUTRA_EMPRESA);
    expect(lidas[0]).toMatchObject({ tabela: "crm_pipelines", organization_id: "org-1" });
  });

  it("funil de outra organização que não existe também é 422, sem pista de que existe em outra", async () => {
    const { supabase } = bancoDeFunis([]);
    const erro = await conferirMotivoNoVocabulario(depsCom(supabase), acao("f-inexistente")).catch((e) => e);
    expect((erro as ApiError).status).toBe(422);
  });
});
