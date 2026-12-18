/**
 * O código do link de pagamento (`/pagar/<código>`, migration 1266): 32 bytes aleatórios em base64url
 * (43 caracteres, 256 bits). No banco fica só o SHA-256 em hex, a doutrina do bearer: quem lê a tabela
 * não consegue abrir o link. O formato é o MESMO regex de `lib/auth/public-paths.ts`, para o proxy e a
 * página concordarem sobre o que é um código.
 */
import { createHash, randomBytes } from "node:crypto";

export const FORMATO_DO_CODIGO = /^[A-Za-z0-9_-]{43}$/;

export function novoCodigo(): string {
  return randomBytes(32).toString("base64url");
}

export function codigoBemFormado(codigo: string | null | undefined): codigo is string {
  return typeof codigo === "string" && FORMATO_DO_CODIGO.test(codigo);
}

export function hashDoCodigo(codigo: string): string {
  return createHash("sha256").update(codigo, "utf8").digest("hex");
}
