/**
 * O núcleo dos campos da organização (1015) contra um banco EM MEMÓRIA que só entende o que o
 * PostgREST entende (filtros `eq`, `insert`, `update`, `delete`). Ele aplica de verdade o filtro de
 * organização — é o que o isolamento entre organizações depende de o núcleo mandar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const auditados = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async (e: Record<string, unknown>) => void auditados.push(e)) }));
const rpc = vi.hoisted(() => vi.fn(async () => ({ data: { total: 4, preenchidos: 3 }, error: null })));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
const logados = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/logger", () => ({
  logger: { error: (_m: string, c: Record<string, unknown>) => void logados.push(c), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import type { SupabaseClient } from "@supabase/supabase-js";

import { alterarDefinicao, criarDefinicao, listarDefinicoes, removerDefinicao } from "./administracao";
import { COTA_DE_CAMPOS_POR_ENTIDADE } from "./definicoes";
import { MENSAGEM_DE_FALHA_INTERNA } from "@/lib/api/wrappers";
import type { Role } from "@/lib/auth/types";

type Linha = Record<string, unknown>;

/** Chamadas à RPC da adoção do legado (1015), feita pelo cliente da porta antes de criar. */
const adocoes: unknown[] = [];

function bancoEmMemoria(linhas: Linha[], falhaDoBanco?: { code: string; message: string }): SupabaseClient {
  let seq = 0;
  const from = () => {
    const filtros: Array<[string, unknown]> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let carga: Linha | null = null;
    const casa = (l: Linha) => filtros.every(([c, v]) => l[c] === v);
    const executar = () => {
      if (falhaDoBanco) return { data: null, error: falhaDoBanco };
      if (op === "insert") {
        const nova: Linha = { id: `id-${++seq}`, created_at: "t", updated_at: "t", ...carga! };
        if (linhas.some((l) => l.organization_id === nova.organization_id && String(l.key).toLowerCase() === String(nova.key).toLowerCase())) {
          return { data: null, error: { code: "23505", message: "dup" } };
        }
        linhas.push(nova);
        return { data: [nova], error: null };
      }
      const alvo = linhas.filter(casa);
      if (op === "update") alvo.forEach((l) => Object.assign(l, carga));
      if (op === "delete") alvo.forEach((l) => linhas.splice(linhas.indexOf(l), 1));
      return { data: alvo, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      insert: (c: Linha) => ((op = "insert"), (carga = c), q),
      update: (c: Linha) => ((op = "update"), (carga = c), q),
      delete: () => ((op = "delete"), q),
      eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
      order: () => q,
      maybeSingle: async () => {
        const r = executar();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      single: async () => {
        const r = executar();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then: (ok: (v: unknown) => unknown) => Promise.resolve(executar()).then(ok),
    };
    return q;
  };
  const rpcDaPorta = async (nome: string, args: unknown) => {
    adocoes.push({ nome, args });
    return { data: 0, error: null };
  };
  return { from, rpc: rpcDaPorta } as unknown as SupabaseClient;
}

const ORG_A = "org-a";
const ORG_B = "org-b";
let linhas: Linha[];
const deps = (org: string, papel: Role = "admin") => ({
  supabase: bancoEmMemoria(linhas),
  organizationId: org,
  actor: { type: "user" as const, id: "u1" },
  requestId: "req",
  papel,
});

beforeEach(() => {
  auditados.length = 0;
  logados.length = 0;
  adocoes.length = 0;
  linhas = [
    { id: "b1", organization_id: ORG_B, entidade: "negocio", key: "segredo_b", label: "B", type: "text", config: {}, position: 1000 },
  ];
});

describe("campos da organização: isolamento, imutáveis, cota e audit", () => {
  it("lista só a organização da porta — a de B não aparece para A", async () => {
    await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "origem", label: "Origem", type: "text" });
    expect((await listarDefinicoes(deps(ORG_A))).map((d) => d.key)).toEqual(["origem"]);
  });

  it("alterar ou excluir a definição de OUTRA organização responde 404 e não mexe nela", async () => {
    await expect(alterarDefinicao(deps(ORG_A), "b1", { label: "Hack" })).rejects.toMatchObject({ status: 404 });
    await expect(removerDefinicao(deps(ORG_A), "b1")).rejects.toMatchObject({ status: 404 });
    expect(linhas.find((l) => l.id === "b1")?.label).toBe("B");
  });

  it("chave repetida sem diferenciar maiúsculas é 409, inclusive entre contato e negócio", async () => {
    await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "cidade", label: "Cidade", type: "text" });
    await expect(
      criarDefinicao(deps(ORG_A), { entidade: "contato", key: "Cidade", label: "Cidade", type: "text" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("a cota é por entidade: o 51º campo de negócio é 422, o de contato ainda entra", async () => {
    for (let i = 0; i < COTA_DE_CAMPOS_POR_ENTIDADE; i += 1) {
      linhas.push({ id: `n${i}`, organization_id: ORG_A, entidade: "negocio", key: `n${i}`, label: "N", type: "text", config: {}, position: i });
    }
    await expect(
      criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "mais_um", label: "X", type: "text" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      criarDefinicao(deps(ORG_A), { entidade: "contato", key: "do_contato", label: "X", type: "text" }),
    ).resolves.toMatchObject({ key: "do_contato" });
  });

  it("lista fechada sem opção é 422 antes de tocar no banco", async () => {
    await expect(
      criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "tipo", label: "Tipo", type: "select" }),
    ).rejects.toMatchObject({ status: 422 });
    expect(linhas.some((l) => l.key === "tipo")).toBe(false);
  });

  it("alterar faz merge do config por chave e `null` tira a chave", async () => {
    const d = await criarDefinicao(deps(ORG_A), {
      entidade: "negocio",
      key: "cep",
      label: "CEP",
      type: "text",
      config: { padrao: "^\\d{8}$", mensagem_padrao: "Só números" },
    });
    await alterarDefinicao(deps(ORG_A), d.id, { config: { mensagem_padrao: undefined, padrao: "^\\d{5}-?\\d{3}$" } });
    expect(linhas.find((l) => l.id === d.id)?.config).toEqual({ padrao: "^\\d{5}-?\\d{3}$", mensagem_padrao: "Só números" });
    await alterarDefinicao(deps(ORG_A), d.id, { config: { mensagem_padrao: null as unknown as string } });
    expect(linhas.find((l) => l.id === d.id)?.config).toEqual({ padrao: "^\\d{5}-?\\d{3}$" });
  });

  it("criar, alterar e excluir auditam com a organização da porta; a exclusão leva a contagem, nunca valor", async () => {
    const d = await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "origem", label: "Origem", type: "text" });
    await alterarDefinicao(deps(ORG_A), d.id, { label: "Origem do lead" });
    const r = await removerDefinicao(deps(ORG_A), d.id);
    expect(r.registros_com_valor).toBe(3);
    expect(auditados.map((a) => a.action)).toEqual(["custom_field.created", "custom_field.updated", "custom_field.deleted"]);
    expect(auditados.every((a) => a.organizationId === ORG_A && a.actorUserId === "u1")).toBe(true);
    expect(auditados[2]?.metadata).toEqual({ entidade: "negocio", key: "origem", registros_com_valor: 3 });
    expect(rpc).toHaveBeenCalledWith("fn_estatisticas_do_campo_personalizado", {
      p_org: ORG_A,
      p_entidade: "negocio",
      p_key: "origem",
    });
  });
});

describe("quem vê o campo (`publico`) e a falha do banco", () => {
  it("só administrador muda `publico`: gerente recebe 403 e nada é gravado", async () => {
    const d = await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "margem", label: "Margem", type: "number" });
    await expect(alterarDefinicao(deps(ORG_A, "manager"), d.id, { publico: false })).rejects.toMatchObject({ status: 403 });
    await expect(alterarDefinicao(deps(ORG_A, "agent"), d.id, { publico: false })).rejects.toMatchObject({ status: 403 });
    expect(linhas.find((l) => l.id === d.id)?.publico).toBe(true);
    await alterarDefinicao(deps(ORG_A), d.id, { publico: false });
    expect(linhas.find((l) => l.id === d.id)?.publico).toBe(false);
  });

  it("gerente não cria campo já restrito; o campo público ele cria (a porta é que exige admin)", async () => {
    await expect(
      criarDefinicao(deps(ORG_A, "manager"), { entidade: "contato", key: "cpf", label: "CPF", type: "text", publico: false }),
    ).rejects.toMatchObject({ status: 403 });
    expect(linhas.some((l) => l.key === "cpf")).toBe(false);
  });

  it("criar adota o legado antes, pela organização da porta", async () => {
    await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "origem", label: "Origem", type: "text" });
    expect(adocoes).toEqual([{ nome: "fn_adotar_campos_legados_da_organizacao", args: { p_org: ORG_A } }]);
  });

  it("erro do Postgres vira 500 com mensagem genérica; o detalhe vai só para o log, com o requestId", async () => {
    const quebrado = {
      ...deps(ORG_A),
      supabase: bancoEmMemoria(linhas, { code: "XX000", message: 'relation "custom_field_definitions" column "x" segredo' }),
    };
    const erro = await listarDefinicoes(quebrado).catch((e: unknown) => e);
    expect(erro).toMatchObject({ status: 500, code: "internal_error" });
    expect(JSON.stringify(erro)).not.toContain("segredo");
    expect((erro as Error).message).toBe(MENSAGEM_DE_FALHA_INTERNA);
    expect(logados).toEqual([expect.objectContaining({ request_id: "req", causa: expect.stringContaining("segredo") })]);
  });
});

describe("A IA pode ler este campo (1053)", () => {
  it("campo NOVO sem a marca nasce desmarcado: o insert grava ia_pode_ler false explícito", async () => {
    const d = await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "bairro", label: "Bairro", type: "text" });
    expect(linhas.find((l) => l.id === d.id)?.ia_pode_ler).toBe(false);
  });

  it("criar já marcado grava true; contato também tem a marca", async () => {
    const d = await criarDefinicao(deps(ORG_A), {
      entidade: "contato",
      key: "profissao",
      label: "Profissão",
      type: "text",
      ia_pode_ler: true,
    });
    expect(linhas.find((l) => l.id === d.id)?.ia_pode_ler).toBe(true);
  });

  it("alterar a marca grava e audita com o nome do que mudou", async () => {
    const d = await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "obs", label: "Obs", type: "text", ia_pode_ler: true });
    await alterarDefinicao(deps(ORG_A), d.id, { ia_pode_ler: false });
    expect(linhas.find((l) => l.id === d.id)?.ia_pode_ler).toBe(false);
    expect(auditados.at(-1)).toMatchObject({
      action: "custom_field.updated",
      organizationId: ORG_A,
      metadata: expect.objectContaining({ campos_alterados: ["ia_pode_ler"] }),
    });
  });
});

describe("excluir o campo que a IA não lia não devolve os valores a ela", () => {
  const chamadasDaMarca = () =>
    (rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>).filter(
      ([nome]) => nome === "fn_atualizar_setting_da_organizacao",
    );

  it("desmarcado: marca a chave ANTES de apagar a definição", async () => {
    const d = await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "Renda", label: "Renda", type: "text" });
    rpc.mockClear();
    await removerDefinicao(deps(ORG_A), d.id);
    expect(chamadasDaMarca().map(([, a]) => a)).toEqual([
      { p_org: ORG_A, p_caminho: ["campos_excluidos_fora_da_ia", "renda"], p_valor: true },
    ]);
  });

  it("restrito, mesmo marcado, também fica marcado ao excluir", async () => {
    const d = await criarDefinicao(deps(ORG_A), {
      entidade: "contato",
      key: "cpf_interno",
      label: "CPF interno",
      type: "text",
      publico: false,
      ia_pode_ler: true,
    });
    rpc.mockClear();
    await removerDefinicao(deps(ORG_A), d.id);
    expect(chamadasDaMarca()).toHaveLength(1);
  });

  it("público e marcado: a IA já lia, nada a marcar", async () => {
    const d = await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "cidade", label: "Cidade", type: "text", ia_pode_ler: true });
    rpc.mockClear();
    await removerDefinicao(deps(ORG_A), d.id);
    expect(chamadasDaMarca()).toHaveLength(0);
  });

  it("se a marca não grava, a definição não é apagada", async () => {
    const d = await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "segredo", label: "Segredo", type: "text" });
    (rpc as unknown as { mockImplementation: (f: (nome: string) => Promise<unknown>) => void }).mockImplementation(
      async (nome: string) =>
        nome === "fn_atualizar_setting_da_organizacao"
          ? { data: null, error: { message: "fora do ar" } }
          : { data: { total: 4, preenchidos: 3 }, error: null },
    );
    try {
      await expect(removerDefinicao(deps(ORG_A), d.id)).rejects.toMatchObject({ status: 500 });
      expect(linhas.some((l) => l.id === d.id)).toBe(true);
    } finally {
      rpc.mockImplementation(async () => ({ data: { total: 4, preenchidos: 3 }, error: null }));
    }
  });

  it("criar de novo a mesma chave tira a marca: a definição nova decide", async () => {
    rpc.mockClear();
    await criarDefinicao(deps(ORG_A), { entidade: "negocio", key: "Renda", label: "Renda", type: "text", ia_pode_ler: true });
    expect(chamadasDaMarca().map(([, a]) => a)).toEqual([
      { p_org: ORG_A, p_caminho: ["campos_excluidos_fora_da_ia", "renda"], p_valor: null },
    ]);
  });
});
