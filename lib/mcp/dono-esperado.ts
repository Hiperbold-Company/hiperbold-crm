import { z } from "zod";

import { ehUuidDeAterro } from "./uuid-de-aterro";

/**
 * O argumento "dono que o chamador espera encontrar" (uuid, `null` = sem dono,
 * ausente = não conferir).
 *
 * O uuid de aterro (todo zeros/efes) é RECUSADO aqui: num campo opcional a
 * higiene da fronteira (`uuid-de-aterro.ts`) apagaria a chave, e a conferência
 * pedida viraria "não conferir" em silêncio.
 */
export const donoEsperado = (campo: string, erro: string) =>
  z
    .string()
    .uuid()
    // O banco devolve uuid em minúsculas, e a conferência compara texto.
    .toLowerCase()
    .refine((v) => !ehUuidDeAterro(v), {
      message: `omita ${campo} para não conferir, ou mande null para 'sem dono'.`,
    })
    .nullable()
    .optional()
    .describe(
      `Opcional. Só grava se o dono atual for este (null = sem dono); senão, erro ${erro}. Omita para não conferir.`,
    );
