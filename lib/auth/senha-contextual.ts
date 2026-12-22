import { marcaDaSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

/** A senha escolhida contém o nome da marca ou a parte do e-mail antes do `@`. */
export const MENSAGEM_DA_SENHA_CONTEXTUAL =
  "A senha não pode conter o nome da marca ou o seu e-mail";

/** Abaixo disto, "ana" ou "jo" recusaria senha boa por coincidência. */
const MINIMO_DO_EMAIL = 4;
const MINIMO_DA_MARCA = 3;

const normalizar = (valor: string | null | undefined) => (valor ?? "").trim().toLowerCase();
const semEspacos = (valor: string) => valor.replace(/\s+/g, "");

/** Regra pura. Fora do schema porque a marca vem do banco e não existe no navegador. */
export function senhaContemContextoPessoal(
  senha: string,
  contexto: { marca?: string | null; email?: string | null },
): boolean {
  const escolhida = semEspacos(normalizar(senha));
  const marca = semEspacos(normalizar(contexto.marca));
  if (marca.length >= MINIMO_DA_MARCA && escolhida.includes(marca)) return true;
  const antesDoArroba = normalizar(contexto.email).split("@")[0] ?? "";
  return antesDoArroba.length >= MINIMO_DO_EMAIL && escolhida.includes(antesDoArroba);
}

/** A recusa já traduzida, ou `null` quando a senha passa. Marca ilegível não derruba o cadastro. */
export async function validarSenhaComContexto(p: {
  senha: string;
  email: string | null;
  organizationId: string | null;
  idioma: Idioma;
}): Promise<string | null> {
  let marca: string | null = null;
  try {
    marca = (await marcaDaSaida(p.organizationId)).nome;
  } catch (erro) {
    logger.warn("[senha] marca indisponível; confere só o e-mail", {
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
  return senhaContemContextoPessoal(p.senha, { marca, email: p.email })
    ? traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, p.idioma)
    : null;
}
