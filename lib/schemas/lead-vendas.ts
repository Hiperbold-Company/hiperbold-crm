import { z } from "zod";

/**
 * VENDAS REGISTRADAS NUM NEGÓCIO (`crm_lead_vendas`, migration 1305).
 *
 * Um contrato só, lido pelas rotas e pela ficha. O mesmo negócio aceita várias vendas (recompra), em
 * qualquer etapa. Enquanto houver venda, o valor do negócio é a SOMA delas: quem mantém é o banco.
 */

/** Teto de uma venda (R$ 100 milhões): o mesmo do CHECK do banco. Acima disso é dígito a mais. */
export const VALOR_MAXIMO_DA_VENDA_CENTS = 10_000_000_000;
export const TAMANHO_MAXIMO_DA_OBSERVACAO = 500;
/** Quantas vendas cabem num negócio. O banco também confere (PT422). */
export const MAXIMO_DE_VENDAS_POR_NEGOCIO = 200;
const DATA_MINIMA = "2000-01-01";

/** Registrar uma venda. `hoje` é o dia corrente no fuso da empresa (AAAA-MM-DD). */
export function vendaDoNegocioCreateSchema(hoje: string) {
  return z.object({
    valor_cents: z
      .number({ message: "Informe o valor da venda." })
      .int({ message: "Valor inválido" })
      .positive({ message: "O valor da venda precisa ser maior que zero." })
      .max(VALOR_MAXIMO_DA_VENDA_CENTS, { message: "Valor alto demais. Confira os dígitos." }),
    data: z.iso
      .date({ message: "Data inválida." })
      .refine((d) => d >= DATA_MINIMA, { message: "Data inválida." })
      .refine((d) => d <= hoje, { message: "A data da venda não pode ser no futuro." }),
    observacao: z
      .string()
      .trim()
      .max(TAMANHO_MAXIMO_DA_OBSERVACAO, { message: "Observação longa demais." })
      .nullish()
      .transform((o) => (o ? o : null)),
  });
}

/** A venda como a rota a devolve e a ficha a lê. */
export interface VendaDoNegocio {
  id: string;
  lead_id: string;
  valor_cents: number;
  /** AAAA-MM-DD. */
  data: string;
  observacao: string | null;
  /** O valor que o negócio já Ganho tinha antes da primeira venda. O banco a grava e a remove sozinho. */
  do_fechamento?: boolean;
  created_by: string | null;
  created_at: string;
}

export const COLUNAS_DA_VENDA = "id, lead_id, valor_cents, data, observacao, do_fechamento, created_by, created_at";

/** Quem pode excluir: quem registrou, ou gerente para cima. A do fechamento ninguém exclui sozinha. */
export function podeExcluirVenda(
  venda: Pick<VendaDoNegocio, "created_by" | "do_fechamento">,
  usuarioId: string,
  ehGerente: boolean,
): boolean {
  if (venda.do_fechamento) return false;
  return ehGerente || (venda.created_by !== null && venda.created_by === usuarioId);
}

export function somaDasVendas(vendas: ReadonlyArray<Pick<VendaDoNegocio, "valor_cents">>): number {
  return vendas.reduce((soma, v) => soma + v.valor_cents, 0);
}
