/**
 * A DEMANDA RESPONDIDA FECHA SOZINHA (decisão do dono do produto, 08/12/2026).
 *
 * Quando a equipe — pessoa ou agente de IA — já respondeu a última mensagem do
 * cliente e o cliente fica 24 h sem escrever, a demanda fecha com o desfecho
 * `resolvida`. Se o cliente voltar depois, `fn_service_inbound` abre uma
 * demanda NOVA (o comportamento de sempre). O fechamento manual com outro
 * desfecho continua no PATCH de `/api/v1/demandas/[id]`.
 *
 * A regra inteira, o que conta como "a equipe respondeu" (campanha, automação e
 * aviso de sistema NÃO contam) e a trava contra a mensagem que chega no meio
 * moram em SQL: `fn_demanda_fechar_respondidas_sem_retorno` (migration 1210).
 * Esta rota só chama em lotes — a primeira rodada numa instalação antiga pode
 * achar muitas demandas vencidas, e o lote limitado não segura a trava de
 * nenhum contato por muito tempo.
 *
 * Organização parada fica de fora no próprio SQL (`fn_org_operante`).
 *
 * Rodada que não fechou nada não audita (CLAUDE.md §Audit log); a que fechou
 * deixa uma linha por organização, com as demandas fechadas.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Horas de silêncio do cliente depois da resposta da equipe (decisão do dono). */
const HORAS_SEM_RETORNO = 24;
/** Tamanho do lote por chamada da função; ela mesma limita a 500. */
const LOTE = 200;
/** Teto de lotes por rodada. Sobra volta na rodada seguinte (de hora em hora). */
const MAX_LOTES = 10;
/** Prazo da rodada, abaixo do -m 60 do scheduler. */
const PRAZO_MS = 40_000;

interface Fechada {
  org_fechada: string;
  demanda_fechada: string;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const inicio = Date.now();
  const porOrg = new Map<string, string[]>();
  let fechadas = 0;
  let lotes = 0;

  while (lotes < MAX_LOTES && Date.now() - inicio < PRAZO_MS) {
    lotes += 1;
    const { data, error } = await admin.rpc("fn_demanda_fechar_respondidas_sem_retorno", {
      p_horas: HORAS_SEM_RETORNO,
      p_limite: LOTE,
    });
    if (error) {
      logger.error("[demandas-fecha-sozinha] rpc falhou", { error: error.message, lote: lotes, requestId });
      // O que já fechou nos lotes anteriores fica auditado abaixo; a falha não
      // apaga o efeito que aconteceu.
      if (fechadas === 0) {
        return fail("internal_error", "Falha ao fechar demandas respondidas.", 500, { requestId });
      }
      break;
    }
    const linhas = (data ?? []) as Fechada[];
    for (const linha of linhas) {
      const lista = porOrg.get(linha.org_fechada) ?? [];
      lista.push(linha.demanda_fechada);
      porOrg.set(linha.org_fechada, lista);
    }
    fechadas += linhas.length;
    // Lote incompleto: não há mais o que fechar agora.
    if (linhas.length < LOTE) break;
  }

  if (fechadas > 0) {
    for (const [organizationId, demandas] of porOrg) {
      await audit({
        action: "demanda.encerrada",
        organizationId,
        resourceType: "demanda",
        requestId,
        metadata: {
          desfecho: "resolvida",
          automatico: true,
          horas_sem_retorno: HORAS_SEM_RETORNO,
          fechadas: demandas.length,
          demanda_ids: demandas,
        },
      });
    }
  }

  return ok({ fechadas, organizacoes: porOrg.size, lotes }, { requestId });
}

export const GET = handle;
export const POST = handle;
