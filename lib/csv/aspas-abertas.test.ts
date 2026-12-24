import { describe, expect, it } from "vitest";

import { lerPlanilha } from "@/lib/catalogo/planilha";
import { dividirEmLotes } from "@/lib/csv/lotes";
import { lerPlanilhaDeLeads } from "@/lib/leads/planilha";
import { parseImportFile } from "@/lib/planilha/ler-arquivo";

const MENSAGEM = "O CSV terminou com aspas abertas. Feche as aspas do campo e tente novamente.";
const aberto = 'nome,telefone,obs\nAna,11999990001,ok\nBia,11999990002,"texto\nLeo,11999990003,ok';
const certo = 'nome,telefone,obs\nAna,11999990001,"linha 1\nlinha 2, com vírgula"\nLeo,11999990003,ok\n';
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe("CSV com aspas abertas é recusado; aspas certas passam", () => {
  it("prévia em lotes da tela: nem o primeiro lote sai", () => {
    expect(dividirEmLotes(aberto, { linhasPorLote: 1 })).toEqual({ erro: MENSAGEM });
    expect(dividirEmLotes(certo)).toMatchObject({ totalDeLinhas: 2 });
  });

  it("negócios", () => {
    expect(lerPlanilhaDeLeads(aberto)).toEqual({ erro: MENSAGEM });
    expect(lerPlanilhaDeLeads(certo)).toMatchObject({ leads: [{}, {}] });
  });

  it("produtos", () => {
    const cabecalho = "codigo;nome;preco;descricao\n";
    expect(lerPlanilha(`${cabecalho}P1;Café;12;"moído\nP2;Chá;8;ervas\n`)).toEqual({ erro: MENSAGEM });
    expect(lerPlanilha(`${cabecalho}P1;Café;12;"moído;\nfresco"\nP2;Chá;8;ervas\n`)).toMatchObject({
      produtos: [{}, {}],
    });
  });

  it("empresas e prospecção", async () => {
    expect(await parseImportFile(bytes(aberto), "lista.csv")).toEqual({ ok: false, error: MENSAGEM });
    expect(await parseImportFile(bytes(certo), "lista.csv")).toMatchObject({
      ok: true,
      sheet: { rows: [["Ana", "11999990001", "linha 1\nlinha 2, com vírgula"], ["Leo", "11999990003", "ok"]] },
    });
  });
});
