/**
 * O MOTIVO de abrir o documento do contato (CPF, NIF, SSN/EIN…) na ficha.
 *
 * O número decifrado só sai para gerente ou acima, e só com um motivo escrito
 * por quem pede: ele vai na PRÓPRIA linha da leitura na auditoria
 * (`contact.cpf_decrypted`, `metadata.purpose`) — e não numa segunda linha
 * `contact.updated`, que anunciava uma alteração de ficha que não houve
 * (upstream #4892).
 *
 * Puro e sem `node:*`: a ficha (navegador) e a rota (servidor) usam a MESMA
 * régua, e o servidor é quem decide (422 quando o motivo não passa).
 */
import { z } from "zod";

// O motivo vai no CORPO de `POST /api/v1/contacts/:id/documento` (campo `purpose`), nunca em
// cabeçalho (o navegador recusa caractere acima de U+00FF) nem em query string.

export const MOTIVO_MIN = 3;
export const MOTIVO_MAX = 200;

export const motivoDaLeituraSchema = z
  .string()
  .trim()
  .min(MOTIVO_MIN)
  .max(MOTIVO_MAX)
  // Controle (quebra de linha inclusive, C0 e C1), formatador invisível (bidi,
  // largura zero) e separador de linha/parágrafo Unicode não entram na trilha.
  // Aspas curvas, travessão, acentos e chinês passam.
  .refine((v) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v));

export function motivoValido(texto: string): boolean {
  return motivoDaLeituraSchema.safeParse(texto).success;
}
