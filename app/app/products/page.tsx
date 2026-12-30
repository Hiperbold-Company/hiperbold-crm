import type { Metadata } from "next";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { exigirProvaDeMfa, requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import {
  FAIXA_ALEM_DO_FIM,
  filtroDaBuscaDoCatalogo,
  intervaloDaPagina,
  paginaDaUrl,
  PRODUTOS_POR_PAGINA,
  queryDaTela,
  ultimaPagina,
} from "@/lib/catalogo/busca-da-tela";
import { BUCKET_DAS_FOTOS, fotoPertenceAoProduto } from "@/lib/catalogo/fotos";
import { fonteDoFeedNaTela } from "@/lib/catalogo/fonte-do-feed";
import { conexaoNaTela, fonteDoWhatsAppNaTela } from "@/lib/catalogo/fonte-do-whatsapp";
import { catalogoPorFeedLigado } from "@/lib/catalogo/modulo-do-feed";
import { catalogoDoWhatsAppLigado } from "@/lib/catalogo/modulo-do-whatsapp";
import { ARCHIVED_AT } from "@/lib/channels/archived";
import { CHANNEL_PROVIDER_UAZAPI } from "@/lib/channels/capabilities";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { tempoRelativo } from "@/lib/tempo/tempo-relativo";
import { traduzir } from "@/lib/i18n/dicionario";
import { COLUNAS_DO_PRODUTO, COLUNAS_DO_PRODUTO_SEM_CUSTO, type Produto } from "@/lib/schemas/produtos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { CatalogoDoWhatsApp } from "./_catalogo-do-whatsapp";
import { ProdutosClient } from "./_client";
import { FonteDoFeed } from "./_fonte-do-feed";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Produtos" };

/**
 * O CATÁLOGO DA LOJA — onde o preço que a IA responde é cadastrado.
 *
 * ─── Por que esta tela precisa existir ───────────────────────────────────
 *
 * A ferramenta `crm_search_products` já vinha ligada em todo agente novo, e
 * lia uma tabela que ninguém nunca preencheu. O efeito não era silêncio: era o
 * agente respondendo "não tenho nada com esse nome no catálogo" para uma loja
 * com o estoque cheio. Ferramenta que devolve vazio para 100% das lojas é pior
 * que ferramenta ausente — ela mente com autoridade.
 *
 * ─── Quem pode o quê ─────────────────────────────────────────────────────
 *
 * `viewer` VÊ o catálogo: saber quanto custa é informação de operação, e quem
 * atende precisa dela. Cadastrar e alterar preço é `manager`, e a rota cobra de
 * novo — a tela esconder o botão é cortesia, não autorização.
 */
export default async function ProdutosPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const podeEditar = (user.is_platform_admin && !user.support) || ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;
  // Quem edita lê o custo pelo client de serviço, que ignora a policy de prova de
  // MFA da RLS. A prova tem de ser cobrada AQUI, não só no layout: numa navegação
  // RSC o layout pode não rodar de novo.
  if (podeEditar) await exigirProvaDeMfa();

  // Busca e página moram na URL: o servidor traz só a página pedida, de TODO o
  // catálogo. Antes eram os 500 primeiros, filtrados no navegador — o resto não
  // aparecia nem pela busca (ver `lib/catalogo/busca-da-tela.ts`).
  const parametros = await searchParams;
  const busca = (parametros.busca ?? "").trim();
  const pagina = paginaDaUrl(parametros.pagina);
  const filtro = filtroDaBuscaDoCatalogo(busca);

  // O banco não entrega `custo_cents` a `authenticated` (migration 1068). Quem pode
  // editar (gerente+, ou o super-admin fora do suporte) vê o custo pelo client de
  // serviço, depois da checagem de papel acima e sempre com o `organization_id` da
  // sessão; abaixo disso fica o client da sessão, com a RLS no caminho.
  const supabase = podeEditar ? createAdminClient() : await createClient();
  const consultaDoCatalogo = (soContar: boolean) => {
    const q = supabase
      .from("catalog_products")
      .select(soContar ? "id" : podeEditar ? COLUNAS_DO_PRODUTO : COLUNAS_DO_PRODUTO_SEM_CUSTO, { count: "exact", head: soContar })
      .eq("organization_id", activeOrg.orgId);
    return filtro ? q.or(filtro) : q;
  };

  let produtos: Produto[] = [];
  let total = 0;
  // Termo abaixo do piso (uma letra, só pontuação) NÃO vai ao banco e não lista
  // nada — o mesmo desfecho da rota e da busca de contatos. Ignorar o termo
  // mostraria o catálogo inteiro com a palavra na caixa: ruído que parece resposta.
  if (busca === "" || filtro !== null) {
    const { data, count, error } = await consultaDoCatalogo(false)
      .order("ativo", { ascending: false })
      .order("nome")
      .order("id")
      .range(...intervaloDaPagina(pagina));

    // Página além da última (apagaram o último produto dela, ou o link é antigo):
    // vai para a última que existe, com a mesma busca. Os dois jeitos de o
    // PostgREST dizer isso — 416 quando o início passa do total, e 206 vazio
    // quando começa EXATAMENTE nele — dão no mesmo lugar.
    const alemDoFim = error?.code === FAIXA_ALEM_DO_FIM || (!error && pagina > 1 && (data ?? []).length === 0);
    if (alemDoFim) {
      const agora = error ? (await consultaDoCatalogo(true)).count : count;
      redirect(`/app/products${queryDaTela(busca, ultimaPagina(agora ?? 0))}`);
    }
    // Erro do banco não vira "nenhum produto cadastrado": a tela de erro do app
    // diz que algo falhou, em vez de afirmar que o catálogo está vazio.
    if (error) throw new Error(t("Não consegui ler o catálogo: {erro}").replace("{erro}", () => error.message));
    produtos = (data ?? []) as unknown as Produto[];
    total = count ?? produtos.length;
  }

  // O bucket é privado: a tela recebe URL assinada de 1 h, montada aqui. Só
  // caminho que é DO produto (ver `fotoPertenceAoProduto`) — a assinatura é
  // por service role, e a linha é gravável pelo PostgREST.
  const caminhos = produtos.flatMap((p) =>
    (p.fotos ?? []).filter((c) => fotoPertenceAoProduto(c, activeOrg.orgId, p.id)),
  );
  const urlsDasFotos: Record<string, string> = {};
  if (caminhos.length > 0) {
    const { data: assinadas } = await createAdminClient()
      .storage.from(BUCKET_DAS_FOTOS)
      .createSignedUrls(caminhos, 3600);
    for (const a of assinadas ?? []) {
      if (a.path && a.signedUrl) urlsDasFotos[a.path] = a.signedUrl;
    }
  }

  // O módulo `catalogo_por_feed` (migration 1140, módulo de TABELA): sem ele instalado e ativo, ou
  // com a empresa parada, a seção nem existe e a fonte nem é lida. A tabela é só do servidor (a URL
  // pode levar o token da revenda): a leitura é pelo service role, com o `organization_id` da
  // sessão, e a máscara da URL abaixo de gerente é aplicada AQUI, antes de ir ao navegador.
  let fonteDoFeed: ReactNode = null;
  const admin = createAdminClient();
  if (await catalogoPorFeedLigado(admin, activeOrg.orgId)) {
    const { data: linha, error: erroDaFonte } = await admin
      .from("catalog_feed_sources")
      .select("url,formato,ultima_leitura_em,ultimo_resumo,falhas_seguidas,ultimo_erro")
      .eq("organization_id", activeOrg.orgId)
      .maybeSingle();
    if (erroDaFonte) {
      throw new Error(t("Não consegui ler a fonte do catálogo: {erro}").replace("{erro}", () => erroDaFonte.message));
    }
    const idioma = tagDeIdioma(user.idioma);
    const fonte = linha
      ? fonteDoFeedNaTela(linha, {
          podeVerUrl: podeEditar,
          formatarData: (iso) => new Date(iso).toLocaleString(idioma),
          formatarRelativo: (iso) => tempoRelativo(iso, idioma),
        })
      : null;
    fonteDoFeed = <FonteDoFeed fonte={fonte} podeEditar={podeEditar} />;
  }

  // O módulo `catalogo_do_whatsapp` (migration 1320): a seção só existe com ele ativo e com um número
  // conectado por este canal (ou uma fonte ligada, para a falha não ficar muda). Service role com o
  // `organization_id` da sessão; servidor e token da conexão não são lidos.
  let catalogoDoWhatsApp: ReactNode = null;
  if (await catalogoDoWhatsAppLigado(admin, activeOrg.orgId)) {
    const [conexoes, fonteDoWhatsApp] = await Promise.all([
      admin
        .from("channel_sessions")
        .select("id,display_name,phone_number,status")
        .eq("organization_id", activeOrg.orgId)
        .eq("provider", CHANNEL_PROVIDER_UAZAPI)
        .is(ARCHIVED_AT, null)
        .order("created_at"),
      admin
        .from("catalog_whatsapp_sources")
        .select("channel_session_id,numero_lido,ativo,ultima_leitura_em,ultimo_resumo,falhas_seguidas,ultimo_erro")
        .eq("organization_id", activeOrg.orgId)
        .maybeSingle(),
    ]);
    const erroDaLeitura = conexoes.error ?? fonteDoWhatsApp.error;
    if (erroDaLeitura) {
      throw new Error(t("Não consegui ler a fonte do catálogo: {erro}").replace("{erro}", () => erroDaLeitura.message));
    }
    const lista = conexoes.data ?? [];
    if (lista.length > 0 || fonteDoWhatsApp.data?.ativo) {
      const idioma = tagDeIdioma(user.idioma);
      const numeroAtual =
        lista.find((c) => c.id === fonteDoWhatsApp.data?.channel_session_id)?.phone_number || null;
      const fonte = fonteDoWhatsApp.data
        ? fonteDoWhatsAppNaTela(fonteDoWhatsApp.data, numeroAtual, {
            data: (iso) => new Date(iso).toLocaleString(idioma),
            relativo: (iso) => tempoRelativo(iso, idioma),
          })
        : null;
      catalogoDoWhatsApp = (
        <CatalogoDoWhatsApp fonte={fonte} conexoes={lista.map(conexaoNaTela)} podeEditar={podeEditar} />
      );
    }
  }

  return (
    <ProdutosClient
      inicial={produtos}
      total={total}
      pagina={pagina}
      porPagina={PRODUTOS_POR_PAGINA}
      buscaInicial={busca}
      urlsDasFotos={urlsDasFotos}
      podeEditar={podeEditar}
      fonteDoFeed={
        <>
          {catalogoDoWhatsApp}
          {fonteDoFeed}
        </>
      }
      textos={{
        titulo: t("Produtos"),
        subtitulo: t(
          "O catálogo da loja. É daqui que o atendente de IA tira o preço quando alguém pergunta.",
        ),
        vazio: t("Nenhum produto cadastrado ainda"),
        vazioDica: t(
          "Enquanto o catálogo estiver vazio, o atendente responde que não encontrou o produto — mesmo que a loja tenha.",
        ),
      }}
    />
  );
}
