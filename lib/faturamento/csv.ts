/**
 * O CSV do Faturamento. Funções puras: a rota resolve organização, papel e nomes;
 * aqui só se formata o que `fn_relatorio_financeiro` já devolveu pronto.
 *
 * ⚠️ NENHUM NÚMERO É CALCULADO. Cada célula é um campo do relatório, dividido por
 * 100 só para sair em unidade da moeda (e não em centavos). Moedas diferentes
 * ficam em linhas diferentes — a coluna `moeda` as separa, nunca se somam.
 *
 * ⚠️ INJEÇÃO DE FÓRMULA: o nome de um cliente ou de um serviço é texto livre, e
 * uma célula que começa com `=`, `+`, `-`, `@` (ou tab/CR) vira fórmula no Excel.
 * Todo TEXTO passa por `celulaDeTexto`; números formatados por `centavos` nunca
 * passam por ele, porque o `-` de um saldo negativo é legítimo.
 */

export type LinhaDeCsv = string[];

/** `1234` → `"12.34"`. Ponto decimal, sem separador de milhar: é o que planilha lê em qualquer idioma. */
export function centavos(valor: number): string {
  const n = Number.isFinite(valor) ? Math.round(valor) : 0;
  const sinal = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  return `${sinal}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Neutraliza o texto que o Excel leria como fórmula. */
export function celulaDeTexto(texto: string): string {
  // O Excel em português separa o .csv por `;`: o que vem depois de cada `;`
  // abre uma célula nova, e ali `=`, `+`, `-`, `@` também viram fórmula.
  return texto
    .split(";")
    .map((pedaco) => (/^[=+\-@\t\r]/.test(pedaco) ? `'${pedaco}` : pedaco))
    .join(";");
}

function escapar(celula: string): string {
  return /[",\r\n]/.test(celula) ? `"${celula.replace(/"/g, '""')}"` : celula;
}

/** UTF-8 com BOM (o Excel só acerta os acentos com ele) e CRLF entre linhas. */
export function montarCsv(linhas: readonly LinhaDeCsv[]): string {
  return `﻿${linhas.map((l) => l.map(escapar).join(",")).join("\r\n")}\r\n`;
}

type Forma = { nome: string; quantidade: number; total_cents: number };
type Profissional = { attendant_user_id: string | null; itens: number; comissao_cents: number };
type Cliente = { contact_id: string; comandas: number; total_cents: number };

export interface TotaisParaCsv {
  entradas_cents: number;
  saidas_cents: number;
  saldo_cents: number;
  comandas_finalizadas: number;
  comandas_estornadas: number;
  faturado_cents: number;
  ticket_medio_cents: number;
  por_forma: Forma[];
  por_profissional: Profissional[];
  por_servico: Forma[];
  por_cliente: Cliente[];
}

export interface EntradaDoCsv {
  de: string;
  ate: string;
  /** Um bloco por moeda, já na ordem em que devem sair. */
  blocos: Array<[moeda: string, totais: TotaisParaCsv]>;
  /** Rótulos já traduzidos. */
  rotulos: {
    cabecalho: [string, string, string, string, string, string, string];
    secoes: { resumo: string; forma: string; servico: string; cliente: string; comissao: string };
    resumo: {
      entrou: string;
      saiu: string;
      saldo: string;
      faturado: string;
      comandas: string;
      estornadas: string;
      ticket: string;
    };
    semResponsavel: string;
  };
  nomeDoContato: (id: string) => string;
  nomeDoAtendente: (id: string | null) => string;
}

/**
 * Colunas: período de, até, seção, moeda, item, quantidade, valor.
 * "Resumo" tem uma linha por indicador; as listas, uma por item.
 */
export function linhasDoFaturamento(e: EntradaDoCsv): LinhaDeCsv[] {
  const { rotulos: r } = e;
  const linhas: LinhaDeCsv[] = [[...r.cabecalho]];
  const base = (secao: string, moeda: string) => [e.de, e.ate, secao, celulaDeTexto(moeda)];

  for (const [moeda, t] of e.blocos) {
    const resumo = (item: string, quantidade: string, valor: string) =>
      linhas.push([...base(r.secoes.resumo, moeda), celulaDeTexto(item), quantidade, valor]);
    resumo(r.resumo.entrou, "", centavos(t.entradas_cents));
    resumo(r.resumo.saiu, "", centavos(t.saidas_cents));
    resumo(r.resumo.saldo, "", centavos(t.saldo_cents));
    resumo(r.resumo.faturado, "", centavos(t.faturado_cents));
    resumo(r.resumo.comandas, String(t.comandas_finalizadas), "");
    resumo(r.resumo.estornadas, String(t.comandas_estornadas), "");
    resumo(r.resumo.ticket, "", centavos(t.ticket_medio_cents));

    for (const f of t.por_forma) {
      linhas.push([
        ...base(r.secoes.forma, moeda),
        celulaDeTexto(f.nome),
        String(f.quantidade),
        centavos(f.total_cents),
      ]);
    }
    for (const s of t.por_servico) {
      linhas.push([
        ...base(r.secoes.servico, moeda),
        celulaDeTexto(s.nome),
        String(s.quantidade),
        centavos(s.total_cents),
      ]);
    }
    for (const c of t.por_cliente) {
      linhas.push([
        ...base(r.secoes.cliente, moeda),
        celulaDeTexto(e.nomeDoContato(c.contact_id)),
        String(c.comandas),
        centavos(c.total_cents),
      ]);
    }
    for (const p of t.por_profissional) {
      linhas.push([
        ...base(r.secoes.comissao, moeda),
        celulaDeTexto(e.nomeDoAtendente(p.attendant_user_id) || r.semResponsavel),
        String(p.itens),
        centavos(p.comissao_cents),
      ]);
    }
  }
  return linhas;
}
