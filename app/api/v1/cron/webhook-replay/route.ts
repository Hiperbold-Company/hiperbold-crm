/**
 * GET/POST /api/v1/cron/webhook-replay — a mensagem que o banco recusou por um
 * instante volta a ser tentada.
 *
 * A rota do webhook do canal por QR devolve 503 quando o banco falha de forma
 * transitória e o transporte reentrega por alguns segundos; o que não entrar
 * nessa janela fica no arquivo marcado `transitoria:`, e este cron o reprocessa
 * a cada minuto. A regra inteira (espera, teto de tentativas, desistência com
 * aviso na Central, parada na terceira falha seguida) mora em
 * `lib/channels/reprocessar-arquivo-de-webhook.ts`; aqui ficam só a
 * autenticação e a auditoria.
 *
 * Os outros canais (`lib/channels/reprocessar-canais.ts`) e a mensagem gravada cujos efeitos
 * falharam (`lib/channels/refazer-efeitos.ts`) entram na mesma rodada.
 *
 * Auth: mesmo contrato dos demais crons (Bearer INTERNAL_CRON_SECRET|
 * INTERNAL_SECRET, fail-closed). Agendado no serviço `scheduler`
 * (`docker/scheduler/entrypoint.sh`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import {
  reprocessarArquivoDeWebhooks,
  type ResultadoDoReplay,
} from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { refazerEfeitosPendentes, type ResultadoDosEfeitos } from "@/lib/channels/refazer-efeitos";
import { reprocessarArquivoDosCanais } from "@/lib/channels/reprocessar-canais";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * Os passos que rodam DEPOIS do portão do piso ocioso, na ordem do arquivo.
 * `tests/unit/cron-passa-pelo-portao.test.ts` lê o AST e reprova se divergir:
 * passo novo aqui embaixo NÃO roda numa instalação sem linha transitória.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "let result",
  "try",
  "if (result.processadas + result.desistidas + result.efeitos_refeitos > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // #3694 (crédito: @webtecnica): sem NENHUMA linha transitória no arquivo, a
  // rodada saía vazia em 143 de 144 tiques (medido na issue). O piso ocioso
  // responde isso de um retrato em memória (lib/cron/piso-ocioso.ts), sem
  // trazer as 50 linhas com `payload_parsed` que o replay carrega. O sinal é um
  // SUPERCONJUNTO do filtro daqui (não aplica o corte de `ESPERA_MS`), de
  // propósito: linha recém-arquivada nunca fica invisível para o replay.
  if (await recursoOcioso("webhook_replay")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  let result: ResultadoDoReplay & ResultadoDosEfeitos;
  try {
    const admin = createAdminClient();
    const agora = new Date();
    // Os efeitos primeiro: a mensagem já está na conversa e o cliente espera a resposta.
    const efeitos = await refazerEfeitosPendentes(admin, agora, requestId);
    const porQr = await reprocessarArquivoDeWebhooks(admin, agora, requestId);
    const canais = await reprocessarArquivoDosCanais(admin, agora, requestId);
    result = {
      lidas: porQr.lidas + canais.lidas,
      processadas: porQr.processadas + canais.processadas,
      ainda_falhando: porQr.ainda_falhando + canais.ainda_falhando,
      desistidas: porQr.desistidas + canais.desistidas,
      ...efeitos,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error("[webhook-replay] falhou", { error: detail, requestId });
    return fail("internal_error", "Failed to replay webhooks.", 500, { requestId });
  }

  // Rodada que não reprocessou nem desistiu de nada não é mutação e não audita.
  if (result.processadas + result.desistidas + result.efeitos_refeitos > 0) {
    void audit({
      action: "webhook.replay_run",
      organizationId: null,
      bypassedRls: true,
      metadata: result as unknown as Record<string, unknown>,
      requestId,
    });
  }

  return ok(result, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
