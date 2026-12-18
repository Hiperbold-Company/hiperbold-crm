"use client";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { useAuth } from "@/hooks/auth/AuthProvider";
import {
  areaDaTela,
  abasDaAreaV49,
  areasDoMenu,
  caminhoNoCatalogo,
  estaEm,
  gruposDaIA,
  gruposDasConfiguracoes,
  type AreaDoMenu,
  type AreaV49,
} from "@/lib/redesign/areas";
import {
  GRUPO_NO_RODAPE,
  NAV_GROUPS,
  searchable,
  sidebarGroups,
  type NavDestination,
  type NavGroup,
} from "@/lib/navigation/registry";
import { limparOrigemSeSaiu, useOrigemNasConfiguracoes } from "@/lib/redesign/origem-das-configuracoes";

/**
 * A NAVEGAÇÃO DA MOLDURA NOVA — projeção, não régua.
 *
 * Tudo sai das MESMAS funções que a moldura de sempre usa (`sidebarGroups` e
 * `searchable`, em `lib/navigation/registry.ts`), com os MESMOS argumentos.
 * Nada aqui decide permissão: uma porta que o menu antigo não mostraria não
 * aparece no novo, e não existe segunda lista para divergir do catálogo.
 */
export interface NavegacaoDaMoldura {
  /** As portas do menu lateral, na ordem do catálogo, sem o grupo do rodapé. */
  itens: NavDestination[];
  /** O destino do rodapé (Configurações), quando o papel o vê. */
  rodape: NavGroup["hub"] | undefined;
  /** Inventário completo ("Mais"): todo destino visível, por grupo, com o hub. */
  todas: Array<{ group: NavGroup; items: NavDestination[] }>;
  /** As áreas do menu (v49), cada uma com o destino da primeira aba visível. */
  areas: Array<AreaDoMenu<NavDestination>>;
  /** A área da tela atual, quando ela está numa. */
  area: AreaV49 | null;
  /** Montar / Ensinar / Acompanhar, para a coluna da IA. */
  gruposDaIA: Array<{ rotulo: string; itens: NavDestination[] }>;
  /** Sua empresa / Conexões e IA / Comercial / Sua conta, para a coluna de Configurações. Vazio fora de Configurações. */
  gruposDasConfiguracoes: Array<{ rotulo: string; itens: NavDestination[] }>;
  /** O grupo da coluna de Configurações em que a tela está (a trilha "Configurações › Empresa"). */
  grupoDaTela: string | undefined;
  /** O destino em que a pessoa está, pelo prefixo mais longo. */
  atual: NavDestination | undefined;
  /** O nome para a faixa do celular: o da tela atual; em Configurações sem porta própria, "Configurações". */
  titulo: string | undefined;
  /** As abas da área: destinos visíveis do mesmo grupo e da mesma seção. */
  abasDaArea: NavDestination[];
  pathname: string;
}

export { caminhoNoCatalogo, estaEm };

/**
 * A aba da tela atual: a de caminho mais longo que contém a tela. Sem a
 * escolha, "/app/tasks/planos" acendia "Tarefas" e "Planos de tarefa" juntas.
 */
export function abaDaTela(pathname: string, hrefs: readonly string[]): string | null {
  const caminho = caminhoNoCatalogo(pathname);
  let melhor: string | null = null;
  for (const href of hrefs) {
    if (estaEm(caminho, href) && (!melhor || href.length > melhor.length)) melhor = href;
  }
  return melhor;
}

/**
 * O hub (`/app/settings`) e as telas de Configurações que o catálogo não lista
 * (billing, templates, canal-oficial, atualizacao) não têm destino próprio:
 * `atual` fica vazio e a faixa do celular ficava sem nome. Nelas o nome é o do
 * hub. Pura — só olha o caminho e o `atual` já calculado.
 */
export function tituloDaTela(
  pathname: string,
  atual: Pick<NavDestination, "label"> | undefined,
): string | undefined {
  if (atual) return atual.label;
  const hub = NAV_GROUPS.find((g) => g.id === GRUPO_NO_RODAPE)?.hub;
  return hub && estaEm(pathname, hub.href) ? hub.label : undefined;
}

/**
 * A COLUNA DE CONFIGURAÇÕES DA TELA — pura.
 *
 * Aparece em três casos:
 *  - a tela não é de uma área do v49 e está em Configurações: o destino atual
 *    é do grupo do rodapé, ou o caminho está sob o hub (`/app/settings` e as
 *    telas dele que o catálogo não lista);
 *  - a tela é item declarado de Configurações numa área FORA DO MENU (Conexões
 *    e Webhooks): a única porta dessa área é Configurações, então a coluna fica;
 *  - a tela é item declarado de Configurações que também é aba de uma área do
 *    menu (Aviso de agendamento) e a pessoa chegou por Configurações (`origem`,
 *    gravada no clique). Pela Agenda, valem as abas da Agenda.
 *
 * Os itens são os destinos VISÍVEIS que `GRUPOS_DAS_CONFIGURACOES` declara, de
 * qualquer grupo do catálogo — nenhuma porta a mais que o catálogo dá.
 */
export function colunaDasConfiguracoes(
  pathname: string,
  visiveis: ReadonlyArray<NavDestination>,
  area: AreaV49 | null,
  atual: Pick<NavDestination, "group"> | undefined,
  origem: string | null = null,
): { grupos: Array<{ rotulo: string; itens: NavDestination[] }>; grupoDaTela: string | undefined } {
  const hub = NAV_GROUPS.find((g) => g.id === GRUPO_NO_RODAPE)?.hub;
  const grupos = gruposDasConfiguracoes(visiveis);
  const aqui = abaDaTela(
    pathname,
    grupos.flatMap((g) => g.itens.map((i) => i.href)),
  );
  const semArea = !area && (atual?.group === GRUPO_NO_RODAPE || (!!hub && estaEm(pathname, hub.href)));
  // Na área, vale a ABA da tela (o caminho mais longo): Tipos de agendamento
  // fica sob "/app/settings/tenant" (Organização), mas a aba dela não é de
  // Configurações no v2.
  const abaNaArea = area ? abaDaTela(pathname, abasDaAreaV49(area, visiveis).map((d) => d.href)) : null;
  const declarada = !!abaNaArea && grupos.some((g) => g.itens.some((i) => i.href === abaNaArea));
  const daArea =
    declarada && (!!area?.foraDoMenu || (!!origem && estaEm(caminhoNoCatalogo(pathname), origem)));
  if (!semArea && !daArea) return { grupos: [], grupoDaTela: undefined };
  return { grupos, grupoDaTela: grupos.find((g) => g.itens.some((i) => i.href === aqui))?.rotulo };
}

export function useNavegacaoDaMoldura(): NavegacaoDaMoldura {
  const pathname = usePathname() ?? "";
  const { user, activeOrg } = useAuth();
  const args = [
    user.is_platform_admin && !user.support,
    activeOrg?.role ?? null,
    activeOrg?.interface_settings,
    activeOrg?.modulos_ligados ?? [],
    activeOrg?.capacidades_ligadas ?? [],
    { responsavelDeConexao: activeOrg?.responsavel_de_conexao === true },
  ] as const;

  const grupos = sidebarGroups(...args);
  const itens = grupos.filter((g) => g.group.id !== GRUPO_NO_RODAPE).flatMap((g) => g.items);
  const rodape = grupos.find((g) => g.group.id === GRUPO_NO_RODAPE)?.group.hub;

  const visiveis = searchable(...args);
  const todas = NAV_GROUPS.map((group) => ({
    group,
    items: visiveis.filter((d) => d.group === group.id),
  })).filter((g) => g.items.length > 0);

  const caminho = caminhoNoCatalogo(pathname);
  const atual = visiveis
    .filter((d) => estaEm(caminho, d.href))
    .sort((a, b) => b.href.length - a.href.length)[0];

  const titulo = tituloDaTela(pathname, atual);

  const area = areaDaTela(pathname, visiveis);
  const abasDaArea = area
    ? abasDaAreaV49(area, visiveis)
    : atual
    ? visiveis.filter((d) => d.group === atual.group && (d.section ?? "") === (atual.section ?? ""))
    : [];

  const origem = useOrigemNasConfiguracoes();
  // Saiu do destino que veio de Configurações: a origem se apaga (lida do
  // armazenamento na hora, não do render).
  useEffect(() => {
    limparOrigemSeSaiu((o) => estaEm(caminhoNoCatalogo(pathname), o));
  }, [pathname]);
  const coluna = colunaDasConfiguracoes(pathname, visiveis, area, atual, origem);

  return {
    itens,
    rodape,
    todas,
    atual,
    titulo,
    abasDaArea,
    pathname,
    areas: areasDoMenu(visiveis),
    area,
    gruposDaIA: gruposDaIA(visiveis),
    gruposDasConfiguracoes: coluna.grupos,
    grupoDaTela: coluna.grupoDaTela,
  };
}
