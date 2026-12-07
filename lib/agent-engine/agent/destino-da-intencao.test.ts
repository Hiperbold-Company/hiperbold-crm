import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";

// A troca de funil é o EFEITO observável. A fronteira dublada é o handler que
// fala com a RPC (`moverParaOutroFunilHandler`, provado contra banco em memória
// em `tests/unit/mover-negocio-entre-funis.test.ts`); `levaParaOFunil` — a
// escolha da etapa e a tradução das recusas — roda DE VERDADE aqui, e é a mesma
// que a automação chama (#2155).
vi.mock("@/app/api/v1/leads/_handler", () => ({
  moverParaOutroFunilHandler: vi.fn(async (_a: unknown, _c: unknown, id: string) => ({ id, pipeline_id: "pipe-b" })),
}));

// O card adicional (consórcio ↔ investimentos) tem o arquivo próprio
// `destino-da-intencao-produtos.test.ts`.
vi.mock("@/lib/leads/abre-card-adicional", () => ({
  abreCardAdicionalNoFunil: vi.fn(),
}));

import { moverParaOutroFunilHandler } from "@/app/api/v1/leads/_handler";

import { TITULO_AVISO_DE_DESTINO_RECUSADO, tituloDoAvisoDeDestinoRecusado } from "./aviso-de-destino-recusado";
import { aplicaDestinoDaIntencao } from "./destino-da-intencao";

const mover = vi.mocked(moverParaOutroFunilHandler);

const handlerCtx: HandlerCtx = {
  organization_id: "org-1",
  actor: { type: "ai_agent", id: "job-1", role: "ai_operator", agent_id: "agent-vendas" },
  requestId: "job-1",
};

/** As etapas do funil destino que `levaParaOFunil` lê. */
const ETAPAS_DO_B = [
  { id: "stage-b0", organization_id: "org-1", pipeline_id: "pipe-b", position: 0, is_won: true, is_lost: false, is_archived: false },
  { id: "stage-b1", organization_id: "org-1", pipeline_id: "pipe-b", position: 1000, is_won: false, is_lost: false, is_archived: false },
  { id: "stage-b2", organization_id: "org-1", pipeline_id: "pipe-b", position: 2000, is_won: false, is_lost: false, is_archived: false },
];

/**
 * Supabase fake que APLICA os `eq` e o `order`: `crm_leads` devolve os negócios
 * dados, `crm_stages` as etapas do destino. Toda cadeia é aguardável.
 */
function tabelas(linhas: unknown[], etapas: unknown[] = ETAPAS_DO_B) {
  return (tabela: string) => {
    const dados = (tabela === "crm_stages" ? etapas : linhas) as Record<string, unknown>[];
    const filtros: Array<[string, unknown]> = [];
    let ordem: string | null = null;
    const resultado = () => {
      const r = dados.filter((l) => filtros.every(([c, v]) => l[c] === v));
      return ordem ? [...r].sort((x, y) => Number(x[ordem!]) - Number(y[ordem!])) : r;
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => {
        filtros.push([c, v]);
        return q;
      },
      order: (c: string) => {
        ordem = c;
        return q;
      },
      then: (ok: (v: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: resultado(), error: null }).then(ok),
    };
    return q;
  };
}

function adminCom(linhas: unknown[]) {
  return { from: tabelas(linhas) } as never;
}

function negocio(id: string, pipeline: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    organization_id: "org-1",
    pipeline_id: pipeline,
    status: "open",
    contact_id: "c1",
    last_activity_at: "2026-10-04T12:00:00+00:00",
    created_at: "2026-10-01T12:00:00+00:00",
    title: "Negócio",
    description: null,
    value_cents: null,
    currency: "BRL",
    owner_user_id: null,
    owner_agent_id: null,
    expected_close_date: null,
    tags: [],
    source: null,
    custom_fields: {},
    source_metadata: {},
    ...extra,
  };
}

function deps(admin: never, destinoPipelineId = "pipe-b", destinoStageId: string | null = "stage-b1") {
  return {
    admin,
    organizationId: "org-1",
    contactId: "c1",
    destinoPipelineId,
    destinoStageId,
    handlerCtx,
  };
}

describe("aplicaDestinoDaIntencao (#2155 — o card vai para o funil da intenção)", () => {
  beforeEach(() => mover.mockClear());

  it("card no funil de ENTRADA, destino declarado → o MESMO negócio vai para o funil destino", async () => {
    const r = await aplicaDestinoDaIntencao(deps(adminCom([negocio("lead-1", "pipe-entrada")])));

    expect(r.status).toBe("transferido");
    expect(r.origemId).toBe("lead-1");
    // Nada é clonado (decisão de 07/12/2026): o negócio levado É a origem.
    expect(r.movidoId).toBe("lead-1");
    expect(r.cloneId).toBeUndefined();
    expect(mover).toHaveBeenCalledTimes(1);
    expect(mover.mock.calls[0]![2]).toBe("lead-1");
    expect(mover.mock.calls[0]![3]).toEqual({
      to_stage_id: "stage-b1",
      // A linha do tempo diz QUEM levou o card: o roteador, não "a automação".
      reason: "Levado para outro funil pelo roteador de intenção",
      // Só negócio aberto, perguntado na leitura que trava a RPC.
      exigirAberto: true,
    });
  });

  it("card JÁ no funil destino → nada a fazer (idempotente em toda mensagem seguinte)", async () => {
    const r = await aplicaDestinoDaIntencao(deps(adminCom([negocio("lead-1", "pipe-b")])));

    expect(r.status).toBe("ja_no_destino");
    expect(mover).not.toHaveBeenCalled();
  });

  it("destino já com OUTRO negócio aberto → não duplica o card do cliente", async () => {
    const r = await aplicaDestinoDaIntencao(
      deps(adminCom([negocio("lead-1", "pipe-entrada"), negocio("lead-2", "pipe-b")])),
    );

    expect(r.status).toBe("destino_ocupado");
    expect(mover).not.toHaveBeenCalled();
  });

  it("sem negócio aberto → sem card a mover, nunca lança", async () => {
    const r = await aplicaDestinoDaIntencao(deps(adminCom([])));

    expect(r.status).toBe("sem_negocio");
    expect(mover).not.toHaveBeenCalled();
  });

  it("etapa declarada que não é do funil destino → recusado com o código, nada movido", async () => {
    const r = await aplicaDestinoDaIntencao(
      deps(adminCom([negocio("lead-1", "pipe-entrada")]), "pipe-b", "stage-de-outro-funil"),
    );

    expect(r.status).toBe("recusado");
    expect(r.error).toBe("stage_pipeline_mismatch");
    expect(mover).not.toHaveBeenCalled();
  });

  it("etapa declarada de fechamento → recusado, nada movido (o handler sozinho aceitaria)", async () => {
    const r = await aplicaDestinoDaIntencao(deps(adminCom([negocio("lead-1", "pipe-entrada")]), "pipe-b", "stage-b0"));

    expect(r.status).toBe("recusado");
    expect(r.error).toBe("stage_destino_terminal");
    expect(mover).not.toHaveBeenCalled();
  });

  it("sem etapa declarada → a primeira etapa ABERTA do destino (nunca a de ganho na posição 0)", async () => {
    await aplicaDestinoDaIntencao(deps(adminCom([negocio("lead-1", "pipe-entrada")]), "pipe-b", null));

    expect(mover.mock.calls[0]![3]).toMatchObject({ to_stage_id: "stage-b1" });
  });
});

// ─── #2297, caminho 1: a recusa NÃO morre no `runLog.warn` ──────────────────
//
// Sem captura, a recusa subia até o `catch` de `inbound-turn.ts` — que faz
// certo em não derrubar a resposta ao lead, mas só conseguia um `runLog.warn`:
// negócio aberto (nada se perde) e ninguém sabendo. `aplicaDestinoDaIntencao`
// devolve `recusado` com o código e abre o aviso na Central apontando para o
// negócio — o único id que ele conhece e o `catch` de inbound não conhecia.
//
// Com a troca virando UMA RPC (07/12/2026), toda recusa de negócio (4xx) quer
// dizer "nada mudou", então TODAS abrem o aviso — antes só a régua de campos,
// porque as outras podiam lançar com o clone já criado. Falha de banco (5xx)
// segue subindo ao `catch` do turno, sem aviso.

/** Supabase com as duas superfícies: leitura de negócio E escrita de aviso. */
function adminComAvisos(
  linhas: unknown[],
  { jaAberto = false, locale = null }: { jaAberto?: boolean; locale?: string | null } = {},
) {
  const inseridos: Record<string, unknown>[] = [];
  const leitura = tabelas(linhas);
  const from = (tabela: string) => {
    if (tabela === "organizations") {
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { locale }, error: null }) }) }),
      };
    }
    if (tabela !== "agent_inbox_items") return leitura(tabela);
    const cadeia: Record<string, unknown> = {};
    const encadeia = () => cadeia;
    for (const nome of ["select", "eq", "limit"]) cadeia[nome] = encadeia;
    cadeia.maybeSingle = async () => ({ data: jaAberto ? { id: "aviso-aberto" } : null, error: null });
    cadeia.insert = (linha: Record<string, unknown>) => {
      inseridos.push(linha);
      return { error: null };
    };
    return cadeia;
  };
  return { cliente: { from } as never, inseridos };
}

describe("recusa da troca abre o aviso na Central (#2297, caminho 1)", () => {
  beforeEach(() => mover.mockClear());

  it("campos obrigatórios da etapa de DESTINO → recusado com o código, negócio apontado e aviso aberto", async () => {
    mover.mockRejectedValueOnce(
      new ApiError(422, "required_fields_missing", { faltando: [] }, "job-1", "Preencha os campos"),
    );
    const { cliente, inseridos } = adminComAvisos([negocio("lead-1", "pipe-entrada")]);

    const r = await aplicaDestinoDaIntencao(deps(cliente));

    expect(r.status).toBe("recusado");
    expect(r.error).toBe("required_fields_missing");
    expect(r.origemId).toBe("lead-1");
    expect(inseridos).toHaveLength(1);
    expect(inseridos[0]).toMatchObject({
      organization_id: "org-1",
      kind: "other",
      severity: "warn",
      ref_kind: "lead",
      ref_id: "lead-1",
      title: TITULO_AVISO_DE_DESTINO_RECUSADO,
    });
    expect(String(inseridos[0]!.body)).toContain("campos obrigatórios");
  });

  it("negócio encerrado entre a leitura e a troca (lead_not_open do handler) → o MESMO aviso", async () => {
    mover.mockRejectedValueOnce(new ApiError(422, "lead_not_open", undefined, "job-1", "Só aberto"));
    const { cliente, inseridos } = adminComAvisos([negocio("lead-1", "pipe-entrada")]);

    const r = await aplicaDestinoDaIntencao(deps(cliente));

    expect(r.status).toBe("recusado");
    expect(r.error).toBe("lead_not_open");
    expect(inseridos).toHaveLength(1);
    expect(String(inseridos[0]!.body)).toContain("lead_not_open");
  });

  it("recusa decidida antes do handler (etapa de fechamento) → o MESMO aviso", async () => {
    const { cliente, inseridos } = adminComAvisos([negocio("lead-1", "pipe-entrada")]);

    const r = await aplicaDestinoDaIntencao({ ...deps(cliente), destinoStageId: "stage-b0" });

    expect(r.status).toBe("recusado");
    expect(inseridos).toHaveLength(1);
    expect(mover).not.toHaveBeenCalled();
  });

  it("já existe aviso aberto para este negócio → não empilha o segundo", async () => {
    mover.mockRejectedValueOnce(new ApiError(422, "required_fields_missing", { faltando: [] }, "job-1", "x"));
    const { cliente, inseridos } = adminComAvisos([negocio("lead-1", "pipe-entrada")], {
      jaAberto: true,
    });

    const r = await aplicaDestinoDaIntencao(deps(cliente));

    expect(r.status).toBe("recusado");
    expect(inseridos).toHaveLength(0);
  });

  it("troca que PASSA → nenhum aviso (controle)", async () => {
    const { cliente, inseridos } = adminComAvisos([negocio("lead-1", "pipe-entrada")]);

    const r = await aplicaDestinoDaIntencao(deps(cliente));

    expect(r.status).toBe("transferido");
    expect(inseridos).toHaveLength(0);
  });

  it("organização em espanhol → título e corpo em espanhol, e a dedup compara o título traduzido", async () => {
    mover.mockRejectedValueOnce(
      new ApiError(422, "required_fields_missing", { faltando: [] }, "job-1", "Preencha os campos"),
    );
    const { cliente, inseridos } = adminComAvisos([negocio("lead-1", "pipe-entrada")], { locale: "es" });

    await aplicaDestinoDaIntencao(deps(cliente));

    expect(tituloDoAvisoDeDestinoRecusado("es")).not.toBe(TITULO_AVISO_DE_DESTINO_RECUSADO);
    expect(inseridos[0]!.title).toBe(tituloDoAvisoDeDestinoRecusado("es"));
    expect(String(inseridos[0]!.body)).toContain("campos obligatorios");
  });

  it("falha de banco (5xx) volta ao chamador, sem aviso", async () => {
    mover.mockRejectedValueOnce(new ApiError(500, "internal_error", undefined, "job-1", "falha"));
    const { cliente, inseridos } = adminComAvisos([negocio("lead-1", "pipe-entrada")]);

    await expect(aplicaDestinoDaIntencao(deps(cliente))).rejects.toMatchObject({ code: "internal_error" });
    expect(inseridos).toHaveLength(0);
  });
});
