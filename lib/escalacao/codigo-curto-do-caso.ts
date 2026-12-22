/**
 * O CÓDIGO CURTO DO CASO: o que a equipe lê e repete sem copiar o id.
 *
 * É derivado do id (quatro primeiros caracteres hexadecimais), sem coluna nova
 * nem backfill. Ele só IDENTIFICA: quatro caracteres colidem, e por isso o
 * código nunca resolve um caso fora das entregas feitas ao próprio número.
 */
export function codigoCurtoDoCaso(caseId: string | null | undefined): string {
  if (typeof caseId !== "string") return "";
  const hex = caseId.replace(/[^0-9a-f]/gi, "").slice(0, 4);
  return hex.length === 4 ? `#${hex.toUpperCase()}` : "";
}
