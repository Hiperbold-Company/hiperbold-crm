/**
 * ONDE UM RECURSO OPCIONAL APARECE NO MENU — derivado do catálogo de navegação.
 *
 * Nenhum rótulo é escrito aqui: as portas saem de `NAV_CATALOG` (as que declaram o
 * `modulo` ou a `capacidade` do recurso) e o caminho de cada uma, de `caminhoDaPorta`
 * (grupo › passo do hub › rótulo, como o menu os escreve). Mudar um rótulo no catálogo
 * muda o texto desta tela sem editar nada daqui.
 *
 * Puro: sem servidor, sem banco. Recurso sem porta devolve vazio — a tela diz
 * "Não aparece no menu" em vez de inventar um lugar.
 */
import type { Idioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";
import { caminhoDaPorta } from "@/lib/navigation/onde-o-modulo-aparece";

import type { RecursoOpcional } from "./catalogo";

export interface CaminhoNoMenu {
  href: string;
  /** Ex.: "CRM › Ver tudo em CRM › Empresas", nos termos do idioma pedido. */
  texto: string;
}

export function caminhoNoMenu(
  recurso: Pick<RecursoOpcional, "modulo" | "capacidade">,
  idioma: Idioma = "pt-BR",
): CaminhoNoMenu[] {
  if (!recurso.modulo && !recurso.capacidade) return [];
  const vistos = new Set<string>();
  const saida: CaminhoNoMenu[] = [];
  for (const d of NAV_CATALOG as readonly NavMetadata[]) {
    const liga =
      (recurso.modulo !== undefined && d.modulo === recurso.modulo) ||
      (recurso.capacidade !== undefined && d.capacidade === recurso.capacidade);
    if (!liga || vistos.has(d.href)) continue;
    const porta = caminhoDaPorta(d.href);
    if (!porta) continue;
    vistos.add(d.href);
    const passos = [porta.grupo, ...(porta.hub ? [porta.hub] : []), porta.label];
    saida.push({ href: d.href, texto: passos.map((p) => traduzir(p, idioma)).join(" › ") });
  }
  return saida;
}
