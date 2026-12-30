/**
 * GET/POST /api/v1/cron/catalog-whatsapp-sync — o catálogo do WhatsApp chega ao CRM sozinho.
 *
 * Para cada fonte ATIVA de `catalog_whatsapp_sources` (uma por empresa), lê o catálogo do número
 * conectado e aplica a rodada de `lib/catalogo/whatsapp-rodada.ts` — a mesma do botão "Sincronizar
 * agora" da tela de Produtos. Irmão de `catalog-feed-sync`, com as mesmas regras:
 *
 *  1. O portão do piso ocioso vem ANTES de qualquer leitura, e o módulo é conferido de novo dentro
 *     de `sincronizarCatalogos`, onde mora o efeito.
 *  2. Fonte que falhou não desfaz as outras, e falha não desativa produto nenhum.
 *  3. Na `LIMITE_DE_FALHAS`-ésima falha seguida abre UM aviso na Central; o acerto o resolve.
 *  4. Uma rodada por empresa de cada vez: a trava é a da tela, e a empresa ocupada é pulada sem
 *     gravar nada. A fonte é relida DENTRO da trava, porque a pessoa pode ter trocado o número ou
 *     desligado enquanto a batida andava.
 *  5. Prazo por fonte e por batida, e teto de fotos: o que não coube fica para a próxima. A leitura
 *     mais antiga vai primeiro.
 *
 * Auth: Bearer `INTERNAL_CRON_SECRET` | `INTERNAL_SECRET` (`lib/auth/cron-auth.ts`). Agendado de
 * hora em hora em `docker/scheduler/entrypoint.sh`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { catalogoDoWhatsAppInstalado } from "@/lib/catalogo/modulo-do-whatsapp";
import { chaveDaTravaDoWhatsApp, comTravaDaRodada } from "@/lib/catalogo/trava-da-rodada";
import {
  aplicarRodada,
  type FonteDoWhatsApp,
  lerFonteDoWhatsApp,
  prepararRodada,
  REF_DO_AVISO_DO_WHATSAPP,
  type ResumoDaRodada,
} from "@/lib/catalogo/whatsapp-rodada";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";
import { ehOperante, STATUS_OPERANTE, statusDaOrgEmbutida } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const MAXIMO_DE_FONTES = 200;
/** Na 3ª rodada seguida sem conseguir ler (3 h), abre aviso na Central. */
const LIMITE_DE_FALHAS = 3;
/** Uma fonte: a leitura e as fotos juntas. */
const PRAZO_POR_FONTE_MS = 60_000;
const MAXIMO_DE_FOTOS_POR_FONTE = 50;
/** A batida inteira, abaixo do `-m 120` do agendador. */
const PRAZO_DA_BATIDA_MS = 100_000;

/** Lido por `tests/unit/cron-passa-pelo-portao.test.ts`: a rodada inteira só roda com o módulo ativo. */
const PASSOS_DEPOIS_DO_PORTAO = ["try"] as const;
void PASSOS_DEPOIS_DO_PORTAO;

type Admin = ReturnType<typeof createAdminClient>;

export type ResultadoDaFonte = { organization_id: string } & (
  | { pulada: "sem_tempo_na_batida" | "rodada_em_andamento" | "fonte_desligada" | "organizacao_parada" }
  | { falhou: string }
  | ResumoDaRodada
);

/** `null` = a instalação não tem o módulo, e nada foi lido. */
export async function sincronizarCatalogos(
  admin: Admin,
  opcoes: { requestId: string; prazoDaBatida?: number },
): Promise<ResultadoDaFonte[] | null> {
  const fimDaBatida = Date.now() + (opcoes.prazoDaBatida ?? PRAZO_DA_BATIDA_MS);
  if (!(await catalogoDoWhatsAppInstalado(admin))) return null;

  const { data, error } = await admin
    .from("catalog_whatsapp_sources")
    .select("organization_id,organizations:organization_id!inner(status)")
    .eq("ativo", true)
    .eq("organizations.status", STATUS_OPERANTE)
    .order("ultima_leitura_em", { ascending: true, nullsFirst: true })
    .limit(MAXIMO_DE_FONTES);
  if (error) throw new Error(`catalogo_do_whatsapp_leitura_das_fontes: ${error.message}`);

  const resultados: ResultadoDaFonte[] = [];
  for (const linha of data ?? []) {
    const orgId = linha.organization_id;
    // Cinto: o filtro do banco já tirou as paradas.
    if (!ehOperante(statusDaOrgEmbutida(linha.organizations))) {
      resultados.push({ organization_id: orgId, pulada: "organizacao_parada" });
      continue;
    }
    if (Date.now() >= fimDaBatida) {
      resultados.push({ organization_id: orgId, pulada: "sem_tempo_na_batida" });
      continue;
    }
    const prazoFinal = Math.min(Date.now() + PRAZO_POR_FONTE_MS, fimDaBatida);
    try {
      const rodada = await comTravaDaRodada(
        getRequestPool(),
        () => sincronizarFonte(admin, orgId, { requestId: opcoes.requestId, prazoFinal }),
        chaveDaTravaDoWhatsApp(orgId),
      );
      resultados.push(
        rodada.ocupado ? { organization_id: orgId, pulada: "rodada_em_andamento" } : rodada.valor,
      );
    } catch (erro) {
      logger.error("[catalog-whatsapp-sync] fonte não processada", {
        organization_id: orgId,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
      resultados.push({ organization_id: orgId, falhou: "erro_interno" });
    }
  }
  return resultados;
}

/** Uma empresa, com a trava dela na mão. */
async function sincronizarFonte(
  admin: Admin,
  orgId: string,
  opcoes: { requestId: string; prazoFinal: number },
): Promise<ResultadoDaFonte> {
  const fonte = await lerFonteDoWhatsApp(admin, orgId);
  if (!fonte?.ativo) return { organization_id: orgId, pulada: "fonte_desligada" };

  const contexto = { ...opcoes, orgId, t: (texto: string) => texto };
  let motivo: string;
  try {
    const preparo = await prepararRodada(admin, fonte, { ...contexto, conexaoId: fonte.channel_session_id });
    if (preparo.ok && !preparo.rodada.plano.recusa) {
      const { resumo } = await aplicarRodada(admin, preparo.rodada, {
        ...contexto,
        maximoDeFotos: MAXIMO_DE_FOTOS_POR_FONTE,
      });
      // Rodada sem efeito no catálogo não audita.
      if (resumo.criados + resumo.atualizados + resumo.desativados > 0) {
        void audit({
          organizationId: orgId,
          action: "catalog_products.synced_from_whatsapp",
          resourceType: "catalog_products",
          requestId: opcoes.requestId,
          bypassedRls: true,
          metadata: { origem: "cron", channel_session_id: fonte.channel_session_id, ...resumo },
        });
      }
      return { organization_id: orgId, ...resumo };
    }
    motivo = preparo.ok ? preparo.rodada.plano.recusa! : preparo.motivo;
  } catch (erro) {
    logger.error("[catalog-whatsapp-sync] rodada falhou", {
      organization_id: orgId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    motivo = "a sincronização falhou por um erro interno — a próxima leitura tenta de novo";
  }
  await registrarFalha(admin, fonte, motivo);
  return { organization_id: orgId, falhou: motivo };
}

async function registrarFalha(admin: Admin, fonte: FonteDoWhatsApp, motivo: string): Promise<void> {
  const falhas = fonte.falhas_seguidas + 1;
  const { error } = await admin
    .from("catalog_whatsapp_sources")
    .update({ ultima_leitura_em: new Date().toISOString(), falhas_seguidas: falhas, ultimo_erro: motivo })
    .eq("organization_id", fonte.organization_id);
  if (error) {
    logger.error("[catalog-whatsapp-sync] não gravou a falha na fonte", {
      organization_id: fonte.organization_id,
      erro: error.message,
    });
  }
  // Na travessia exata do limite: um aviso por sequência de falhas, não um por batida.
  if (falhas !== LIMITE_DE_FALHAS) return;
  const { error: erroDoAviso } = await admin.from("agent_inbox_items").insert({
    organization_id: fonte.organization_id,
    kind: "other",
    severity: "warn",
    status: "open",
    ref_kind: REF_DO_AVISO_DO_WHATSAPP,
    ref_id: fonte.id,
    title: "O catálogo do WhatsApp não está sincronizando",
    body:
      `As últimas ${LIMITE_DE_FALHAS} tentativas de ler o catálogo do WhatsApp falharam, então preços e produtos ` +
      `podem estar desatualizados. Último motivo: ${motivo}. Confira em Produtos; nada foi desativado por ` +
      "causa da falha, e o aviso some sozinho na primeira leitura que der certo.",
  });
  if (erroDoAviso) {
    logger.error("[catalog-whatsapp-sync] aviso de falha repetida não abriu", {
      organization_id: fonte.organization_id,
      erro: erroDoAviso.message,
    });
  }
}

async function handler(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("unauthorized", "cron secret ausente ou inválido", 401, { requestId });
  }

  if (await recursoOcioso("catalogo_do_whatsapp")) {
    return ok({ pulado: "recurso_ocioso" }, { requestId });
  }

  try {
    const fontes = await sincronizarCatalogos(createAdminClient(), { requestId });
    if (fontes === null) return ok({ pulado: "modulo_desligado" }, { requestId });
    logger.info("[catalog-whatsapp-sync] concluído", { fontes: fontes.length, request_id: requestId });
    return ok({ fontes }, { requestId });
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    logger.error("[catalog-whatsapp-sync] falhou", { error: detalhe, request_id: requestId });
    return fail("cron_failed", detalhe, 500, { requestId });
  }
}

export const GET = handler;
export const POST = handler;
