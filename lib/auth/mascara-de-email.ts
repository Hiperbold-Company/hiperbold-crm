/**
 * Máscara de TAMANHO FIXO: primeira letra + `***` na parte local e no 1º rótulo
 * do domínio, mantendo o resto do domínio (`a***@e***.com.br`). O tamanho da
 * parte local não vaza, e e-mail de 1 caractere não sai inteiro.
 */
export function mascarar(email: string | null | undefined): string | null {
  if (!email) return null;
  const arroba = email.indexOf("@");
  if (arroba < 1) return null;
  const local = email.slice(0, arroba);
  const dominio = email.slice(arroba + 1);
  if (!dominio) return null;
  const ponto = dominio.indexOf(".");
  const rotulo = ponto === -1 ? dominio : dominio.slice(0, ponto);
  const resto = ponto === -1 ? "" : dominio.slice(ponto);
  return `${local[0]}***@${rotulo[0]}***${resto}`;
}
