import { describe, expect, it } from "vitest";

import {
  celulaDeTexto,
  centavos,
  linhasDoFaturamento,
  montarCsv,
  type EntradaDoCsv,
  type TotaisParaCsv,
} from "@/lib/faturamento/csv";

const totais = (extra: Partial<TotaisParaCsv> = {}): TotaisParaCsv => ({
  entradas_cents: 15000,
  saidas_cents: 3000,
  saldo_cents: -250,
  comandas_finalizadas: 2,
  comandas_estornadas: 1,
  faturado_cents: 15000,
  ticket_medio_cents: 7500.5,
  por_forma: [{ nome: "Pix", quantidade: 2, total_cents: 15000 }],
  por_profissional: [{ attendant_user_id: null, itens: 3, comissao_cents: 900 }],
  por_servico: [{ nome: '=HYPERLINK("http://x")', quantidade: 4, total_cents: 12000 }],
  por_cliente: [{ contact_id: "c1", comandas: 2, total_cents: 15000 }],
  ...extra,
});

const entrada = (blocos: EntradaDoCsv["blocos"]): EntradaDoCsv => ({
  de: "2026-11-01",
  ate: "2026-11-17",
  blocos,
  rotulos: {
    cabecalho: ["De", "Até", "Seção", "Moeda", "Item", "Quantidade", "Valor"],
    secoes: { resumo: "Resumo", forma: "Forma", servico: "Serviço", cliente: "Cliente", comissao: "Comissão" },
    resumo: {
      entrou: "Entrou",
      saiu: "Saiu",
      saldo: "Saldo",
      faturado: "Faturado",
      comandas: "Comandas",
      estornadas: "Estornadas",
      ticket: "Ticket",
    },
    semResponsavel: "Sem responsável",
  },
  nomeDoContato: (id) => (id === "c1" ? 'Ana, "a" Silva' : "?"),
  nomeDoAtendente: () => "",
});

describe("centavos", () => {
  it("formata em unidade da moeda com ponto decimal", () => {
    expect(centavos(15000)).toBe("150.00");
    expect(centavos(5)).toBe("0.05");
    expect(centavos(-250)).toBe("-2.50");
    expect(centavos(0)).toBe("0.00");
    expect(centavos(Number.NaN)).toBe("0.00");
  });
});

describe("celulaDeTexto", () => {
  it("neutraliza o que o Excel leria como fórmula", () => {
    for (const perigo of ["=1+1", "+1", "-1", "@SOMA(A1)", "\tx", "\rx"]) {
      expect(celulaDeTexto(perigo).startsWith("'")).toBe(true);
    }
    expect(celulaDeTexto("Pix")).toBe("Pix");
  });

  it("neutraliza também o que vem depois de cada ponto e vírgula (Excel em português)", () => {
    expect(celulaDeTexto('x;=HIPERLINK("http://x")')).toBe('x;\'=HIPERLINK("http://x")');
    expect(celulaDeTexto("a;+1;@b;ok")).toBe("a;'+1;'@b;ok");
    expect(celulaDeTexto("=a;=b")).toBe("'=a;'=b");
    expect(celulaDeTexto("Ana; Souza")).toBe("Ana; Souza");
  });
});

describe("linhasDoFaturamento / montarCsv", () => {
  it("uma moeda: resumo, listas e escape de aspas e vírgulas", () => {
    const csv = montarCsv(linhasDoFaturamento(entrada([["BRL", totais()]])));
    expect(csv.startsWith("﻿De,Até,Seção,Moeda,Item,Quantidade,Valor\r\n")).toBe(true);
    expect(csv).toContain("2026-11-01,2026-11-17,Resumo,BRL,Faturado,,150.00");
    // Saldo negativo sai com o sinal, sem apóstrofo: é número, não texto.
    expect(csv).toContain("Resumo,BRL,Saldo,,-2.50");
    // Fórmula em nome de serviço é neutralizada (e as aspas internas, escapadas).
    expect(csv).toContain(`Serviço,BRL,"'=HYPERLINK(""http://x"")",4,120.00`);
    expect(csv).toContain(`Cliente,BRL,"Ana, ""a"" Silva",2,150.00`);
    expect(csv).toContain("Comissão,BRL,Sem responsável,3,9.00");
  });

  it("moedas diferentes ficam em linhas diferentes, nunca somadas", () => {
    const eur = totais({ faturado_cents: 2000, por_forma: [], por_servico: [], por_cliente: [], por_profissional: [] });
    const linhas = linhasDoFaturamento(
      entrada([
        ["BRL", totais()],
        ["EUR", eur],
      ]),
    );
    const faturados = linhas.filter((l) => l[4] === "Faturado").map((l) => [l[3], l[6]]);
    expect(faturados).toEqual([
      ["BRL", "150.00"],
      ["EUR", "20.00"],
    ]);
  });

  it("período vazio ainda exporta o cabeçalho e o resumo zerado", () => {
    const vazio = totais({
      entradas_cents: 0,
      saidas_cents: 0,
      saldo_cents: 0,
      comandas_finalizadas: 0,
      comandas_estornadas: 0,
      faturado_cents: 0,
      ticket_medio_cents: 0,
      por_forma: [],
      por_profissional: [],
      por_servico: [],
      por_cliente: [],
    });
    const linhas = linhasDoFaturamento(entrada([["BRL", vazio]]));
    expect(linhas).toHaveLength(1 + 7);
  });
});
