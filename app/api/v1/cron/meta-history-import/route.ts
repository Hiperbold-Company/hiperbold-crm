/**
 * meta-history-import — importa os lotes do histórico do app WhatsApp Business (coexistência, D-172).
 *
 * A rota do webhook Meta só GUARDA cada lote do campo `history` em `meta_historico_lotes` (a Meta
 * manda capturar antes de processar, e a sincronização só pode ser pedida uma vez). Este cron lê os
 * pendentes, do mais antigo para o mais novo, e os grava como histórico importado
 * (`lib/channels/meta/historico-rodada.ts`): conversas encerradas, sem acordar o agente.
 *
 * - Teto por chamada (`LOTE`) e por tempo (`PRAZO_MS`): lote grande que não termina volta a ser
 *   retomado na chamada seguinte, sem contar tentativa (repetir é idempotente pelo `external_id`).
 * - Reivindicação por update condicional em `trava_ate`: duas chamadas simultâneas não processam o
 *   mesmo lote. Se o processo morrer, a trava vence em `TRAVA_MS`.
 * - Lote com erro: `tentativas` + 1 e o erro curto; na `MAX_TENTATIVAS`ª desiste (processado com o
 *   erro) e loga sem dado pessoal.
 * - Lote terminado: o `payload` (conversa crua de cliente) é esvaziado; sobra o resumo em `resultado`.
 * - Empresa parada fica de fora (o lote espera a reativação).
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
import { processarLoteDoHistorico, type ResultadoDoLote } from "@/lib/channels/meta/historico-rodada";
import { logger } from "@/lib/logger";
import { STATUS_OPERANTE, ehOperante, statusDaOrgEmbutida } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Lotes lidos por chamada. */
const LOTE = 10;
/** Tempo de trabalho por chamada: abaixo do `-m 60` do agendador, com folga para o banco. */
const PRAZO_MS = 40_000;
/** Validade da reivindicação de um lote. */
const TRAVA_MS = 5 * 60_000;
/** Depois de tantas falhas, o lote é dado como perdido (com o erro guardado). */
export const MAX_TENTATIVAS = 5;

interface LinhaDoLote {
  id: string;
  organization_id: string;
  channel_session_id: string;
  phone_number_id: string | null;
  payload: unknown;
  tentativas: number;
  trava_ate: string | null;
  organizations?: { status?: string | null } | Array<{ status?: string | null }> | null;
}

function resumo(r: ResultadoDoLote): Record<string, unknown> {
  return {
    estado: r.estado,
    ...("tipo" in r ? { tipo: r.tipo } : {}),
    ...("progresso" in r ? { progresso: r.progresso, fase: r.fase } : {}),
    ...r.contagem,
  };
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const prazo = Date.now() + PRAZO_MS;
  const { data, error } = await admin
    .from("meta_historico_lotes")
    .select(
      "id, organization_id, channel_session_id, phone_number_id, payload, tentativas, trava_ate, organizations:organization_id!inner(status)",
    )
    .is("processado_em", null)
    .eq("organizations.status", STATUS_OPERANTE)
    .order("recebido_em", { ascending: true })
    .limit(LOTE);
  if (error) {
    logger.error("[meta-history-import] leitura falhou", { detail: error.message, requestId });
    return falhaInterna("internal_error", error, { requestId });
  }

  const lotes = ((data ?? []) as LinhaDoLote[]).filter((l) => ehOperante(statusDaOrgEmbutida(l.organizations)));
  let processados = 0;
  let incompletos = 0;
  let puladas = 0;
  let falhas = 0;

  for (const l of lotes) {
    if (Date.now() > prazo) break;
    const agora = new Date();
    if (l.trava_ate && Date.parse(l.trava_ate) > agora.getTime()) {
      puladas++;
      continue;
    }
    const { data: travou, error: erroDaTrava } = await admin
      .from("meta_historico_lotes")
      .update({ trava_ate: new Date(agora.getTime() + TRAVA_MS).toISOString() } as never)
      .eq("id", l.id)
      .eq("organization_id", l.organization_id)
      .is("processado_em", null)
      .or(`trava_ate.is.null,trava_ate.lt.${agora.toISOString()}`)
      .select("id");
    if (erroDaTrava || (travou ?? []).length === 0) {
      puladas++;
      continue;
    }

    try {
      const r = await processarLoteDoHistorico(admin, l, { prazo });
      if (r.estado === "incompleto") {
        incompletos++;
        await admin
          .from("meta_historico_lotes")
          .update({ trava_ate: null, resultado: resumo(r) } as never)
          .eq("id", l.id)
          .eq("organization_id", l.organization_id);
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
      const tentativas = (l.tentativas ?? 0) + 1;
      const desistiu = tentativas >= MAX_TENTATIVAS;
      const detalhe = (err instanceof Error ? err.message : "erro").slice(0, 300);
      await admin
        .from("meta_historico_lotes")
        .update({
          tentativas,
          erro: detalhe,
          trava_ate: null,
          ...(desistiu ? { processado_em: new Date().toISOString() } : {}),
        } as never)
        .eq("id", l.id)
        .eq("organization_id", l.organization_id);
      const contexto = { lote_id: l.id, organization_id: l.organization_id, tentativas, detail: detalhe, requestId };
      if (desistiu) logger.error("[meta-history-import] lote dado como perdido", contexto);
      else logger.warn("[meta-history-import] lote falhou", contexto);
    }
  }

  return ok({ encontrados: lotes.length, processados, incompletos, puladas, falhas }, { requestId });
}

export const GET = handle;
export const POST = handle;
