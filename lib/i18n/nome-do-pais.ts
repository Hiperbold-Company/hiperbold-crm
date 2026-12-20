import type { PerfilDoPais } from "@/lib/legal/perfil-do-pais";

import type { Idioma } from "./idiomas";

/**
 * O nome do país no idioma da tela. Sai do próprio navegador (`Intl`), e não do
 * dicionário, para país novo não exigir tradução em cada idioma. Sem resposta,
 * fica o nome do perfil, em português.
 */
export function nomeDoPais(pais: Pick<PerfilDoPais, "codigo" | "nome">, idioma: Idioma): string {
  if (idioma === "pt-BR") return pais.nome;
  try {
    const nome = new Intl.DisplayNames([idioma], { type: "region", fallback: "none" }).of(pais.codigo);
    return nome ?? pais.nome;
  } catch {
    return pais.nome;
  }
}
