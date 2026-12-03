/**
 * Configurações → Tags. Onde a organização arruma o vocabulário de etiquetas que
 * os agentes, o Inbox e o funil já escrevem (issue #852, fatia S4).
 *
 * ── Por que esta tela existe ─────────────────────────────────────────────────
 *
 * Até aqui a etiqueta só ENTRAva no vocabulário: cada agente escrevia em `add_tag`
 * o nome que o prompt dele mandasse, e ninguém tinha por onde corrigir. Medido
 * numa instalação real, a operação acumulou as três versões da mesma ideia —
 * "Cliente Novo", "cliente novo" e "novo-cliente" — com o filtro da lista de
 * conversas separando em três grupos a mesma carteira. Não era cosmético: o
 * agente continuava escrevendo a grafia velha porque a regra dele não sabia da
 * nova.
 *
 * ── Por que a tela mostra as regras de agente na MESMA lista ─────────────────
 *
 * É a informação que decide a ação. Uma etiqueta com zero conversas e três
 * regras `add_tag` vai reaparecer amanhã; uma com 200 conversas e zero regras é
 * só arrumação. Sem a coluna, o operador exclui a que "não usa ninguém" e
 * descobre o erro na próxima rodada do agente.
 *
 * ── Por que `manager`, e não `agent` ─────────────────────────────────────────
 *
 * Renomear aqui reescreve o vocabulário de todo mundo da organização, inclusive
 * as regras dos agentes. Mesmo gate do roteamento de filas — configuração, não
 * atendimento.
 */
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { tagsPageQuerySchema, tagsPageResultSchema } from "@/lib/schemas/tags";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { tagDeContatoNovoDaOrg, tagsDaEquipeDaOrg, tagsInternasDaOrg } from "@/lib/schemas/settings";
import { etiquetasQueAIaAplica } from "@/lib/tags/ia-aplica";
import type { LinhaDeVocabulario } from "@/lib/schemas/tags";
import { createClient } from "@/lib/supabase/server";

import { PainelDeTags } from "./_painel";
import { NovaEtiqueta } from "./_nova-etiqueta";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { TagDeContatoNovoForm } from "./_tag-de-contato-novo-form";
import { TagsInternasForm } from "./_tags-internas-form";
import { logger } from "@/lib/logger";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { marcaDasConfiguracoes } from "@/lib/redesign/configuracoes";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const metadata = { title: "Tags" };
export const dynamic = "force-dynamic";

export default async function TagsPage({ searchParams }: { searchParams: Promise<{ page?: string; busca?: string }> }) {
  const query = tagsPageQuerySchema.safeParse(await searchParams);
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  // ⚠️ SEM ATALHO DE PLATFORM ADMIN, e de propósito. Quem grava é
  // `fn_vocabulario_de_tags_operar`, cujo portão é
  // `fn_role_at_least(p_org, 'manager')` — e `fn_role_at_least` resolve SÓ por
  // `fn_user_role_in_org`, sem ramo de platform admin. Com o atalho aqui, um
  // platform admin que não é manager+ nesta organização via a tela e os três
  // botões, e TODA ação dele voltava 403: controle decorativo, que é pior que
  // controle ausente, porque o 403 na cara lê como "o sistema falhou".
  //
  // A tela e o banco passam a dizer a MESMA coisa. Se um dia o platform admin
  // DEVER operar aqui, o lugar de mudar é o portão da função (e um invariante
  // que prove), nunca só esta linha.
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect(await urlSemAcesso());
  }

  // Client da SESSÃO: `fn_vocabulario_de_tags` é `security invoker`, então a
  // organização vem da RLS e do `p_org` da sessão. Ler com o admin client aqui
  // mostraria o vocabulário de qualquer tenant se alguém trocasse o id.
  const supabase = await createClient();
  const { data, error } = query.success ? await supabase.rpc("fn_vocabulario_de_tags_pagina", {
    p_org: activeOrg.orgId, p_busca: query.data.busca,
    p_offset: (query.data.page - 1) * 100, p_limit: 100,
  }) : { data: null, error: { message: "invalid_query" } };
  const result = tagsPageResultSchema.safeParse(data);
  const pageNumber = query.success ? query.data.page : 1;
  const search = query.success ? query.data.busca : "";
  const total = result.success ? result.data.total : 0;
  const pageCount = Math.max(1, Math.ceil(total / 100));
  const pageUrl = (page: number) => "/app/settings/tags?" + new URLSearchParams({ page: String(page), busca: search });

  // A lista de contato interno (#2353) lê o `settings` da própria organização
  // pela SESSÃO: a policy `orgs_select` isola a linha, e o admin client aqui
  // mostraria o settings de qualquer tenant se alguém trocasse o id.
  const { data: linhaDaOrganizacao } = await supabase
    .from("organizations")
    .select("settings")
    .eq("id", activeOrg.orgId)
    .maybeSingle();
  const tagsInternas = tagsInternasDaOrg(
    (linhaDaOrganizacao as { settings?: unknown } | null)?.settings,
  );
  // #3534: a lista da equipe sai da MESMA leitura de `settings`, com a mesma
  // régua de normalização — só muda a chave lida.
  const tagsDaEquipe = tagsDaEquipeDaOrg(
    (linhaDaOrganizacao as { settings?: unknown } | null)?.settings,
  );
  // Porte da 1.132.0: a tag da ficha nova sai da MESMA leitura de `settings`.
  const tagDeContatoNovo = tagDeContatoNovoDaOrg(
    (linhaDaOrganizacao as { settings?: unknown } | null)?.settings,
  );
  // Fase 15: o seletor da etiqueta de contato novo escolhe entre as etiquetas que
  // existem. Não há leitura leve só de nomes: `fn_vocabulario_de_tags` (a do
  // `/api/v1/tags/para-escolher`) também conta o uso, e `settings.tags` sozinho
  // deixaria de fora as etiquetas em uso que ninguém cadastrou — que a lista desta
  // mesma tela mostra. Então: quando a página acima já é o vocabulário INTEIRO (sem
  // busca, página 1, tudo dentro dela), o seletor reusa essa leitura e não há
  // chamada a mais — o caso comum. Senão, uma leitura sem busca até 200 (o teto da
  // função); acima disso a gravada fora das 200 aparece como "(fora da lista)".
  const paginaEhOVocabularioInteiro =
    query.success && query.data.busca === "" && query.data.page === 1 && result.success &&
    result.data.total <= result.data.items.length;
  let etiquetasExistentes: string[] = [];
  let etiquetasFalharam = false;
  if (paginaEhOVocabularioInteiro && result.success) {
    etiquetasExistentes = result.data.items.map((i) => i.tag);
  } else {
    const { data: vocabularioInteiro, error: erroDoVocabulario } = await supabase.rpc(
      "fn_vocabulario_de_tags_pagina",
      { p_org: activeOrg.orgId, p_busca: "", p_offset: 0, p_limit: 200 },
    );
    const vocabularioLido = tagsPageResultSchema.safeParse(vocabularioInteiro);
    if (erroDoVocabulario || !vocabularioLido.success) {
      // Falha não vira "crie uma etiqueta": o seletor diz que não carregou.
      etiquetasFalharam = true;
      logger.error("settings/tags: leitura das etiquetas do seletor de contato novo falhou", {
        orgId: activeOrg.orgId,
        cause: erroDoVocabulario?.message ?? "resposta fora do formato",
      });
    } else {
      etiquetasExistentes = vocabularioLido.data.items.map((i) => i.tag);
    }
  }
  // C20 (1046): as etiquetas marcadas "IA aplica sozinha", da mesma leitura de `settings`.
  const iaAplica = [...etiquetasQueAIaAplica((linhaDaOrganizacao as { settings?: unknown } | null)?.settings)];

  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  const ligado = await redesignNaRequisicao();
  const rd = marcaDasConfiguracoes(ligado);

  const cabecalhoTexto = ligado ? (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">{t("Tags")}</h1>
      <p className="max-w-2xl text-sm text-muted-foreground">
        {t("As etiquetas que você põe nos contatos para achar e organizar. Dá para deixar a IA aplicar algumas sozinha.")}
      </p>
      <LinkDeAjudaDaTela />
    </div>
  ) : (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t("Tags")}</h1>
      <p className="max-w-2xl text-sm text-muted-foreground">
        {t(
          "As etiquetas que os agentes, o Inbox e o funil usam nesta organização. Renomear ou juntar corrige também as regras de agente que escrevem a etiqueta, na mesma operação.",
        )}
      </p>
      <LinkDeAjudaDaTela />
    </>
  );
  const formDeBusca = (
    <form method="get" className="flex max-w-xl items-center gap-2">
      <Input name="busca" aria-label={t("Buscar etiquetas")} placeholder={t("Buscar etiquetas")}
        defaultValue={search} maxLength={60}/>
      <Button type="submit">{t("Buscar")}</Button>
    </form>
  );

  return (
    <div
      data-rd-faixa={ligado ? "tela" : undefined}
      className="flex h-full flex-col gap-6 overflow-y-auto md:p-6"
    >
      <header data-rd-configuracoes={rd("cabecalho")} data-rd-faixa={ligado ? "cabecalho" : undefined}>
        {cabecalhoTexto}
        {ligado ? (
          <div data-rd-configuracoes={rd("nova-etiqueta")}>
            <NovaEtiqueta idioma={idioma} />
          </div>
        ) : null}
      </header>

      {ligado ? null : <NovaEtiqueta idioma={idioma} />}

      {ligado ? (
        <div data-rd-configuracoes={rd("barra-de-busca")}>
          {formDeBusca}
          {!error && result.success ? (
            <span className="rd-fs-13">{total} {total === 1 ? t("etiqueta") : t("etiquetas")}</span>
          ) : null}
        </div>
      ) : (
        formDeBusca
      )}
      {error || !result.success ? (
        // A falha NÃO vira lista vazia: "nenhuma etiqueta" e "não consegui ler"
        // levam o operador a decisões opostas (uma convida a criar tudo de novo).
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm">
          {t("Não foi possível carregar as etiquetas agora. Recarregue a página.")}
        </div>
      ) : (
        <>
          {ligado && pageCount === 1 ? null : (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>{total} {total === 1 ? t("Etiqueta") : t("etiquetas")} · {t("Página")} {pageNumber} / {pageCount}</span>
            {pageNumber > 1 && <Link className="underline" href={pageUrl(pageNumber-1)}>{t("Anterior")}</Link>}
            {pageNumber < pageCount && <Link className="underline" href={pageUrl(pageNumber+1)}>{t("Próxima")}</Link>}
          </div>
          )}
          {total === 0 ? <p>{t("Nenhuma etiqueta encontrada.")}</p> :
            <PainelDeTags key={pageNumber+":"+search} tags={result.data.items as LinhaDeVocabulario[]} idioma={idioma} paginado iaAplica={iaAplica} />}
          {ligado && total > 0 ? (
            <p data-rd-configuracoes={rd("nota")} className="rd-fs-13">
              <span>
                {t("Com \"IA aplica sozinha\" ligado, o agente de IA põe a etiqueta sozinho quando a conversa se encaixa. Desligado, ele só sugere, e a sugestão espera a equipe em IA › Sugestões.")}
              </span>{" "}
              <span>
                {t("A cor aparece nas listas e nos filtros. Renomear ou juntar corrige também as regras de agente que escrevem a etiqueta, na mesma operação.")}
              </span>
            </p>
          ) : null}
        </>
      )}

      {/* #2353: a lista de contato interno não depende do vocabulário (que pode
          ter falhado acima) — vive em `settings` e é independente dele. */}
      <TagsInternasForm tags={tagsInternas} idioma={idioma} />
      {/* #3534: a lista da EQUIPE, ao lado e não no lugar da interna. Contato
          aqui continua sendo atendido; o que ele não tem é repasse por clima. */}
      <TagsInternasForm tags={tagsDaEquipe} idioma={idioma} variante="equipe" />
      {/* Porte da 1.132.0: a etiqueta que a ficha NOVA recebe ao nascer. Desligada de fábrica. */}
      <TagDeContatoNovoForm tag={tagDeContatoNovo} etiquetas={etiquetasExistentes} etiquetasFalharam={etiquetasFalharam} idioma={idioma} />
    </div>
  );
}
