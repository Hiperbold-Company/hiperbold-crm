/**
 * A LINHA QUE SÓ EXISTE QUANDO O CAMPO EXISTE (oficial #4339, porte para o fork).
 *
 * A automação imprime o campo do negócio direto no corpo. Quando o campo ainda
 * não foi preenchido, o cliente recebe o RÓTULO sozinho:
 *
 *   `🔢 Apólice: {{seguro_apolice}}`  →  `🔢 Apólice: `
 *
 * A saída é ADITIVA: `{{#campo}}...{{/campo}}`. O miolo sai quando a variável
 * tem valor e SAI VAZIO quando não tem — e, se o bloco era o conteúdo da linha,
 * a linha inteira some com o `\n`. Texto sem `{{#` sai byte a byte como antes.
 *
 * Diferenças do teste do oficial, declaradas: o fork não tem o modificador
 * `{{campo|data}}` (o conjunto (b) virou bloco + valor cru) nem o resolvedor do
 * Inbox (o caso do Inbox saiu). O fork renderiza também por
 * `lib/automacoes/template-vars.ts`, que herda o bloco pelo `renderTemplate`.
 *
 *   (a) a linha do rótulo some;
 *   (b) o campo com valor continua saindo;
 *   (c) automação e follow-up apagam; campanha MANTÉM a linha e marca a falta;
 *   (d) sintaxe errada não apaga conteúdo;
 *   (e) bloco no meio da linha só perde o miolo;
 *   (f) e-mail: assunto e corpo pelo mesmo render (HTML escapa só o valor);
 *   (g) não-regressão: texto sem bloco sai idêntico em cada renderizador;
 *   (h) campo restrito / CPF / só da equipe contam como vazio — a linha some.
 */
import { describe, expect, it } from "vitest";

import { renderizar as renderizarCampanha } from "@/lib/campanhas/renderizador";
import { renderTemplate } from "@/lib/automation/template";
import { renderizarTextoDeFollowup } from "@/lib/automation/texto-do-followup";
import { CAMPOS_RESTRITOS_NO_CONTEXTO } from "@/lib/automation/campos-do-render";
import { renderizar as renderizarAutomacao } from "@/lib/automacoes/template-vars";
import type { FatosDaAutomacao } from "@/lib/automacoes/fatos";
import { resolverBlocos, semLinhasDeBlocoRemovido } from "@/lib/variaveis/bloco-condicional";

function contexto(campos: Record<string, unknown>): Record<string, unknown> {
  return {
    contact: { name: "Ana", phone_number: "+551****7777" },
    lead: { title: "Seguro de viagem", custom_fields: campos },
  };
}

const CORPO_DA_ISSUE = [
  "Sua viagem está confirmada.",
  "🔢 Apólice: {{seguro_apolice}}",
  "📞 Assistência 24h: {{seguro_emergencia}}",
].join("\n");

describe("(a) a linha do rótulo some quando o campo está vazio", () => {
  it("o corpo da issue, com os DOIS campos vazios, não deixa rótulo nem buraco", () => {
    const comBlocos = [
      "Sua viagem está confirmada.",
      "{{#seguro_apolice}}🔢 Apólice: {{seguro_apolice}}{{/seguro_apolice}}",
      "{{#seguro_emergencia}}📞 Assistência 24h: {{seguro_emergencia}}{{/seguro_emergencia}}",
    ].join("\n");
    expect(renderTemplate(comBlocos, contexto({}))).toBe("Sua viagem está confirmada.");
  });

  it("campo preenchido mantém a linha, e o vizinho vazio some — sem linha em branco no meio", () => {
    const comBlocos = [
      "Sua viagem está confirmada.",
      "{{#seguro_apolice}}🔢 Apólice: {{seguro_apolice}}{{/seguro_apolice}}",
      "{{#seguro_emergencia}}📞 Assistência 24h: {{seguro_emergencia}}{{/seguro_emergencia}}",
      "Qualquer dúvida, fale com a gente.",
    ].join("\n");
    expect(renderTemplate(comBlocos, contexto({ seguro_apolice: "AP-9981" }))).toBe(
      ["Sua viagem está confirmada.", "🔢 Apólice: AP-9981", "Qualquer dúvida, fale com a gente."].join(
        "\n",
      ),
    );
  });

  it("linha em branco que já existia (sem bloco) continua lá", () => {
    const texto = "Oi.\n\n{{#x}}X: {{x}}{{/x}}\nTchau.";
    expect(renderTemplate(texto, contexto({}))).toBe("Oi.\n\nTchau.");
  });
});

describe("(b) bloco com valor", () => {
  it("o miolo sai com o valor, e o caminho completo também abre bloco", () => {
    const corpo = "{{#lead.custom_fields.data_inicio}}Início: {{data_inicio}}{{/lead.custom_fields.data_inicio}}";
    expect(renderTemplate(corpo, contexto({ data_inicio: "20/11/2026" }))).toBe("Início: 20/11/2026");
    expect(renderTemplate(corpo, contexto({}))).toBe("");
  });

  it("blocos de nomes diferentes aninhados resolvem cada um", () => {
    const corpo = "{{#a}}A={{a}}{{#b}} B={{b}}{{/b}}{{/a}}";
    expect(renderTemplate(corpo, contexto({ a: "1", b: "2" }))).toBe("A=1 B=2");
    expect(renderTemplate(corpo, contexto({ a: "1" }))).toBe("A=1");
    expect(renderTemplate(corpo, contexto({ b: "2" }))).toBe("");
  });
});

describe("(c) cada renderizador com a política que ele já usa", () => {
  it("follow-up apaga a linha do campo vazio", () => {
    const texto = "Oi {{primeiro_nome}}!\n{{#lead.title}}Sobre: {{lead.title}}{{/lead.title}}\nAté logo.";
    expect(renderizarTextoDeFollowup(texto, { contact: { name: "Ana" } })).toBe("Oi Ana!\nAté logo.");
    expect(
      renderizarTextoDeFollowup(texto, { contact: { name: "Ana" }, lead: { title: "Seguro" } }),
    ).toBe("Oi Ana!\nSobre: Seguro\nAté logo.");
  });

  it("automação (template-vars) herda o bloco pelo renderTemplate, inclusive {{#gatilho.x}}", () => {
    const fatos = {
      contato: { name: "Ana" },
      negocio: null,
      negocios: [],
      vars: { gatilho: { cupom: "" } },
    } as unknown as FatosDaAutomacao;
    const texto = "Oi {{nome}}.\n{{#gatilho.cupom}}Cupom: {{gatilho.cupom}}{{/gatilho.cupom}}";
    expect(renderizarAutomacao(texto, fatos, new Date("2026-12-02T12:00:00Z"))).toBe("Oi Ana.");
    const comCupom = { ...fatos, vars: { gatilho: { cupom: "NATAL10" } } } as unknown as FatosDaAutomacao;
    expect(renderizarAutomacao(texto, comCupom, new Date("2026-12-02T12:00:00Z"))).toBe(
      "Oi Ana.\nCupom: NATAL10",
    );
  });

  it("campanha MANTÉM a linha (só as tags saem) e marca a pessoa", () => {
    const resolvido = renderizarCampanha(
      "Apólice: {{#seguro_apolice}}{{lead.seguro_apolice}}{{/seguro_apolice}}",
      { nome: "Ana", lead: {} },
    );
    expect(resolvido.texto).toBe("Apólice: {{lead.seguro_apolice}}");
    expect(resolvido.faltando).toContain("lead.seguro_apolice");
  });

  it("campanha com o valor: o miolo sai preenchido", () => {
    const resolvido = renderizarCampanha(
      "Apólice: {{#seguro_apolice}}{{lead.seguro_apolice}}{{/seguro_apolice}}",
      { nome: "Ana", lead: { seguro_apolice: "AP-1" } },
      { agora: new Date("2026-12-02T12:00:00Z"), fuso: "America/Sao_Paulo" },
    );
    expect(resolvido.texto).toBe("Apólice: AP-1");
    expect(resolvido.faltando).toEqual([]);
  });

  it("campanha: valor do cadastro com sintaxe de bloco não vira bloco na segunda passada", () => {
    const preparo = renderizarCampanha("Oi {{lead.gancho}}", {
      nome: "Ana",
      lead: { gancho: "{{#nome}}X{{/nome}}" },
    });
    const envio = renderizarCampanha(preparo.texto, { nome: "Ana" }, {
      agora: new Date("2026-12-02T12:00:00Z"),
      fuso: "America/Sao_Paulo",
    });
    expect(envio.texto).toBe("Oi {{#nome}}X{{/nome}}");
  });
});

describe("(d) sintaxe errada não apaga conteúdo", () => {
  it("`{{#campo}}` sem fechamento fica como texto, e o resto da frase sobrevive", () => {
    expect(renderTemplate("Antes {{#seguro_apolice}} depois", contexto({}))).toBe(
      "Antes {{#seguro_apolice}} depois",
    );
    expect(renderizarTextoDeFollowup("Antes {{#x}} depois", {})).toBe("Antes {{#x}} depois");
    expect(renderizarCampanha("Antes {{#x}} depois", { nome: "Ana" }).texto).toBe("Antes {{#x}} depois");
  });

  it("fechamento de OUTRO nome não fecha o bloco", () => {
    expect(renderTemplate("{{#a}}A{{/b}}", contexto({ a: "1" }))).toBe("{{#a}}A{{/b}}");
  });

  it("o ponto do nome é literal no fechamento (desvio declarado do oficial)", () => {
    expect(resolverBlocos("{{#lead.title}}X{{/leadXtitle}}", () => false)).toBe(
      "{{#lead.title}}X{{/leadXtitle}}",
    );
  });
});

describe("(e) bloco no meio da linha: só o miolo sai, a linha fica", () => {
  it("texto antes e depois do bloco sobrevive", () => {
    const texto = "Apólice: {{#seguro_apolice}}nº {{seguro_apolice}}{{/seguro_apolice}} (via app)";
    expect(renderTemplate(texto, contexto({}))).toBe("Apólice:  (via app)");
  });
});

describe("(f) e-mail: assunto e corpo pelo mesmo render", () => {
  it("assunto com bloco vazio perde só o trecho condicional", () => {
    const assunto = "Sua viagem{{#seguro_apolice}} — apólice {{seguro_apolice}}{{/seguro_apolice}}";
    expect(renderTemplate(assunto, contexto({}))).toBe("Sua viagem");
    expect(renderTemplate(assunto, contexto({ seguro_apolice: "AP-9981" }))).toBe(
      "Sua viagem — apólice AP-9981",
    );
  });

  it("corpo HTML: o valor passa pelo escape, o miolo do operador não", () => {
    const escapar = (v: string) => v.replaceAll("<", "&lt;");
    const corpo = "<p>Oi</p>\n{{#nota}}<p>Nota: {{nota}}</p>{{/nota}}";
    expect(renderTemplate(corpo, contexto({ nota: "<b>" }), escapar)).toBe("<p>Oi</p>\n<p>Nota: &lt;b></p>");
    expect(renderTemplate(corpo, contexto({}), escapar)).toBe("<p>Oi</p>");
  });
});

describe("(g) não-regressão: texto sem bloco sai idêntico", () => {
  const comCrlf = "Oi {{nome}},\r\nApólice: {{seguro_apolice}}\r\n";

  it("automação", () => {
    expect(renderTemplate(CORPO_DA_ISSUE, contexto({}))).toBe(
      ["Sua viagem está confirmada.", "🔢 Apólice: ", "📞 Assistência 24h: "].join("\n"),
    );
    expect(renderTemplate(comCrlf, contexto({}))).toBe("Oi Ana,\r\nApólice: \r\n");
  });

  it("follow-up", () => {
    expect(renderizarTextoDeFollowup("Oi {{primeiro_nome}}!\r\nAté.", { contact: {} })).toBe("Oi!\r\nAté.");
  });

  it("automação (template-vars)", () => {
    const fatos = { contato: { name: "Ana" }, negocio: null, negocios: [], vars: {} } as unknown as FatosDaAutomacao;
    expect(renderizarAutomacao("Oi {{nome}}\r\n{{gatilho.x}}!", fatos, new Date())).toBe("Oi Ana\r\n!");
  });

  it("campanha", () => {
    const r = renderizarCampanha("Oi {{nome}}\r\n{{lead.x}}", { nome: "Ana", lead: {} });
    expect(r.texto).toBe("Oi Ana\r\n{{lead.x}}");
    expect(r.faltando).toEqual(["lead.x"]);
  });

  it("o módulo puro devolve o mesmo texto quando não há bloco nem marca", () => {
    expect(resolverBlocos("a\r\nb {{x}}", () => false)).toBe("a\r\nb {{x}}");
    expect(semLinhasDeBlocoRemovido("a\r\nb")).toBe("a\r\nb");
  });
});

describe("(h) o que nunca sai num texto conta como vazio — a linha some", () => {
  it("campo restrito (1015)", () => {
    const ctx = { ...contexto({ salario: "9000" }), [CAMPOS_RESTRITOS_NO_CONTEXTO]: ["salario"] };
    expect(renderTemplate("Oi.\n{{#salario}}Salário: {{salario}}{{/salario}}", ctx)).toBe("Oi.");
  });

  it("CPF e campo só da equipe", () => {
    const ctx = { contact: { name: "Ana", cpf_hash: "abc", address_book_name: "Aninha VIP" } };
    expect(renderTemplate("Oi.\n{{#contact.cpf_hash}}CPF{{/contact.cpf_hash}}", ctx)).toBe("Oi.");
    expect(
      renderTemplate("Oi.\n{{#contact.address_book_name}}Apelido{{/contact.address_book_name}}", ctx),
    ).toBe("Oi.");
  });
});
