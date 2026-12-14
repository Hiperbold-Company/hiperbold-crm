/**
 * GET/POST /api/v1/cron/catalog-feed-sync — o catálogo da revenda se atualiza
 * sozinho (#3587, fatia 2).
 *
 * ─── O que este cron faz ────────────────────────────────────────────────────
 *
 * Para cada fonte ATIVA de `catalog_feed_sources`, busca o feed que a revenda
 * publica, planeja a rodada (`lib/catalogo/feed.ts`) e aplica
 * (`lib/catalogo/feed-aplicacao.ts`): cria o que é novo, atualiza o que mudou e
 * marca `ativo = false` no que saiu do feed. É o mesmo caminho da rota
 * `POST /api/v1/products/feed` com `dry_run: false` — a rota é a interface, o
 * cron é a mesma regra sem ninguém clicar.
 *
 * ─── Três regras que valem mais que a conveniência ──────────────────────────
 *
 * 1. **O portão vem ANTES de qualquer leitura** (`recursoOcioso`). Instalação
 *    sem fonte é o caso normal — a maioria não tem revenda com feed — e uma
 *    ida ao PostgREST por batida só para descobrir que a tabela está vazia é
 *    exatamente o custo que o #3731 mediu (o piso ocioso). O predicado do
 *    portão é "existe fonte ativa", que é MAIS LARGO que o da rodada (ele não
 *    filtra organização operante): fechar o portão com fonte na fila seria o
 *    defeito que o portão existe para não ter.
 *
 * 2. **Fonte que falhou não desfaz as outras.** Origem fora do ar, JSON torto,
 *    recusa de SSRF: a fonte é reportada e o laço continua. Um feed com defeito
 *    não pode deixar o catálogo de outra organização parado.
 *
 * 3. **Nada é apagado.** Item que saiu do feed vira `ativo = false`; histórico
 *    de conversa e proposta continuam apontando para a linha.
 *
 * ─── Módulo opcional de TABELA (ADR-0002, migration 1140) ───────────────────
 *
 * O módulo `catalogo_por_feed` é conferido DENTRO de `sincronizarFontes`, antes
 * de ler qualquer fonte: é ali que mora o efeito (buscar URL de fora, gravar no
 * catálogo), e o portão no ponto de execução vale para quem chamar a função,
 * não só para esta rota. Sem o módulo instalado e ativo na instância, nenhuma
 * fonte é lida — nem a de quem configurou o feed antes de o módulo ser
 * desligado em /admin/modulos.
 *
 * Por empresa (o #4871 do oficial, adaptado): o fork não tem
 * `organization_modules`. A fonte da empresa PARADA (suspensa, redigida ou
 * arquivada) não é lida nem tocada; a empresa operante decide pela própria fonte
 * (`ativo`).
 *
 * ─── Falha repetida não fica muda ───────────────────────────────────────────
 *
 * Toda rodada grava o desfecho na própria fonte (`ultimo_resumo`,
 * `falhas_seguidas`, `ultimo_erro`), que a tela de Produtos mostra. Na
 * `LIMITE_DE_FALHAS`-ésima falha seguida abre UM aviso na Central; a primeira
 * rodada que dá certo zera a conta e resolve o aviso.
 *
 * Auth: mesmo contrato dos demais crons (Bearer `INTERNAL_CRON_SECRET` |
 * `INTERNAL_SECRET`, fail-closed) — `lib/auth/cron-auth.ts`.
 *
 * ─── Uma batida por vez, e com orçamento ────────────────────────────────────
 *
 * A batida inteira roda sob um advisory lock (`comTravaDaRodada`): se outra
 * ainda está rodando, esta sai com `pulado: "rodada_em_andamento"`. Cada fonte
 * tem prazo e teto de fotos próprios (`PRAZO_POR_FONTE_MS`,
 * `MAXIMO_DE_FOTOS_POR_FONTE`; o que não coube fica adiado), e a batida tem o
 * seu (`PRAZO_DA_BATIDA_MS`, abaixo do `-m 120` do agendador). As fontes são
 * lidas da leitura mais antiga para a mais nova, então a que ficou de fora por
 * falta de tempo é a primeira da batida seguinte.
 *
 * Auditoria: uma linha POR FONTE que mudou o catálogo, com a organização dela.
 *
 * NOTA DE DEPLOY: o agendamento vive em `docker/scheduler/entrypoint.sh`
 * (serviço `scheduler` do compose), como os outros crons. Cadência de 2 em 2
 * horas: catálogo de revenda muda no ritmo do estoque, e preço errado por duas
 * horas é recuperável — 96 buscas por dia no site da revenda seriam abuso sem
 * ganho.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { autorizaCron } from "@/lib/auth/cron-auth";
import {
  FORMATOS_DO_FEED,
  lerFeed,
  MAXIMO_DE_ITENS,
  motivoDeItensDemais,
  type FormatoDoFeed,
  planejarRodada,
  resumoDoPlano,
} from "@/lib/catalogo/feed";
import { aplicarPlano, type BancoDoFeed, type CamposDoUpdate, type LinhaDoProduto } from "@/lib/catalogo/feed-aplicacao";
import { REF_DO_AVISO } from "@/lib/catalogo/fonte-do-feed";
import { comTravaDaRodada } from "@/lib/catalogo/trava-da-rodada";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { catalogoPorFeedInstalado } from "@/lib/catalogo/modulo-do-feed";
import { STATUS_OPERANTE, ehOperante, statusDaOrgEmbutida } from "@/lib/organizacao/operante";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** O teto de fontes por batida — uma por organização, e o cron não é um varredor. */
const MAXIMO_DE_FONTES = 200;

/** Na 3ª rodada seguida sem conseguir ler o feed (6 h), abre aviso na Central. */
export const LIMITE_DE_FALHAS = 3;

/** Uma fonte: a busca do feed e as fotos juntas. */
export const PRAZO_POR_FONTE_MS = 45_000;

/** Downloads de foto por fonte numa batida; o resto fica adiado para a próxima. */
export const MAXIMO_DE_FOTOS_POR_FONTE = 50;

/** A batida inteira, abaixo do `-m 120` do agendador (`docker/scheduler/entrypoint.sh`). */
export const PRAZO_DA_BATIDA_MS = 100_000;


/**
 * O que roda DEPOIS do portão do piso ocioso, na ordem do arquivo — lido pelo
 * `tests/unit/cron-passa-pelo-portao.test.ts`. Aqui o passo é a rodada inteira:
 * o `try` que lê as fontes, busca os feeds e aplica. É o desenho, não descuido:
 * sem fonte ativa a batida sai antes, e é justamente o custo que o portão evita.
 */
const PASSOS_DEPOIS_DO_PORTAO = ["try"] as const;
void PASSOS_DEPOIS_DO_PORTAO;

interface FonteDoFeed {
  id: string;
  organization_id: string;
  falhas_seguidas: number;
  url: string;
  formato: FormatoDoFeed;
  mapeamento: Record<string, string>;
  organizations?: { status?: string | null } | Array<{ status?: string | null }> | null;
}

export interface ResultadoDaFonte {
  organization_id: string;
  criados: number;
  atualizados: number;
  desativados: number;
  inalterados: number;
  erros: number;
  /** Itens que não couberam no orçamento da fonte; ficam para a próxima batida. */
  adiados?: number;
  falhou?: string;
  /** A fonte não foi lida nesta batida (sem tempo): nada gravado, ela é a primeira da próxima. */
  pulada?: "sem_tempo_na_batida";
}

/**
 * Separado do handler para o teste exercitar a REGRA sem montar auth — mesmo
 * padrão de `sync-model-catalog`/`recover-stuck-messages`.
 *
 * Recebe o admin client como argumento: é o que deixa o teste injetar um banco
 * de mentira e contar escritas sem tocar em RLS.
 */
export async function sincronizarFontes(
  admin: ReturnType<typeof createAdminClient>,
  opcoes: { requestId?: string; prazoDaBatida?: number } = {},
): Promise<ResultadoDaFonte[] | null> {
  const requestId = opcoes.requestId ?? randomUUID();
  const fimDaBatida = Date.now() + (opcoes.prazoDaBatida ?? PRAZO_DA_BATIDA_MS);
  // O TETO, antes de ler qualquer fonte. `null` = a INSTALAÇÃO não tem o módulo,
  // e a rodada inteira sai sem consultar nada. A exceção da empresa é perguntada
  // no laço, com o `organization_id` da própria fonte — o servidor é teto, a
  // linha da empresa tira (a mesma ordem de `modulosLigados`).
  if (!(await catalogoPorFeedInstalado(admin))) return null;

  const { data: fontes, error } = await admin
    .from("catalog_feed_sources")
    .select("id,organization_id,url,formato,mapeamento,falhas_seguidas,organizations:organization_id!inner(status)")
    .eq("ativo", true)
    // Organização parada sai no banco, ANTES do limit — senão ela ocuparia o lote.
    .eq("organizations.status", STATUS_OPERANTE)
    // A mais antiga primeiro: a que ficou de fora (teto ou tempo) é a primeira da próxima batida.
    .order("ultima_leitura_em", { ascending: true, nullsFirst: true })
    .limit(MAXIMO_DE_FONTES);
  if (error) throw new Error(`fonte_do_catalogo_leitura_falhou: ${error.message}`);

  const resultados: ResultadoDaFonte[] = [];
  const lista = (fontes ?? []) as unknown as FonteDoFeed[];

  // Organização parada (suspensa, redigida ou arquivada) não gasta nem sai para
  // a internet: a régua é a mesma dos outros crons (`lib/organizacao/operante`).
  // A fonte continua na fila — a organização pode voltar a operar —, só não é
  // lida nesta batida, e a rodada diz por quê no resumo.
  for (const fonte of lista) {
    // Cinto: o filtro do banco já tirou as paradas; isto cobre embed ausente ou status inesperado.
    if (!ehOperante(statusDaOrgEmbutida(fonte.organizations))) {
      resultados.push({
        organization_id: fonte.organization_id,
        criados: 0,
        atualizados: 0,
        desativados: 0,
        inalterados: 0,
        erros: 0,
        falhou: "organizacao_parada",
      });
      continue;
    }
    const resumo: ResultadoDaFonte = {
      organization_id: fonte.organization_id,
      criados: 0,
      atualizados: 0,
      desativados: 0,
      inalterados: 0,
      erros: 0,
    };
    // Sem tempo na batida: nada é lido nem gravado — `ultima_leitura_em` fica como está, e a fonte
    // é a primeira da próxima.
    if (Date.now() >= fimDaBatida) {
      resultados.push({ ...resumo, pulada: "sem_tempo_na_batida" });
      continue;
    }
    const prazoFinal = Math.min(Date.now() + PRAZO_POR_FONTE_MS, fimDaBatida);

    try {
      const remoto = await buscarFeedDaUrl(fonte.url, {
        sinal: AbortSignal.timeout(Math.max(0, prazoFinal - Date.now())),
      });
      if (!remoto.ok) throw new Error(remoto.motivo);

      // A fonte grava o que a rota validou; o que o código não conhece cai no JSON,
      // o formato de antes do campo existir.
      const formato = FORMATOS_DO_FEED.find((conhecido) => conhecido === fonte.formato) ?? "json";
      const leitura = lerFeed(remoto.texto, formato);
      if (!leitura.ok) throw new Error(leitura.motivo);
      // Recusa, nunca corte (o item cortado pareceria "saiu do feed" e seria desativado): é
      // falha da fonte, pelo mesmo caminho do feed inválido.
      if (leitura.registros.length > MAXIMO_DE_ITENS) throw new Error(motivoDeItensDemais());

      const catalogo = await lerProdutosDoFeed(admin, fonte.organization_id);
      if (!catalogo.ok) throw new Error(catalogo.erro);

      const moeda = await moedaDaOrganizacao(admin, fonte.organization_id);

      const plano = planejarRodada(leitura.registros, {
        existentes: catalogo.produtos,
        mapeamento: fonte.mapeamento ?? {},
        formato: leitura.formato,
        moeda,
      });
      // Trava da desativação (feed sem item reconhecível, ou mais da metade fora
      // de linha): nada é aplicado e a rodada é FALHA — conta para o aviso.
      if (plano.recusa) throw new Error(plano.recusa);
      const contagem = resumoDoPlano(plano);

      const banco: BancoDoFeed = {
        criar: async (linha: LinhaDoProduto) => {
          // O tenant vai EXPLÍCITO no payload, resolvido da fonte (não do plano):
          // o service role contorna a RLS por desenho, então o `organization_id`
          // é a única coisa que impede a linha de nascer no tenant errado.
          const { error: erroInsert } = await admin
            .from("catalog_products")
            .insert({ ...linha, organization_id: fonte.organization_id });
          return erroInsert ? erroInsert.message : null;
        },
        atualizar: async (id: string, campos: CamposDoUpdate) => {
          const { error: erroUpdate } = await admin
            .from("catalog_products")
            .update(campos)
            .eq("id", id)
            .eq("organization_id", fonte.organization_id);
          return erroUpdate ? erroUpdate.message : null;
        },
        desativar: async (ids: readonly string[]) => {
          const { error: erroDesativar } = await admin
            .from("catalog_products")
            .update({ ativo: false })
            .in("id", [...ids])
            .eq("organization_id", fonte.organization_id);
          return erroDesativar ? erroDesativar.message : null;
        },
      };

      const aplicado = await aplicarPlano(banco, plano, {
        orgId: fonte.organization_id,
        moeda,
        t: (texto) => texto,
        requestId,
        prazoFinal,
        maximoDeFotos: MAXIMO_DE_FOTOS_POR_FONTE,
      });

      Object.assign(resumo, {
        criados: aplicado.criados.length,
        atualizados: aplicado.atualizados.length,
        desativados: aplicado.desativados.length,
        inalterados: contagem.inalterados,
        erros: contagem.erros + aplicado.falhas.length,
        adiados: aplicado.adiados.length,
      });

      // O resumo é o que o operador olha quando o catálogo parece parado.
      await admin
        .from("catalog_feed_sources")
        .update({ ultima_leitura_em: new Date().toISOString(), ultimo_resumo: resumo, falhas_seguidas: 0, ultimo_erro: null })
        .eq("organization_id", fonte.organization_id);
      if ((fonte.falhas_seguidas ?? 0) >= LIMITE_DE_FALHAS) await resolverAviso(admin, fonte);
      // Uma linha por fonte que MUDOU o catálogo, na organização dela; rodada sem efeito não audita.
      if (resumo.criados + resumo.atualizados + resumo.desativados > 0) {
        void audit({
          organizationId: fonte.organization_id,
          action: "catalog_products.synced_from_feed",
          resourceType: "catalog_products",
          requestId,
          bypassedRls: true,
          metadata: {
            origem: "cron",
            criados: resumo.criados,
            atualizados: resumo.atualizados,
            desativados: resumo.desativados,
            inalterados: resumo.inalterados,
            erros: resumo.erros,
            adiados: resumo.adiados ?? 0,
          },
        });
      }
      resultados.push(resumo);
    } catch (erro) {
      // Fonte com defeito não desfaz as outras: registra e segue.
      const detalhe = erro instanceof Error ? erro.message : String(erro);
      logger.warn("[catalog-feed-sync] fonte falhou", {
        organization_id: fonte.organization_id,
        erro: detalhe.slice(0, 300),
      });
      const falhou = { ...resumo, falhou: detalhe.slice(0, 300) };
      const falhas = (fonte.falhas_seguidas ?? 0) + 1;
      const { error: erroDoRastro } = await admin
        .from("catalog_feed_sources")
        .update({
          ultima_leitura_em: new Date().toISOString(),
          ultimo_resumo: falhou,
          falhas_seguidas: falhas,
          ultimo_erro: falhou.falhou,
        })
        .eq("organization_id", fonte.organization_id);
      if (erroDoRastro) {
        logger.error("[catalog-feed-sync] não gravou a falha na fonte", {
          organization_id: fonte.organization_id,
          erro: erroDoRastro.message,
        });
      }
      // Na travessia exata do limite: um aviso por sequência de falhas, não um por batida.
      if (falhas === LIMITE_DE_FALHAS) await abrirAviso(admin, fonte, falhou.falhou);
      resultados.push(falhou);
    }
  }

  return resultados;
}

async function abrirAviso(
  admin: ReturnType<typeof createAdminClient>,
  fonte: FonteDoFeed,
  motivo: string,
): Promise<void> {
  const { error } = await admin.from("agent_inbox_items").insert({
    organization_id: fonte.organization_id,
    kind: "other",
    severity: "warn",
    status: "open",
    ref_kind: REF_DO_AVISO,
    ref_id: fonte.id,
    title: "O catálogo por feed não está sincronizando",
    body:
      `As últimas ${LIMITE_DE_FALHAS} tentativas de ler o feed da revenda falharam, então preços e produtos ` +
      `podem estar desatualizados. Último motivo: ${motivo}. Confira o endereço em Produtos; nada foi ` +
      "desativado por causa da falha, e o aviso some sozinho na primeira leitura que der certo.",
  });
  if (error) {
    logger.error("[catalog-feed-sync] aviso de falha repetida não abriu", {
      organization_id: fonte.organization_id,
      erro: error.message,
    });
  }
}

async function resolverAviso(admin: ReturnType<typeof createAdminClient>, fonte: FonteDoFeed): Promise<void> {
  const { error } = await admin
    .from("agent_inbox_items")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("organization_id", fonte.organization_id)
    .eq("ref_kind", REF_DO_AVISO)
    .eq("ref_id", fonte.id)
    .eq("status", "open");
  if (error) {
    logger.warn("[catalog-feed-sync] aviso de falha repetida não foi resolvido", {
      organization_id: fonte.organization_id,
      erro: error.message,
    });
  }
}

async function handler(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("unauthorized", "cron secret ausente ou inválido", 401, { requestId });
  }

  // ─── O PORTÃO, ANTES DE QUALQUER LEITURA ──────────────────────────────────
  // Sem fonte ativa, esta batida não faz requisição nenhuma ao PostgREST.
  if (await recursoOcioso("catalogo_do_feed")) {
    return ok({ pulado: "recurso_ocioso" }, { requestId });
  }

  try {
    const admin = createAdminClient();
    const rodada = await comTravaDaRodada(getRequestPool(), () => sincronizarFontes(admin, { requestId }));
    if (rodada.ocupado) return ok({ pulado: "rodada_em_andamento" }, { requestId });
    const fontes = rodada.valor;
    if (fontes === null) return ok({ pulado: "modulo_desligado" }, { requestId });
    const total = fontes.reduce(
      (soma, fonte) => ({
        criados: soma.criados + fonte.criados,
        atualizados: soma.atualizados + fonte.atualizados,
        desativados: soma.desativados + fonte.desativados,
        inalterados: soma.inalterados + fonte.inalterados,
        erros: soma.erros + fonte.erros,
      }),
      { criados: 0, atualizados: 0, desativados: 0, inalterados: 0, erros: 0 },
    );

    // A auditoria é por fonte, dentro de `sincronizarFontes`, com a organização de cada uma.
    logger.info("[catalog-feed-sync] concluído", { fontes: fontes.length, ...total, request_id: requestId });

    return ok({ fontes }, { requestId });
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    logger.error("[catalog-feed-sync] falhou", { error: detalhe, request_id: requestId });
    return fail("cron_failed", detalhe, 500, { requestId });
  }
}

export const GET = handler;
export const POST = handler;
