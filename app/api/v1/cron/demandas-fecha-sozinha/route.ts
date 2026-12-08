/**
 * A DEMANDA RESPONDIDA FECHA SOZINHA (decisão do dono do produto, 08/12/2026).
 *
 * Quando a equipe — pessoa ou agente de IA — já respondeu a última mensagem do
 * cliente e o cliente fica 24 h sem escrever, a demanda fecha com o desfecho
 * `resolvida`. Se o cliente voltar depois, `fn_service_inbound` abre uma
 * demanda NOVA (o comportamento de sempre). O fechamento manual com outro
 * desfecho continua no PATCH de `/api/v1/demandas/[id]`.
 *
 * A regra inteira, o que conta como "a equipe respondeu" (campanha, automação,
 * aviso de sistema e envio de outro sistema pela API NÃO contam), os casos que
 * esperam (compromisso datado, passagem para pessoa aberta) e a trava contra a
 * mensagem que chega no meio moram em SQL:
 * `fn_demanda_fechar_respondidas_sem_retorno` (migration 1210). Esta rota só
 * chama em lotes — a primeira rodada numa instalação antiga pode achar muitas
 * demandas vencidas, e o lote limitado não segura a trava de nenhum contato
 * por muito tempo.
 *
 * O lote seguinte é pedido quando o EXAMINADO veio cheio (e não o fechado):
 * candidata que a reavaliação sob a trava pulou também ocupa lugar no lote.
 * Lote que examinou tudo e não fechou nada para a rodada, para não repetir as
 * mesmas candidatas até o teto.
 *
 * Organização parada fica de fora no próprio SQL (`fn_org_operante`).
 *
 * Rodada que não fechou nada não audita (CLAUDE.md §Audit log); a que fechou
 * deixa UMA linha por demanda fechada, na mesma forma do fechamento manual e do
 * opt-out (`demanda.encerrada`, `resourceId` = a demanda). Candidata que falhou
 * vai ao Sentry, só com ids e o código do erro.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import * as Sentry from "@sentry/nextjs";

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
/** Auditorias em paralelo, por fatia. */
const FATIA_DE_AUDITORIA = 20;

interface Fechada {
  organization_id: string;
  demanda_id: string;
  contact_id: string | null;
}

interface Falha {
  organization_id: string;
  demanda_id: string;
  sqlstate: string;
}

interface ResultadoDoLote {
  examinadas: number;
  limite: number;
  fechadas: Fechada[];
  falhas: Falha[];
}

function lerResultado(data: unknown): ResultadoDoLote {
  const r = (data ?? {}) as Partial<ResultadoDoLote>;
  return {
    examinadas: typeof r.examinadas === "number" ? r.examinadas : 0,
    limite: typeof r.limite === "number" ? r.limite : LOTE,
    fechadas: Array.isArray(r.fechadas) ? r.fechadas : [],
    falhas: Array.isArray(r.falhas) ? r.falhas : [],
  };
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const inicio = Date.now();
  const fechadas: Fechada[] = [];
  const falhas: Falha[] = [];
  let examinadas = 0;
  let lotes = 0;

  while (lotes < MAX_LOTES && Date.now() - inicio < PRAZO_MS) {
    lotes += 1;
    const { data, error } = await admin.rpc("fn_demanda_fechar_respondidas_sem_retorno", {
      p_horas: HORAS_SEM_RETORNO,
      p_limite: LOTE,
    });
    if (error) {
      logger.error("[demandas-fecha-sozinha] rpc falhou", { error: error.message, lote: lotes, requestId });
      // O que já fechou nos lotes anteriores é auditado abaixo; a falha não
      // apaga o efeito que aconteceu.
      if (fechadas.length === 0) {
        return fail("internal_error", "Falha ao fechar demandas respondidas.", 500, { requestId });
      }
      break;
    }
    const lote = lerResultado(data);
    examinadas += lote.examinadas;
    fechadas.push(...lote.fechadas);
    falhas.push(...lote.falhas);
    // Examinou menos que o lote: não há mais candidata agora. Examinou o lote
    // inteiro sem fechar nada: as mesmas voltariam no próximo — para aqui.
    if (lote.examinadas < lote.limite || lote.fechadas.length === 0) break;
  }

  if (falhas.length > 0) {
    const contexto = {
      falhas: falhas.length,
      sqlstates: [...new Set(falhas.map((f) => f.sqlstate))],
      demanda_ids: falhas.slice(0, 20).map((f) => f.demanda_id),
      requestId,
    };
    logger.error("[demandas-fecha-sozinha] demandas candidatas não fecharam", contexto);
    Sentry.captureMessage("demandas-fecha-sozinha: candidatas não fecharam", {
      level: "warning",
      extra: contexto,
    });
  }

  if (fechadas.length > 0) {
    for (let i = 0; i < fechadas.length; i += FATIA_DE_AUDITORIA) {
      await Promise.all(
        fechadas.slice(i, i + FATIA_DE_AUDITORIA).map((f) =>
          audit({
            action: "demanda.encerrada",
            organizationId: f.organization_id,
            resourceType: "demanda",
            resourceId: f.demanda_id,
            requestId,
            metadata: {
              desfecho: "resolvida",
              automatico: true,
              actor_type: "system",
              contact_id: f.contact_id,
              horas_sem_retorno: HORAS_SEM_RETORNO,
            },
          }),
        ),
      );
    }
  }

  return ok(
    { examinadas, fechadas: fechadas.length, falhas: falhas.length, lotes },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
