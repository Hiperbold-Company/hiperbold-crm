import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { type ErroDoItem, planejarRodada, type PlanoDaRodada, resumoDoPlano } from "@/lib/catalogo/feed";
import {
  aplicarPlano,
  type BancoDoFeed,
  type CamposDoUpdate,
  type LinhaDoProduto,
} from "@/lib/catalogo/feed-aplicacao";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { ORIGEM_DO_WHATSAPP } from "@/lib/catalogo/origem";
import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";
import type { RedeDoFeed } from "@/lib/catalogo/rede-do-feed";
import { adaptarCatalogo, mesmoNumero } from "@/lib/catalogo/whatsapp-catalogo";
import {
  conexaoQueLeCatalogo,
  credenciaisDoCatalogo,
  lerCatalogoDoWhatsApp,
  MOTIVO_DA_LEITURA,
} from "@/lib/channels/catalogo-do-whatsapp";
import { logger } from "@/lib/logger";

/**
 * UMA RODADA DO CATÁLOGO DO WHATSAPP — o mesmo caminho para a tela ("Conferir" e "Sincronizar
 * agora") e para o cron. Quem APLICA segura antes a trava da empresa (`chaveDaTravaDoWhatsApp`).
 *
 * Tudo aqui roda no service role (a fonte é só do servidor), então `orgId` vem SEMPRE da sessão ou
 * da linha da fonte, e toda consulta o filtra.
 *
 * ─── A ordem da troca de número ─────────────────────────────────────────────
 *
 * O catálogo novo é lido INTEIRO primeiro: se a leitura falha, nada muda. Depois os produtos do
 * número anterior são desativados, só então a fonte passa a apontar para o número novo, e por fim o
 * resto do plano é aplicado. Processo que morre no meio deixa um estado que a rodada seguinte
 * termina: com a fonte já no número novo, não sobra produto antigo ativo para a trava de mais da
 * metade recusar.
 */

/** O `ref_kind` do aviso "o catálogo do WhatsApp não está sincronizando" na Central. */
export const REF_DO_AVISO_DO_WHATSAPP = "catalog_whatsapp_source";

/** Ids por consulta: a lista vai na URL do PostgREST. */
const IDS_POR_VEZ = 100;
const CODIGO_EM_USO = "já existe outro produto com este código no catálogo do CRM";

export interface FonteDoWhatsApp {
  id: string;
  organization_id: string;
  channel_session_id: string;
  /** Só dígitos: o número cujo catálogo está no CRM. */
  numero_lido: string;
  ativo: boolean;
  falhas_seguidas: number;
  ultimo_resumo: unknown;
}

const COLUNAS_DA_FONTE = "id,organization_id,channel_session_id,numero_lido,ativo,falhas_seguidas,ultimo_resumo";

export async function lerFonteDoWhatsApp(admin: SupabaseClient, orgId: string): Promise<FonteDoWhatsApp | null> {
  const { data, error } = await admin
    .from("catalog_whatsapp_sources")
    .select(COLUNAS_DA_FONTE)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw new Error(`catalogo_do_whatsapp_fonte: ${error.message}`);
  return (data as FonteDoWhatsApp | null) ?? null;
}

export interface PedidoDaRodada {
  orgId: string;
  conexaoId: string;
  /** "Conferir": só mostra o que mudaria, inclusive numa troca de número. */
  soConferir?: boolean;
  /**
   * O número que a pessoa viu no "Conferir". Trocar o número sincronizado só vale com ele: sem isto,
   * a conexão reconectada em outro aparelho desativaria o catálogo sem ninguém ver.
   */
  numeroConferido?: string;
  t: (texto: string) => string;
  requestId: string;
  /** Epoch em ms: a leitura e as fotos juntas. */
  prazoFinal: number;
  /** Teste: a rede da leitura e a das fotos. */
  buscar?: typeof fetch;
  rede?: RedeDoFeed;
}

export interface RodadaPreparada {
  conexaoId: string;
  /** Só dígitos. */
  numero: string;
  /** Os que falharam na rodada passada, para o fim da fila. */
  porUltimo: ReadonlySet<string>;
  /** O que a rodada passada gravou, para somar as voltas de um mesmo "Sincronizar agora". */
  resumoAnterior: Pick<ResumoDaRodada, "criados" | "atualizados" | "desativados"> | null;
  plano: PlanoDaRodada;
  /** Outro número (ou produtos do WhatsApp sem fonte registrada): os que não estão no catálogo novo saem. */
  troca: boolean;
  moeda: string;
  urls: ReadonlyMap<string, string>;
  nomes: ReadonlyMap<string, string>;
}

export type Preparo = { ok: true; rodada: RodadaPreparada } | { ok: false; motivo: string };

/** Lê o catálogo e monta o plano. Não escreve nada: é o "Conferir" inteiro. */
export async function prepararRodada(
  admin: SupabaseClient,
  fonte: FonteDoWhatsApp | null,
  pedido: PedidoDaRodada,
): Promise<Preparo> {
  const { orgId, t } = pedido;
  const conexao = await conexaoQueLeCatalogo(admin, orgId, pedido.conexaoId);
  if (!conexao) return { ok: false, motivo: t(MOTIVO_DA_LEITURA.semConexao) };
  if (conexao.status !== "WORKING") return { ok: false, motivo: t(MOTIVO_DA_LEITURA.desconectado) };
  const numero = (conexao.phone_number ?? "").replace(/\D/g, "");
  const outraConexao = fonte !== null && fonte.channel_session_id !== conexao.id;
  const troca = fonte === null || outraConexao || !mesmoNumero(fonte.numero_lido, numero);
  if (fonte && troca && numero !== "" && !pedido.soConferir && !mesmoNumero(pedido.numeroConferido ?? "", numero)) {
    return { ok: false, motivo: t(outraConexao ? MOTIVO_DA_LEITURA.confiraATroca : MOTIVO_DA_LEITURA.numeroMudou) };
  }
  const creds = await credenciaisDoCatalogo(admin, orgId, conexao);
  if (!creds) return { ok: false, motivo: t(MOTIVO_DA_LEITURA.desconectado) };

  const leitura = await lerCatalogoDoWhatsApp(creds, numero, {
    sinal: AbortSignal.timeout(Math.max(0, pedido.prazoFinal - Date.now())),
    ...(pedido.buscar ? { buscar: pedido.buscar } : {}),
  });
  if (!leitura.ok) return { ok: false, motivo: t(leitura.motivo) };

  const catalogo = await lerProdutosDoFeed(admin, orgId, ORIGEM_DO_WHATSAPP);
  if (!catalogo.ok) throw new Error(`catalogo_do_whatsapp_produtos: ${catalogo.erro}`);
  const moeda = await moedaDaOrganizacao(admin, orgId);
  const adaptado = adaptarCatalogo(leitura.produtos, { moeda, t });
  const plano = planejarRodada(adaptado.registros, {
    existentes: catalogo.produtos,
    origem: ORIGEM_DO_WHATSAPP,
    recusados: adaptado.recusados,
    trocaDeFonte: troca,
    moeda,
    t,
  });
  await recusarCodigosEmUso(admin, orgId, plano, t);
  return {
    ok: true,
    rodada: { conexaoId: conexao.id, numero, porUltimo: osQueFalharam(fonte), resumoAnterior: contagensGravadas(fonte), plano, troca, moeda, urls: adaptado.urls, nomes: adaptado.nomes },
  };
}

/** Os ids que a rodada passada gravou em `ultimo_resumo.por_ultimo`. */
function osQueFalharam(fonte: FonteDoWhatsApp | null): ReadonlySet<string> {
  const ids = (fonte?.ultimo_resumo as { por_ultimo?: unknown } | null)?.por_ultimo;
  return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
}

function contagensGravadas(fonte: FonteDoWhatsApp | null): RodadaPreparada["resumoAnterior"] {
  const gravado = fonte?.ultimo_resumo as Record<string, unknown> | null | undefined;
  if (!gravado) return null;
  const numero = (chave: string) => (typeof gravado[chave] === "number" ? (gravado[chave] as number) : 0);
  return { criados: numero("criados"), atualizados: numero("atualizados"), desativados: numero("desativados") };
}

/**
 * O produto novo cujo código já é de outro produto da empresa (cadastrado à mão, pela planilha ou
 * pelo feed) sai do plano ANTES do download: o banco o recusaria depois de baixar as fotos, em toda
 * rodada. Muda o `plano` recebido.
 */
async function recusarCodigosEmUso(
  admin: SupabaseClient,
  orgId: string,
  plano: PlanoDaRodada,
  t: (texto: string) => string,
): Promise<void> {
  const emUso = new Set<string>();
  for (let i = 0; i < plano.criar.length; i += IDS_POR_VEZ) {
    const lote = plano.criar.slice(i, i + IDS_POR_VEZ);
    for (const [coluna, valores] of [
      ["codigo", lote.map((item) => item.codigo)],
      ["id_externo", lote.map((item) => item.id_externo)],
    ] as const) {
      const { data, error } = await admin
        .from("catalog_products")
        .select("codigo,id_externo")
        .eq("organization_id", orgId)
        .in(coluna, valores);
      if (error) throw new Error(`catalogo_do_whatsapp_codigos: ${error.message}`);
      for (const linha of (data ?? []) as Record<string, string | null>[]) emUso.add(`${coluna}:${linha[coluna]}`);
    }
  }
  if (emUso.size === 0) return;
  plano.criar = plano.criar.filter((item) => {
    if (!emUso.has(`codigo:${item.codigo}`) && !emUso.has(`id_externo:${item.id_externo}`)) return true;
    plano.errosPorItem.push({ referencia: item.id_externo, motivo: t(CODIGO_EM_USO) });
    return false;
  });
}

export interface ResumoDaRodada {
  criados: number;
  atualizados: number;
  desativados: number;
  inalterados: number;
  erros: number;
  /** Produtos que não couberam nesta rodada; ficam para a próxima. */
  adiados: number;
}

export interface ErroDoProduto {
  /** O nome no WhatsApp; `null` quando nem nome ele tem. */
  nome: string | null;
  motivo: string;
}

/** Os erros pelo NOME do produto: o id do WhatsApp tem 17 dígitos e não diz nada a ninguém. */
export function errosPeloNome(erros: readonly ErroDoItem[], nomes: ReadonlyMap<string, string>): ErroDoProduto[] {
  return erros.map((erro) => ({ nome: nomes.get(erro.referencia) ?? null, motivo: erro.motivo }));
}

function bancoDaEmpresa(admin: SupabaseClient, orgId: string, t: (texto: string) => string): BancoDoFeed {
  const motivo = (erro: { code?: string; message: string }): string => {
    if (erro.code === "23505") return t(CODIGO_EM_USO);
    logger.warn("[catalogo-do-whatsapp] produto não gravado", { organization_id: orgId, erro: erro.message });
    return t("não foi possível gravar este produto");
  };
  return {
    criar: async (linha: LinhaDoProduto) => {
      const { error } = await admin.from("catalog_products").insert({ ...linha, organization_id: orgId });
      return error ? motivo(error) : null;
    },
    atualizar: async (id: string, campos: CamposDoUpdate) => {
      const { data, error } = await admin
        .from("catalog_products")
        .update(campos)
        .eq("id", id)
        .eq("organization_id", orgId)
        .eq("origem", ORIGEM_DO_WHATSAPP)
        .select("id");
      if (error) return motivo(error);
      // Apagado ou assumido por outra origem no meio da rodada: nada foi gravado, e dizer que deu
      // certo apagaria do bucket fotos que a linha ainda usa.
      return data.length > 0 ? null : t("este produto mudou durante a sincronização — a próxima leitura tenta de novo");
    },
    desativar: async (ids: readonly string[]) => {
      for (let i = 0; i < ids.length; i += IDS_POR_VEZ) {
        const { error } = await admin
          .from("catalog_products")
          .update({ ativo: false })
          .in("id", ids.slice(i, i + IDS_POR_VEZ))
          .eq("organization_id", orgId)
          .eq("origem", ORIGEM_DO_WHATSAPP);
        if (error) return motivo(error);
      }
      return null;
    },
  };
}

/**
 * Aplica o plano e grava o desfecho na fonte (que passa a ser esta conexão, ligada). O chamador já
 * conferiu `plano.recusa` e segura a trava da empresa. Lança quando o banco recusa a fonte.
 */
export async function aplicarRodada(
  admin: SupabaseClient,
  rodada: RodadaPreparada,
  opcoes: Pick<PedidoDaRodada, "orgId" | "t" | "requestId" | "prazoFinal" | "rede"> & {
    maximoDeFotos: number;
    /** Outra volta do mesmo "Sincronizar agora": sem somar, a tela diria "2 novos" depois de criar 12. */
    continuacao?: boolean;
  },
): Promise<{ resumo: ResumoDaRodada; erros: ErroDoProduto[] }> {
  const { orgId, t } = opcoes;
  const banco = bancoDaEmpresa(admin, orgId, t);
  let plano = rodada.plano;
  let desativadosNaTroca = 0;

  if (rodada.troca) {
    if (plano.desativar.length > 0) {
      const erro = await banco.desativar(plano.desativar.map((item) => item.id));
      if (erro !== null) throw new Error("catalogo_do_whatsapp_troca: produtos anteriores não desativados");
      desativadosNaTroca = plano.desativar.length;
      plano = { ...plano, desativar: [] };
    }
    const { error } = await admin
      .from("catalog_whatsapp_sources")
      .upsert(
        { organization_id: orgId, channel_session_id: rodada.conexaoId, numero_lido: rodada.numero, ativo: true, falhas_seguidas: 0, ultimo_erro: null },
        { onConflict: "organization_id" },
      );
    if (error) throw new Error(`catalogo_do_whatsapp_fonte: ${error.message}`);
  }

  const aplicado = await aplicarPlano(banco, plano, {
    orgId,
    moeda: rodada.moeda,
    t,
    requestId: opcoes.requestId,
    prazoFinal: opcoes.prazoFinal,
    maximoDeFotos: opcoes.maximoDeFotos,
    origem: ORIGEM_DO_WHATSAPP,
    porUltimo: rodada.porUltimo,
    urlDaFoto: (identidade) => rodada.urls.get(identidade) ?? "",
    ...(opcoes.rede ? { rede: opcoes.rede } : {}),
  });

  const resumo: ResumoDaRodada = {
    criados: aplicado.criados.length,
    atualizados: aplicado.atualizados.length,
    desativados: aplicado.desativados.length + desativadosNaTroca,
    inalterados: resumoDoPlano(plano).inalterados,
    erros: plano.errosPorItem.length + aplicado.falhas.length,
    adiados: aplicado.adiados.length,
  };
  const anterior = opcoes.continuacao === true && !rodada.troca ? rodada.resumoAnterior : null;
  const { error } = await admin
    .from("catalog_whatsapp_sources")
    .update({
      ativo: true,
      ultima_leitura_em: new Date().toISOString(),
      numero_lido: rodada.numero,
      ultimo_resumo: {
        ...resumo,
        criados: resumo.criados + (anterior?.criados ?? 0),
        atualizados: resumo.atualizados + (anterior?.atualizados ?? 0),
        desativados: resumo.desativados + (anterior?.desativados ?? 0),
        por_ultimo: aplicado.porUltimo,
      },
      falhas_seguidas: 0,
      ultimo_erro: null,
    })
    .eq("organization_id", orgId);
  if (error) throw new Error(`catalogo_do_whatsapp_fonte: ${error.message}`);
  await resolverAvisoDoWhatsApp(admin, orgId);
  return { resumo, erros: errosPeloNome([...plano.errosPorItem, ...aplicado.falhas], rodada.nomes) };
}

/** A leitura deu certo, ou a sincronização foi desligada: o aviso da Central deixou de ser verdade. */
export async function resolverAvisoDoWhatsApp(admin: SupabaseClient, orgId: string): Promise<void> {
  const { error } = await admin
    .from("agent_inbox_items")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("ref_kind", REF_DO_AVISO_DO_WHATSAPP)
    .eq("status", "open");
  if (error) {
    logger.warn("[catalogo-do-whatsapp] aviso não foi resolvido", { organization_id: orgId, erro: error.message });
  }
}
