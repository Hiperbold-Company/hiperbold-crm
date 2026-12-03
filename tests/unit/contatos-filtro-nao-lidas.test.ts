/**
 * O chip "Com mensagem sem ler" da tela de Contatos: contatos com ALGUMA conversa de contador
 * `unread_count_for_assignee > 0` (o mesmo do Inbox e do "marcar como não lida").
 *
 * Três camadas, como `contatos-filtro-campo-condicoes.test.ts`: a forma (schema, URL, corpo de
 * lote), o que a consulta PEDE ao PostgREST (gravador do builder) e o CONJUNTO que sai sobre o banco
 * em memória, com duas organizações. O esperado é escrito à mão a partir dos dados. A lista, a
 * contagem e o alvo da exclusão/exportação em lote saem da MESMA consulta, e o último bloco prova
 * que dão o mesmo conjunto.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/contacts/cpf-do-contato", () => ({ idsPorHashDeCpf: vi.fn(async () => ({ ids: [], error: null })) }));

import { resolverAlvoDeLote } from "@/lib/contacts/alvo-de-lote";
import { consultaDeContatos, contarContatos, filtraPorNegocio, idsDoFiltro, semJuncoes } from "@/lib/contacts/consulta";
import { resumoDoFiltroParaAuditoria, temFiltro } from "@/lib/contacts/filtros";
import { filtrosFromParams, filtrosParaCorpo, filtrosToParams, quantidadeDeFiltros } from "@/lib/contacts/filtros-url";
import { contactListQuerySchema, contactsBulkDeleteSchema, filtrosDeContatosSchema } from "@/lib/schemas/contacts";

import { clienteEmMemoria, criarBanco } from "./helpers/supabase-em-memoria";

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const F1 = "f1111111-1111-4111-8111-111111111111";
const uid = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const filtros = (entrada: Record<string, unknown>) => filtrosDeContatosSchema.parse(entrada);
const ctxDe = (organizationId: string) => ({ organizationId, requestId: "r", timezone: "UTC" });
const t = (s: string) => s;

function gravador() {
  const chamadas: Array<[string, ...unknown[]]> = [];
  const builder: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_alvo, metodo: string) => (...args: unknown[]) => {
        chamadas.push([metodo, ...args]);
        return builder;
      },
    },
  );
  return { supabase: { from: () => builder } as never, chamadas };
}

describe("a forma do filtro", () => {
  it("aceita 'true'/true; desligado ('false', ausente) SAI AUSENTE; valor inventado é recusado", () => {
    expect(filtros({ nao_lidas: "true" }).nao_lidas).toBe(true);
    expect(filtros({ nao_lidas: true }).nao_lidas).toBe(true);
    for (const desligado of [{ nao_lidas: "false" }, { nao_lidas: false }, {}]) {
      expect(filtros(desligado).nao_lidas).toBeUndefined();
    }
    expect(filtrosDeContatosSchema.safeParse({ nao_lidas: "talvez" }).success).toBe(false);
    expect(contactListQuerySchema.safeParse({ nao_lidas: "true" }).success).toBe(true);
    expect(contactListQuerySchema.safeParse({ nao_lidas: "1" }).success).toBe(false);
  });

  it("conta como filtro ligado, entra na contagem da tela e na auditoria (sem texto pessoal)", () => {
    expect(temFiltro({ nao_lidas: true })).toBe(true);
    expect(temFiltro({})).toBe(false);
    expect(quantidadeDeFiltros({ nao_lidas: true })).toBe(1);
    expect(quantidadeDeFiltros({})).toBe(0);
    expect(resumoDoFiltroParaAuditoria(filtros({ nao_lidas: "true" }))).toEqual({ nao_lidas: true });
    expect(resumoDoFiltroParaAuditoria(filtros({}))).toEqual({});
  });

  it("vai e volta pela URL; o corpo do lote passa pelo mesmo schema da lista", () => {
    const f = filtrosFromParams(new URLSearchParams("nao_lidas=true&source=whatsapp"));
    expect(f).toEqual({ nao_lidas: true, source: "whatsapp" });
    expect(filtrosToParams(f).get("nao_lidas")).toBe("true");
    expect(filtrosFromParams(filtrosToParams(f))).toEqual(f);
    // Só "true" liga: "1", "false" e vazio caem fora, e o desligado nem viaja.
    for (const lixo of ["nao_lidas=1", "nao_lidas=false", "nao_lidas="]) {
      expect(filtrosFromParams(new URLSearchParams(lixo))).toEqual({});
    }
    expect(filtrosToParams({}).has("nao_lidas")).toBe(false);
    const corpo = filtrosParaCorpo(f);
    expect(corpo).toMatchObject({ nao_lidas: true });
    expect(contactsBulkDeleteSchema.safeParse({ filtro: corpo, esperado: 1 }).success).toBe(true);
    expect(filtrosParaCorpo({}).nao_lidas).toBeUndefined();
  });
});

describe("o que a consulta pede ao PostgREST", () => {
  const LU = "lu:conversations!conversations_contact_id_fkey!inner(id)";

  it("junção inner própria, com a organização e o contador conferidos NA tabela de conversas", async () => {
    const { supabase, chamadas } = gravador();
    await consultaDeContatos(supabase, "id", filtros({ nao_lidas: "true" }), ctxDe(ORG_A));
    expect(chamadas.find((c) => c[0] === "select")![1]).toBe(`id, ${LU}`);
    expect(chamadas).toContainEqual(["eq", "lu.organization_id", ORG_A]);
    expect(chamadas).toContainEqual(["gt", "lu.unread_count_for_assignee", 0]);
    expect(chamadas).toContainEqual(["eq", "organization_id", ORG_A]);
  });

  it("desligado: nada de junção nem de predicado de conversa", async () => {
    const { supabase, chamadas } = gravador();
    await consultaDeContatos(supabase, "id", filtros({}), ctxDe(ORG_A));
    expect(chamadas.find((c) => c[0] === "select")![1]).toBe("id");
    expect(chamadas.some((c) => String(c[1]).startsWith("lu."))).toBe(false);
  });

  it("com funil e campo: cada junção com o seu apelido, sem dividir predicado", async () => {
    const { supabase, chamadas } = gravador();
    await consultaDeContatos(
      supabase,
      "id",
      filtros({ nao_lidas: true, funil: F1, campo_escopo: "contato", campo: "cargo", campo_op: "preenchido" }),
      ctxDe(ORG_A),
    );
    const select = chamadas.find((c) => c[0] === "select")![1] as string;
    expect(select).toContain("lf:crm_leads!crm_leads_contact_id_fkey!inner(id)");
    expect(select).toContain(LU);
    expect(chamadas).toContainEqual(["eq", "lf.organization_id", ORG_A]);
    expect(chamadas).toContainEqual(["eq", "lu.organization_id", ORG_A]);
    expect(chamadas.some((c) => String(c[1]).startsWith("lf.unread"))).toBe(false);
  });

  it("a junção sai da linha antes da resposta; o filtro conta como leitura de dado com dono (D-148)", () => {
    expect(semJuncoes({ id: "x", lu: [{ id: "y" }] })).toEqual({ id: "x" });
    expect(filtraPorNegocio(filtros({ nao_lidas: true }))).toBe(true);
    expect(filtraPorNegocio(filtros({}))).toBe(false);
  });
});

describe("o conjunto que sai (banco em memória, duas organizações)", () => {
  type Linha = Record<string, unknown>;
  const contato = (n: number, custom_fields: Linha = {}, organization_id = ORG_A): Linha => ({
    id: uid(n),
    organization_id,
    display_name: `Contato ${n}`,
    tags: [],
    source: "manual",
    is_merged_into: null,
    is_anonymized: false,
    kind: "person",
    is_personal: false,
    is_blocked: false,
    created_at: "2026-10-10T12:00:00Z",
    last_activity_at: "2026-10-10T12:00:00Z",
    custom_fields,
  });
  const conversa = (id: string, n: number, unread: number | null, organization_id = ORG_A): Linha => ({
    id,
    organization_id,
    contact_id: uid(n),
    unread_count_for_assignee: unread,
  });
  const negocio = (id: string, n: number, organization_id = ORG_A): Linha => ({
    id,
    organization_id,
    contact_id: uid(n),
    pipeline_id: F1,
    stage_id: "e1",
    custom_fields: {},
  });
  const banco = () =>
    criarBanco({
      contacts: [
        contato(1, { cargo: "Gerente" }), // conversa com 3 não lidas; negócio F1
        contato(2, { cargo: "Gerente" }), // conversa lida (0)
        contato(3, { cargo: "Diretora" }), // duas conversas: lida e com 2 não lidas; negócio F1
        contato(4, { cargo: "Gerente" }), // sem conversa; negócio F1
        contato(5, { cargo: "Gerente" }), // conversa "não lida" mas gravada na OUTRA organização
        contato(6), // contador nulo
        { ...contato(7, { cargo: "Gerente" }), is_anonymized: true }, // 1 não lida, mas anonimizado
        contato(100, { cargo: "Gerente" }, ORG_B), // org B: conversa com 4 não lidas
        contato(101, {}, ORG_B),
      ],
      conversations: [
        conversa("v1", 1, 3),
        conversa("v2", 2, 0),
        conversa("v3", 3, 0),
        conversa("v4", 3, 2),
        conversa("v5", 5, 5, ORG_B),
        conversa("v6", 6, null),
        conversa("v7", 7, 1),
        conversa("v100", 100, 4, ORG_B),
      ],
      crm_leads: [negocio("l1", 1), negocio("l3", 3), negocio("l4", 4), negocio("l100", 100, ORG_B)],
    });

  const lista = async (
    b: ReturnType<typeof banco>,
    entrada: Record<string, unknown>,
    org = ORG_A,
    operaveis = false,
  ) => {
    const { query } = await consultaDeContatos(clienteEmMemoria(b), "id", filtros(entrada), {
      ...ctxDe(org),
      somenteOperaveis: operaveis,
    });
    const { data, error } = await (query as unknown as Promise<{ data: Array<{ id: string }>; error: unknown }>);
    expect(error).toBeNull();
    return data.map((l) => l.id).sort();
  };
  const n = (...nums: number[]) => nums.map(uid).sort();

  it("sozinho: quem tem alguma conversa com contador > 0, uma vez só (lida, nula, outra org ficam fora)", async () => {
    expect(await lista(banco(), { nao_lidas: "true" })).toEqual(n(1, 3, 7));
    expect(await lista(banco(), {})).toEqual(n(1, 2, 3, 4, 5, 6, 7));
  });

  it("isolamento: a outra organização enxerga só a dela e nunca a conversa da primeira", async () => {
    expect(await lista(banco(), { nao_lidas: "true" }, ORG_B)).toEqual(n(100));
    // O contato 5 é da org A; a conversa dele foi gravada na org B e NÃO o puxa para a A.
    expect(await lista(banco(), { nao_lidas: "true" })).not.toContain(uid(5));
  });

  it("junto com o filtro de campo e com o funil: os dois valem, cada um na sua tabela", async () => {
    // cargo = Gerente: 1, 2, 4, 5, 7; dentre eles, não lidas: 1 e 7.
    const campo = { campo_escopo: "contato", campo: "cargo", campo_op: "igual", campo_valor: "gerente" };
    expect(await lista(banco(), campo)).toEqual(n(1, 2, 4, 5, 7));
    expect(await lista(banco(), { ...campo, nao_lidas: true })).toEqual(n(1, 7));
    // Funil F1 (negócio): 1, 3, 4; dentre eles, não lidas: 1 e 3.
    expect(await lista(banco(), { funil: F1 })).toEqual(n(1, 3, 4));
    expect(await lista(banco(), { funil: F1, nao_lidas: true })).toEqual(n(1, 3));
    // Os três juntos: Gerente + F1 + não lidas = só o 1.
    expect(await lista(banco(), { ...campo, funil: F1, nao_lidas: true })).toEqual(n(1));
  });

  it("junto com outros filtros simples (etiqueta, origem, bloqueado)", async () => {
    const b = banco();
    b.tabelas.contacts = b.tabelas.contacts!.map((c) =>
      c.id === uid(3) ? { ...c, tags: ["vip"], source: "whatsapp", is_blocked: true } : c,
    );
    expect(await lista(b, { nao_lidas: true, tag: "vip" })).toEqual(n(3));
    expect(await lista(b, { nao_lidas: true, source: "whatsapp" })).toEqual(n(3));
    expect(await lista(b, { nao_lidas: true, blocked: "no" })).toEqual(n(1, 7));
  });

  it("a contagem, a lista e o alvo do lote (exclusão/exportação) são o MESMO conjunto", async () => {
    const b = banco();
    const f = filtros({ nao_lidas: "true" });
    const ctx = { ...ctxDe(ORG_A), somenteOperaveis: true };
    // Lote e exportação operam só o contato vivo: o anonimizado (7) sai dos três, juntos.
    const ids = await idsDoFiltro(clienteEmMemoria(b), f, ctx, 100);
    expect(ids.ids.slice().sort()).toEqual(n(1, 3));
    expect(await contarContatos(clienteEmMemoria(b), f, ctx)).toBe(ids.ids.length);
    expect(await lista(b, { nao_lidas: true }, ORG_A, true)).toEqual(n(1, 3));

    const alvo = await resolverAlvoDeLote(clienteEmMemoria(b), { filtro: f, esperado: 2 }, ctxDe(ORG_A), 100, t);
    expect(alvo).toMatchObject({ ok: true, modo: "filtro" });
    expect(alvo.ok && alvo.ids.slice().sort()).toEqual(n(1, 3));
    // Quem confirmou outro número recebe a recusa, não um lote diferente.
    const mudou = await resolverAlvoDeLote(clienteEmMemoria(b), { filtro: f, esperado: 3 }, ctxDe(ORG_A), 100, t);
    expect(mudou).toMatchObject({ ok: false, status: 409 });
    // A lista (sem `somenteOperaveis`) mostra o anonimizado com o selo, e é só essa a diferença.
    expect(await lista(b, { nao_lidas: true })).toEqual(n(1, 3, 7));
  });

  it("a busca abaixo do piso segue valendo junto: contagem e lote vazios", async () => {
    const f = filtros({ nao_lidas: true, search: "a" });
    const ctx = { ...ctxDe(ORG_A), somenteOperaveis: true };
    expect(await contarContatos(clienteEmMemoria(banco()), f, ctx)).toBe(0);
    expect((await idsDoFiltro(clienteEmMemoria(banco()), f, ctx, 10)).ids).toEqual([]);
  });
});
