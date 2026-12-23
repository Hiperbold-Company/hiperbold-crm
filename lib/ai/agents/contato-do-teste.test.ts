/**
 * Item 99 — o contato cadastrado do teste do agente: quem entra, o que é lido
 * e como o telefone aparece na busca.
 *
 * O banco é um dublê em memória que APLICA os filtros pedidos (`eq`/`is`) às
 * linhas, então a prova é sobre o conjunto que volta — e o resolvedor ainda
 * repete a regra em memória, que é a segunda metade testada aqui (o dublê
 * "esquecido" ignora o WHERE).
 */
import { describe, expect, it } from "vitest";

import {
  COLUNAS_DO_CONTATO_DO_TESTE,
  buscarContatosParaOTeste,
  mascararTelefoneDoMeio,
  resolverContatoDoTeste,
} from "@/lib/ai/agents/contato-do-teste";
import { termoDaBuscaDoTesteVale } from "@/lib/ai/agents/termo-da-busca-do-teste";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA = "99999999-9999-4999-8999-999999999999";

type Linha = Record<string, unknown>;

function base(id: string, over: Linha = {}): Linha {
  return {
    id,
    organization_id: ORG,
    name: "Ana Souza",
    display_name: null,
    phone_number: "+5511987654321",
    email: "ana@example.com",
    tags: ["vip"],
    custom_fields: { renda: "10000" },
    kind: "person",
    is_blocked: false,
    is_anonymized: false,
    is_personal: false,
    is_merged_into: null,
    ai_opt_out: false,
    ...over,
  };
}

const LINHAS: Linha[] = [
  base("c-ok"),
  base("c-outra", { organization_id: OUTRA }),
  base("c-bloq", { is_blocked: true }),
  base("c-anon", { is_anonymized: true, name: "Cliente Anonimizado #1" }),
  base("c-pessoal", { is_personal: true }),
  base("c-grupo", { kind: "whatsapp_group" }),
  base("c-fundido", { is_merged_into: "c-ok" }),
  // "Sempre atendimento humano": a IA não atende, o teste não usa (auditoria do item 99).
  base("c-humano", { ai_opt_out: true }),
];

/** Dublê de PostgREST: `eq`/`is` filtram; o resto encadeia. `aplicaFiltros=false` simula WHERE perdido. */
function banco(linhas: Linha[], selects: string[], aplicaFiltros = true) {
  return {
    from: () => {
      let atuais = [...linhas];
      const b: Record<string, unknown> = {};
      const encadeia = () => b;
      b.select = (cols: string) => {
        selects.push(cols);
        return b;
      };
      b.eq = (col: string, v: unknown) => {
        if (aplicaFiltros) atuais = atuais.filter((l) => l[col] === v);
        return b;
      };
      b.is = (col: string, v: unknown) => {
        if (aplicaFiltros) atuais = atuais.filter((l) => (l[col] ?? null) === v);
        return b;
      };
      for (const m of ["or", "order", "limit", "ilike", "imatch", "in", "contains", "neq", "not", "gte", "lt", "overlaps"]) b[m] = encadeia;
      b.maybeSingle = async () => ({ data: atuais[0] ?? null, error: null });
      b.then = (ok: (v: { data: Linha[]; error: null }) => unknown) =>
        Promise.resolve({ data: atuais, error: null }).then(ok);
      return b;
    },
  };
}

describe("resolverContatoDoTeste", () => {
  it("contato da organização da sessão volta só com nome, telefone, e-mail e etiquetas", async () => {
    const selects: string[] = [];
    const c = await resolverContatoDoTeste(banco(LINHAS, selects) as never, ORG, "c-ok");
    expect(c).toEqual({
      id: "c-ok",
      name: "Ana Souza",
      phone: "+5511987654321",
      email: "ana@example.com",
      tags: ["vip"],
    });
    // Campo personalizado nunca é lido: o agente de IA não recebe campo restrito ao papel.
    expect(selects.join(",")).not.toContain("custom_fields");
    expect(COLUNAS_DO_CONTATO_DO_TESTE).not.toContain("custom_fields");
  });

  it.each(["c-outra", "c-bloq", "c-anon", "c-pessoal", "c-grupo", "c-fundido", "c-humano", "nao-existe"])(
    "%s responde como não encontrado",
    async (id) => {
      expect(await resolverContatoDoTeste(banco(LINHAS, []) as never, ORG, id)).toBeNull();
    },
  );

  it.each(["c-outra", "c-bloq", "c-anon", "c-pessoal", "c-grupo", "c-fundido", "c-humano"])(
    "%s fica fora mesmo se o WHERE se perder (regra repetida em memória)",
    async (id) => {
      const linhas = LINHAS.filter((l) => l.id === id);
      expect(await resolverContatoDoTeste(banco(linhas, [], false) as never, ORG, id)).toBeNull();
    },
  );
});

describe("buscarContatosParaOTeste", () => {
  it("devolve só contatos operáveis, com o telefone mascarado no meio", async () => {
    const r = await buscarContatosParaOTeste(banco(LINHAS, []) as never, ORG, "req", "ana");
    expect(r).toEqual([{ id: "c-ok", nome: "Ana Souza", telefone_mascarado: "+55 11 ••••-4321" }]);
    expect(JSON.stringify(r)).not.toContain("987654321");
  });

  it("não alcança outra empresa, bloqueado, anonimizado, pessoal, grupo ou fundido nem se o banco devolver", async () => {
    const r = await buscarContatosParaOTeste(banco(LINHAS, [], false) as never, ORG, "req", "ana");
    expect(r.map((c) => c.id)).toEqual(["c-ok"]);
  });

  it("nome que é o próprio telefone sai mascarado, não desfaz a máscara", async () => {
    const linhas = [base("c-tel", { name: null, display_name: "+55 11 98765-4321" })];
    const r = await buscarContatosParaOTeste(banco(linhas, []) as never, ORG, "req", "1198");
    expect(r).toEqual([{ id: "c-tel", nome: "+55 11 ••••-4321", telefone_mascarado: "+55 11 ••••-4321" }]);
    expect(JSON.stringify(r)).not.toContain("98765");
  });

  it("abaixo do piso não consulta", async () => {
    const selects: string[] = [];
    expect(await buscarContatosParaOTeste(banco(LINHAS, selects) as never, ORG, "req", "a")).toEqual([]);
    expect(await buscarContatosParaOTeste(banco(LINHAS, selects) as never, ORG, "req", "119")).toEqual([]);
    expect(selects).toEqual([]);
  });
});

describe("piso e máscara", () => {
  it("nome pede 2 caracteres; telefone, 4 dígitos", () => {
    expect(termoDaBuscaDoTesteVale("a")).toBe(false);
    expect(termoDaBuscaDoTesteVale("Ana")).toBe(true);
    expect(termoDaBuscaDoTesteVale("Al")).toBe(true);
    expect(termoDaBuscaDoTesteVale("119")).toBe(false);
    expect(termoDaBuscaDoTesteVale("1198")).toBe(true);
    // Termos que virariam "casa tudo" no banco.
    for (const lixo of [", ,", ";;", "**", "()", " , ; "]) expect(termoDaBuscaDoTesteVale(lixo)).toBe(false);
  });

  it("máscara esconde o meio", () => {
    expect(mascararTelefoneDoMeio("+55 (11) 98765-4321")).toBe("+55 11 ••••-4321");
    expect(mascararTelefoneDoMeio("98765-4321")).toBe("••••-4321");
    expect(mascararTelefoneDoMeio("12")).toBe("••••");
    expect(mascararTelefoneDoMeio(null)).toBeNull();
  });
});

describe("contato com \"sempre atendimento humano\" (ai_opt_out)", () => {
  it("fica fora da busca e o select lê a coluna", async () => {
    const selects: string[] = [];
    const r = await buscarContatosParaOTeste(banco(LINHAS, selects) as never, ORG, "req", "ana");
    expect(r.map((c) => c.id)).toEqual(["c-ok"]);
    expect(COLUNAS_DO_CONTATO_DO_TESTE).toContain("ai_opt_out");
  });

  it("fica fora da busca mesmo se o banco devolver (regra repetida em memória)", async () => {
    const linhas = LINHAS.filter((l) => l.id === "c-humano");
    expect(await buscarContatosParaOTeste(banco(linhas, [], false) as never, ORG, "req", "ana")).toEqual([]);
  });
});
