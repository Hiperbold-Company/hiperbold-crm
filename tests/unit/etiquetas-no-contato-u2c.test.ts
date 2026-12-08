// @vitest-environment node
/**
 * PARTE 2c — negócio SEM contato nas automações grava pela DIFERENÇA.
 *
 * A automação ("Adicionar tag" e "Alterar campo" em Negócio › Tags) num negócio
 * sem contato manda ao PATCH só o que pôr e o que tirar (`tags_adicionar` /
 * `tags_remover`), nunca a lista montada da leitura: se um contato for ligado
 * entre a leitura e a escrita, o handler grava no contato sem tirar nada dele.
 *
 * O handler do negócio é dublê só para CAPTURAR o que a automação manda; a
 * semântica da diferença no handler é medida em `etiquetas-no-contato-u2a`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  update: vi.fn(async (_s: unknown, _c: unknown, id: string) => ({ id, tags: ["velha", "nova"] })),
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({
  createLeadHandler: vi.fn(),
  moveLeadHandler: vi.fn(),
  moverParaOutroFunilHandler: vi.fn(),
  updateLeadHandler: h.update,
}));
vi.mock("@/app/api/v1/contacts/_handler", () => ({ patchContactHandler: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/atendimento/origem", () => ({ observeServiceOrigin: vi.fn(async () => "humano") }));
vi.mock("@/lib/leads/activity-emitter", async (orig) => ({
  ...((await orig()) as object),
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));

import { criarExecutorDeEfeitos, executarOperacoes, type Contexto } from "@/lib/automacoes/efeitos";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONTATO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const LEAD = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3";

/** Só o que a automação lê: o negócio (sem contato) e o funil (sem campos). */
function banco(tagsDoNegocio: string[]) {
  const from = (tabela: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
    q.maybeSingle = async () =>
      tabela === "crm_leads"
        ? { data: { id: LEAD, contact_id: null, tags: tagsDoNegocio, status: "open" }, error: null }
        : { data: null, error: null };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
    return q;
  };
  return { from, rpc: vi.fn(async () => ({ data: null, error: null })) };
}

function fatos(tagsDoNegocio: string[]) {
  return {
    contato: { id: CONTATO, name: "Maria", email: null, phone_number: null, birthdate: null, tags: [], custom_fields: {} },
    negocio: {
      id: LEAD,
      title: "Negócio",
      pipeline_id: "funil-1",
      stage_id: "etapa-1",
      status: "open",
      value_cents: null,
      owner_user_id: null,
      source: "manual",
      tags: tagsDoNegocio,
      expected_close_date: null,
      custom_fields: {},
    },
    negocios: [],
    vars: {},
  };
}

function contexto(tagsDoNegocio: string[]): Contexto {
  return {
    admin: banco(tagsDoNegocio) as never,
    org: ORG,
    pointerId: "p-1",
    enrollmentId: "e-1",
    chave: "op-1:1",
    contatoId: CONTATO,
    fatos: fatos(tagsDoNegocio) as never,
    handler: { organization_id: ORG, actor: { type: "webhook_source", id: "p-1" }, requestId: "auto:1" } as never,
    agora: new Date("2026-12-08T12:00:00Z"),
  };
}

const enviado = () => (h.update.mock.calls.at(-1) as unknown[] | undefined)?.[3] as Record<string, unknown> | undefined;

beforeEach(() => vi.clearAllMocks());

describe("automação num negócio SEM contato: a diferença, nunca a lista montada", () => {
  it("'Adicionar tag': só tags_adicionar", async () => {
    const c = contexto(["velha"]);
    const executor = criarExecutorDeEfeitos(c.admin, { podeProduzir: async () => true });
    const r = await executor.executar({
      enrollment: { id: "e-1", organization_id: ORG, contact_id: CONTATO, pointer_id: "p-1" },
      node: {
        id: "acao-1",
        type: "crm_action",
        label: "Tags",
        position: { x: 0, y: 0 },
        config: { actions: [{ type: "add_tags", target: "lead", tags: ["Nova"] }], on_error: "route" },
      },
      fatos: fatos(["velha"]),
      chave: "acao-1:1",
    } as never);
    expect(r.desfecho).toEqual({ ok: true });
    expect(enviado()).toEqual({ tags_adicionar: ["Nova"] });
  });

  it("'Alterar campo' › Substituir: a diferença contra a base (sai a velha, entra a nova)", async () => {
    const r = await executarOperacoes(contexto(["Velha", "fica"]), [
      { target: { scope: "lead", key: "tags" }, op: "set", value: "fica, nova" } as never,
    ]);
    expect(r.ok).toBe(true);
    expect(enviado()).toEqual({ tags_adicionar: ["nova"], tags_remover: ["velha"] });
    expect(enviado()).not.toHaveProperty("tags");
  });

  it("'Alterar campo' › Limpar: só tags_remover", async () => {
    const r = await executarOperacoes(contexto(["a", "b"]), [
      { target: { scope: "lead", key: "tags" }, op: "clear" } as never,
    ]);
    expect(r.ok).toBe(true);
    expect(enviado()).toEqual({ tags_remover: ["a", "b"] });
  });
});
