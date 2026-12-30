import { z } from "zod";

/**
 * O CONTRATO DO ENVIO DE PRODUTOS NA CONVERSA — um só, lido pela tela e pela rota
 * (`POST /api/v1/conversations/[id]/produtos`).
 */

/** Quantos produtos cabem num envio só. */
export const MAXIMO_DE_PRODUTOS_POR_ENVIO = 10;

export const FOTOS_DO_ENVIO = ["capa", "todas", "nenhuma"] as const;
export type FotosDoEnvio = (typeof FOTOS_DO_ENVIO)[number];

export const envioDeProdutosSchema = z
  .object({
    product_ids: z.array(z.string().uuid()).min(1).max(MAXIMO_DE_PRODUTOS_POR_ENVIO),
    quantidade: z.number().int().min(1).max(9999).optional(),
    fotos: z.enum(FOTOS_DO_ENVIO),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (new Set(v.product_ids).size !== v.product_ids.length) {
      ctx.addIssue({ code: "custom", path: ["product_ids"], message: "produto repetido" });
    }
    if (v.product_ids.length > 1 && v.quantidade !== undefined) {
      ctx.addIssue({ code: "custom", path: ["quantidade"], message: "quantidade só com um produto" });
    }
    if (v.product_ids.length > 1 && v.fotos === "todas") {
      ctx.addIssue({ code: "custom", path: ["fotos"], message: "todas as fotos só com um produto" });
    }
  });

export type EnvioDeProdutos = z.infer<typeof envioDeProdutosSchema>;

/**
 * - `enviado`: tudo que ia sair saiu (ou entrou na fila do canal).
 * - `parcial`: parte saiu e uma mensagem seguinte falhou.
 * - `incerto`: o canal não confirmou. Pode ter chegado, então a tela nunca oferece mandar de novo.
 * - `nao_enviado`: nada deste produto chegou ao cliente.
 */
export type SituacaoDoProduto = "enviado" | "parcial" | "incerto" | "nao_enviado";

/**
 * - `falha`: o envio deste produto falhou.
 * - `interrompido`: nem foi tentado, porque um anterior falhou.
 * - `tempo`: o envio já durava demais. Em `parcial`, faltaram fotos; em `nao_enviado`, nem foi tentado.
 */
export type MotivoDoProduto = "falha" | "interrompido" | "tempo";

export interface DesfechoDoProduto {
  product_id: string;
  nome: string;
  situacao: SituacaoDoProduto;
  /** O canal está desconectado: a mensagem sai quando ele voltar. */
  na_fila: boolean;
  /** Fotos que deveriam ir e as que foram. */
  fotos_previstas: number;
  fotos_enviadas: number;
  motivo: MotivoDoProduto | null;
  /** A recusa em palavras, quando o envio a explicou. */
  mensagem: string | null;
}

export interface ResultadoDoEnvioDeProdutos {
  /** O canal da conversa não aceita imagem: foi só texto. */
  canal_sem_imagem: boolean;
  produtos: DesfechoDoProduto[];
}
