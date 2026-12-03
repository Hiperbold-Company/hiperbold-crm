/**
 * meta-history-import — importa os lotes do histórico do app WhatsApp Business (coexistência, D-172).
 *
 * A rota do webhook Meta só GUARDA cada lote do campo `history` em `meta_historico_lotes` (a Meta
 * manda capturar antes de processar, e a sincronização só pode ser pedida uma vez). Este cron lê os
 * pendentes, do mais antigo para o mais novo, e os grava como histórico importado
 * (`lib/channels/meta/historico-rodada.ts`): conversas encerradas, sem acordar o agente.
 *
 * - Justiça entre organizações: a fila é lida SEM o payload (até `JANELA` lotes), e a chamada
 *   pega no máximo UM lote por organização (o mais antigo dela), até `LOTE` lotes. Cada lote tem
 *   a sua fatia de tempo (`FATIA_MS`) dentro do prazo da chamada (`PRAZO_MS`): um lote de milhares
 *   de mensagens não segura a rodada das outras empresas.
 * - Lote que não termina na fatia guarda em `resultado.proximo` o índice da próxima conversa (ou
 *   mídia) e é retomado DALI na chamada seguinte. Se a fatia acabou sem avançar nada, conta como
 *   tentativa — um lote que nunca anda não fica preso na fila para sempre.
 * - Reivindicação por update condicional em `trava_ate`: duas chamadas simultâneas não processam o
 *   mesmo lote. Só depois de travar o payload é lido. Se o processo morrer, a trava vence em `TRAVA_MS`.
 * - Lote com erro: `tentativas` + 1 e o erro curto; na `MAX_TENTATIVAS`ª desiste (processado com o
 *   erro) e loga sem dado pessoal.
 * - Lote terminado OU abandonado: o `payload` (conversa crua de cliente) é esvaziado; sobram as
 *   contagens em `resultado`, o erro e o hash da captura. A poda por idade (30 dias) é do
 *   `data-retention` (`fn_podar_lotes_do_historico`).
 * - Empresa parada fica de fora (o lote espera a reativação, ou a poda).
 *
 * Auditoria só quando houve efeito: um `channel.history_imported` por lote importado (só
 * contagens) e `channel.history_sync_declined` na recusa da empresa. Chamada vazia não audita
 * (tests/unit/cron-audita-so-quando-ha-efeito.test.ts).
 *
 * Auth: Bearer INTERNAL_SECRET (fail-closed), igual aos demais crons.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import {
  processarLoteDoHistorico,
  umPorOrganizacao,
  type ResultadoDoLote,
} from "@/lib/channels/meta/historico-rodada";
import { logger } from "@/lib/logger";
import { STATUS_OPERANTE, ehOperante, statusDaOrgEmbutida } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Lotes processados por chamada (no máximo um por organização). */
const LOTE = 10;
/** Pendentes lidos (sem payload) para escolher um por organização. */
const JANELA = 50;
/** Tempo de trabalho por chamada: abaixo do `-m 60` do agendador, com folga para o banco. */
const PRAZO_MS = 40_000;
/** Fatia de cada lote dentro do prazo da chamada. */
const FATIA_MS = 12_000;
/** Validade da reivindicação de um lote. */
const TRAVA_MS = 5 * 60_000;
/** Depois de tantas falhas (ou fatias sem avanço), o lote é dado como perdido. */
const MAX_TENTATIVAS = 5;

interface LinhaDaFila {
  id: string;
  organization_id: string;
  channel_session_id: string;
  phone_number_id: string | null;
  tentativas: number;
  trava_ate: string | null;
  organizations?: { status?: string | null } | Array<{ status?: string | null }> | null;
}

function resumo(r: ResultadoDoLote): Record<string, unknown> {
  return {
    estado: r.estado,
    ...("tipo" in r ? { tipo: r.tipo } : {}),
    ...("progresso" in r ? { progresso: r.progresso, fase: r.fase } : {}),
    ...("proximo" in r ? { proximo: r.proximo } : {}),
    ...r.contagem,
  };
}

/** O índice de onde retomar, gravado pela fatia anterior. */
function proximoDe(resultado: unknown): number {
  const n = (resultado as { proximo?: unknown } | null)?.proximo;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const prazo = Date.now() + PRAZO_MS;
  // Sem o payload: a fila só escolhe. O payload é lido depois, do lote que esta chamada travou.
  const { data, error } = await admin
    .from("meta_historico_lotes")
    .select(
      "id, organization_id, channel_session_id, phone_number_id, tentativas, trava_ate, organizations:organization_id!inner(status)",
    )
    .is("processado_em", null)
    .eq("organizations.status", STATUS_OPERANTE)
    .order("recebido_em", { ascending: true })
    .limit(JANELA);
  if (error) {
    logger.error("[meta-history-import] leitura falhou", { detail: error.message, requestId });
    return falhaInterna("internal_error", error, { requestId });
  }

  const agoraDaFila = Date.now();
  const operantes = ((data ?? []) as LinhaDaFila[]).filter(
    (l) =>
      ehOperante(statusDaOrgEmbutida(l.organizations)) && !(l.trava_ate && Date.parse(l.trava_ate) > agoraDaFila),
  );
  const lotes = umPorOrganizacao(operantes, LOTE);
  let processados = 0;
  let incompletos = 0;
  let puladas = 0;
  let falhas = 0;

  for (const l of lotes) {
    if (Date.now() > prazo) break;
    const agora = new Date();
    const { data: travou, error: erroDaTrava } = await admin
      .from("meta_historico_lotes")
      .update({ trava_ate: new Date(agora.getTime() + TRAVA_MS).toISOString() } as never)
      .eq("id", l.id)
      .eq("organization_id", l.organization_id)
      .is("processado_em", null)
      .or(`trava_ate.is.null,trava_ate.lt.${agora.toISOString()}`)
      .select("payload, resultado");
    const travado = ((travou ?? []) as Array<{ payload: unknown; resultado: unknown }>)[0];
    if (erroDaTrava || !travado) {
      puladas++;
      continue;
    }

    const inicio = proximoDe(travado.resultado);
    const tentativasAntes = l.tentativas ?? 0;
    try {
      const r = await processarLoteDoHistorico(
        admin,
        { ...l, payload: travado.payload },
        { prazo: Math.min(prazo, Date.now() + FATIA_MS), inicio },
      );
      if (r.estado === "incompleto") {
        incompletos++;
        // Fatia sem avanço conta como tentativa: lote que nunca anda acaba desistido, não eterno.
        const semAvanco = r.proximo <= inicio;
        const tentativas = semAvanco ? tentativasAntes + 1 : tentativasAntes;
        const desistiu = tentativas >= MAX_TENTATIVAS;
        await admin
          .from("meta_historico_lotes")
          .update({
            trava_ate: null,
            resultado: resumo(r),
            tentativas,
            ...(desistiu
              ? { processado_em: new Date().toISOString(), erro: "sem_avanco", payload: {} }
              : {}),
          } as never)
          .eq("id", l.id)
          .eq("organization_id", l.organization_id);
        if (desistiu) {
          logger.error("[meta-history-import] lote sem avanço dado como perdido", {
            lote_id: l.id,
            organization_id: l.organization_id,
            requestId,
          });
        }
        continue;
      }
      processados++;
      await admin
        .from("meta_historico_lotes")
        .update({
          processado_em: new Date().toISOString(),
          trava_ate: null,
          erro: null,
          resultado: resumo(r),
          // A conversa crua sai do banco assim que foi importada.
          payload: {},
        } as never)
        .eq("id", l.id)
        .eq("organization_id", l.organization_id);
      if (r.tipo === "recusado") {
        void audit({
          action: "channel.history_sync_declined",
          organizationId: l.organization_id,
          resourceType: "channel_session",
          resourceId: l.channel_session_id,
          bypassedRls: true,
          metadata: { lote_id: l.id, codigo: r.codigo },
          requestId,
        });
      } else {
        void audit({
          action: "channel.history_imported",
          organizationId: l.organization_id,
          resourceType: "channel_session",
          resourceId: l.channel_session_id,
          bypassedRls: true,
          metadata: { lote_id: l.id, ...resumo(r) },
          requestId,
        });
      }
    } catch (err) {
      falhas++;
      const tentativas = tentativasAntes + 1;
      const desistiu = tentativas >= MAX_TENTATIVAS;
      const detalhe = (err instanceof Error ? err.message : "erro").slice(0, 300);
      await admin
        .from("meta_historico_lotes")
        .update({
          tentativas,
          erro: detalhe,
          trava_ate: null,
          // Desistiu: a conversa crua não fica guardada sem prazo — sobram o erro e as contagens.
          ...(desistiu ? { processado_em: new Date().toISOString(), payload: {} } : {}),
        } as never)
        .eq("id", l.id)
        .eq("organization_id", l.organization_id);
      const contexto = { lote_id: l.id, organization_id: l.organization_id, tentativas, detail: detalhe, requestId };
      if (desistiu) logger.error("[meta-history-import] lote dado como perdido", contexto);
      else logger.warn("[meta-history-import] lote falhou", contexto);
    }
  }

  return ok({ encontrados: operantes.length, escolhidos: lotes.length, processados, incompletos, puladas, falhas }, { requestId });
}

export const GET = handle;
export const POST = handle;
