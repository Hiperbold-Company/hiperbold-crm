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

/** O cabeçalho que leva o motivo no `GET /api/v1/contacts/:id`. Nunca query string. */
export const CABECALHO_DO_MOTIVO = "x-decrypt-purpose";

export const MOTIVO_MIN = 3;
export const MOTIVO_MAX = 200;

export const motivoDaLeituraSchema = z
  .string()
  .trim()
  .min(MOTIVO_MIN)
  .max(MOTIVO_MAX)
  // Caractere de controle (quebra de linha inclusive) não entra na trilha.
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v));

export function motivoValido(texto: string): boolean {
  return motivoDaLeituraSchema.safeParse(texto).success;
}
