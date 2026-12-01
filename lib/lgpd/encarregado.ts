/**
 * O encarregado (DPO) como o documento o escreve: "Nome <e-mail>", ou só o e-mail
 * quando não há nome. Uma única regra para o PDF, as páginas públicas e as telas.
 */
export function textoDoEncarregado(
  nome: string | null | undefined,
  email: string | null | undefined,
): string | null {
  const n = nome?.trim() || null;
  const e = email?.trim() || null;
  if (n && e) return `${n} <${e}>`;
  return e ?? n;
}

/**
 * Nome e e-mail do encarregado de UMA organização, com o piso da instalação.
 * O nome pertence à organização: se o e-mail vier do piso da instalação (a
 * organização não cadastrou o dela), o nome da organização não se cola a ele.
 */
export function resolverEncarregado(args: {
  nomeDaOrganizacao: string | null | undefined;
  emailDaOrganizacao: string | null | undefined;
  emailDaInstalacao: string | null | undefined;
}): { nome: string | null; email: string | null } {
  const emailOrg = args.emailDaOrganizacao?.trim() || null;
  const nomeOrg = args.nomeDaOrganizacao?.trim() || null;
  if (emailOrg) return { nome: nomeOrg, email: emailOrg };
  const piso = args.emailDaInstalacao?.trim() || null;
  if (piso) return { nome: null, email: piso };
  return { nome: nomeOrg, email: null };
}
