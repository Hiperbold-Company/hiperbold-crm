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
import { adaptarCatalogo } from "@/lib/catalogo/whatsapp-catalogo";
import { lerCatalogoDoWhatsApp, MOTIVO_DA_LEITURA } from "@/lib/catalogo/whatsapp-remoto";
import { ARCHIVED_AT } from "@/lib/channels/archived";
import { CHANNEL_PROVIDER_UAZAPI } from "@/lib/channels/capabilities";
import { resolveUazapiCreds } from "@/lib/channels/uazapi/credentials";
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

export interface FonteDoWhatsApp {
  id: string;
  organization_id: string;
  channel_session_id: string;
  ativo: boolean;
  falhas_seguidas: number;
}

const COLUNAS_DA_FONTE = "id,organization_id,channel_session_id,ativo,falhas_seguidas";

export async function lerFonteDoWhatsApp(admin: SupabaseClient, orgId: string): Promise<FonteDoWhatsApp | null> {
  const { data, error } = await admin
    .from("catalog_whatsapp_sources")
    .select(COLUNAS_DA_FONTE)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw new Error(`catalogo_do_whatsapp_fonte: ${error.message}`);
  return (data as FonteDoWhatsApp | null) ?? null;
}

interface Conexao {
  id: string;
  status: string | null;
  phone_number: string | null;
  uazapi_instance_id: string | null;
}

/** A conexão desta empresa, deste canal e não arquivada — ou `null`. */
async function lerConexao(admin: SupabaseClient, orgId: string, id: string): Promise<Conexao | null> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id,status,phone_number,uazapi_instance_id")
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("provider", CHANNEL_PROVIDER_UAZAPI)
    .is(ARCHIVED_AT, null)
    .maybeSingle();
  if (error) throw new Error(`catalogo_do_whatsapp_conexao: ${error.message}`);
  return (data as Conexao | null) ?? null;
}

export interface PedidoDaRodada {
  orgId: string;
  conexaoId: string;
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
  const conexao = await lerConexao(admin, orgId, pedido.conexaoId);
  if (!conexao?.uazapi_instance_id) return { ok: false, motivo: t(MOTIVO_DA_LEITURA.semConexao) };
  if (conexao.status !== "WORKING") return { ok: false, motivo: t(MOTIVO_DA_LEITURA.desconectado) };
  const creds = await resolveUazapiCreds(admin, {
    organizationId: orgId,
    instanceId: conexao.uazapi_instance_id,
  });
  if (!creds) return { ok: false, motivo: t(MOTIVO_DA_LEITURA.desconectado) };

  const leitura = await lerCatalogoDoWhatsApp(creds, conexao.phone_number ?? "", {
    sinal: AbortSignal.timeout(Math.max(0, pedido.prazoFinal - Date.now())),
    ...(pedido.buscar ? { buscar: pedido.buscar } : {}),
  });
  if (!leitura.ok) return { ok: false, motivo: t(leitura.motivo) };

  const catalogo = await lerProdutosDoFeed(admin, orgId, ORIGEM_DO_WHATSAPP);
  if (!catalogo.ok) throw new Error(`catalogo_do_whatsapp_produtos: ${catalogo.erro}`);
  const moeda = await moedaDaOrganizacao(admin, orgId);
  const adaptado = adaptarCatalogo(leitura.produtos, { moeda, t });
  const troca = fonte?.channel_session_id !== conexao.id;
  const plano = planejarRodada(adaptado.registros, {
    existentes: catalogo.produtos,
    origem: ORIGEM_DO_WHATSAPP,
    recusados: adaptado.recusados,
    trocaDeFonte: troca,
    moeda,
    t,
  });
  return {
    ok: true,
    rodada: { conexaoId: conexao.id, plano, troca, moeda, urls: adaptado.urls, nomes: adaptado.nomes },
  };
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

/** Ids por consulta: a lista vai na URL do PostgREST. */
const IDS_POR_VEZ = 100;

function bancoDaEmpresa(admin: SupabaseClient, orgId: string, t: (texto: string) => string): BancoDoFeed {
  const motivo = (erro: { code?: string; message: string }): string => {
    if (erro.code === "23505") return t("já existe outro produto com este código no catálogo do CRM");
    logger.warn("[catalogo-do-whatsapp] produto não gravado", { organization_id: orgId, erro: erro.message });
    return t("não foi possível gravar este produto");
  };
  return {
    criar: async (linha: LinhaDoProduto) => {
      const { error } = await admin.from("catalog_products").insert({ ...linha, organization_id: orgId });
      return error ? motivo(error) : null;
    },
    atualizar: async (id: string, campos: CamposDoUpdate) => {
      const { error } = await admin
        .from("catalog_products")
        .update(campos)
        .eq("id", id)
        .eq("organization_id", orgId)
        .eq("origem", ORIGEM_DO_WHATSAPP);
      return error ? motivo(error) : null;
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
  opcoes: Pick<PedidoDaRodada, "orgId" | "t" | "requestId" | "prazoFinal" | "rede"> & { maximoDeFotos: number },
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
        { organization_id: orgId, channel_session_id: rodada.conexaoId, ativo: true, falhas_seguidas: 0, ultimo_erro: null },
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
  const { error } = await admin
    .from("catalog_whatsapp_sources")
    .update({
      ativo: true,
      ultima_leitura_em: new Date().toISOString(),
      ultimo_resumo: { ...resumo },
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
