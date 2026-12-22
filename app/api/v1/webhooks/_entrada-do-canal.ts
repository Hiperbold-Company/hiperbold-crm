/**
 * O que as DUAS entradas de canal fazem depois de saber de quem é o evento:
 * a por sessão (`channel/[token]`, que resolve a sessão pelo token do caminho)
 * e a da instalação (`canal-da-instalacao`, que resolve pela conta do evento).
 *
 * Um caminho só, de propósito: assinatura, arquivo do corpo cru, conta, ingestão
 * e as respostas que o provedor lê. Duas cópias divergiriam na primeira mudança
 * — e a divergência apareceria como mensagem que entra por um caminho e some
 * pelo outro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fail, ok } from "@/lib/api/wrappers";
import { abrirArquivoDoWebhook, fecharArquivoDoWebhook } from "@/lib/channels/arquivo-de-webhook";
import { ehFalhaDefinitiva } from "@/lib/channels/falha-da-ingestao";
import {
  handleInboundWebhook,
  inboundPayloadBelongsToSession,
  inboundTemProvaDePosse,
  verifyInboundWebhookSignature,
  type InboundWebhookInput,
} from "@/lib/channels/inbound";
import { ehLoteDoHistorico } from "@/lib/channels/meta/historico-captura";
import { logger } from "@/lib/logger";

/** O que o provedor lê quando o banco oscilou. Texto fixo: o detalhe fica no arquivo e no log. */
export const TEXTO_DA_REENTREGA = "banco indisponível — reentregue o evento";

export async function processarEntradaDoCanal(
  admin: SupabaseClient,
  entrada: {
    sessao: InboundWebhookInput["session"];
    rawBody: string;
    headers: Headers;
    secret: string | null;
    requestId: string;
    /** Token do caminho (rota por sessão): nenhum cabeçalho arquivado pode conter o valor (D-249 item 5). */
    tokenDoCaminho?: string | null;
  },
): Promise<Response> {
  const { sessao, rawBody, secret, requestId, tokenDoCaminho } = entrada;
  const req = { headers: entrada.headers };
  // ─── A assinatura é conferida ANTES de o corpo ir para o arquivo ───────────
  //
  // Auditoria Hiperbold de 17/10/2026: o corpo cru só é arquivado depois que a
  // assinatura conferiu. Quem conhece apenas o TOKEN (público o bastante para
  // estar numa URL) não pode escrever payload arbitrário, de até o teto, na
  // tabela de arquivo.
  //
  // A recusa continua deixando rastro de si mesma — era o conserto anterior: a
  // recusa por assinatura saía com `return` antes de qualquer arquivo, e o ramo
  // que grava `valid_signature: false` ficava INALCANÇÁVEL. Uma recusa de
  // segurança que não deixa rastro é pior que não ter a recusa. Pela rota por
  // sessão, quem chega aqui já apresentou o TOKEN certo e errou o SEGREDO: é
  // alguém com metade das credenciais. Mas o rastro é o FATO (qual conexão,
  // quando, quantos bytes, quais cabeçalhos), não o conteúdo. (A entrada da
  // instalação confere a assinatura antes de achar a sessão, então aqui ela
  // sempre passa.)
  if (!verifyInboundWebhookSignature(sessao.provider, rawBody, req.headers, secret)) {
    const arquivoDaRecusa = await abrirArquivoDoWebhook(admin, {
      organizationId: sessao.organization_id,
      channelSessionId: sessao.id,
      provider: sessao.provider,
      rawBody: "",
      corpoOmitido: { motivo: "assinatura recusada", bytes: Buffer.byteLength(rawBody, "utf8") },
      headers: req.headers,
      segredos: [tokenDoCaminho],
    });
    await fecharArquivoDoWebhook(admin, arquivoDaRecusa, {
      status: "error",
      validSignature: false,
      erro: "bad_signature",
    });
    // E DEIXA RASTRO NO LOG, que é onde quem opera olha primeiro. `warn` e não
    // `error`: uma tentativa isolada não é incidente, mas uma sequência delas é
    // — e sem esta linha nem a sequência aparecia.
    logger.warn("[webhook-canal] assinatura recusada", {
      organization_id: sessao.organization_id,
      channel_session_id: sessao.id,
      provider: sessao.provider,
      request_id: requestId,
    });
    return fail("unauthorized", "bad_signature", 401, { requestId });
  }

  // ─── Assinatura conferida: o corpo cru vai para o arquivo ANTES de processar ─
  //
  // Se o processo morrer no meio — exceção, OOM, deploy no instante errado — o
  // payload continua gravado, que é justamente quando alguém vai querer lê-lo.
  //
  // Exceção: o lote do HISTÓRICO do app (campo `history`, D-172) é conversa crua de meses, já
  // guardado em `meta_historico_lotes` (que esvazia e poda). Arquivá-lo aqui também seria uma
  // segunda cópia sem prazo: vai só o tamanho e o motivo, como na assinatura recusada.
  // A outra: a entrega sem prova de posse (canal que não assina o corpo), pela mesma razão.
  const motivoDaOmissao = ehLoteDoHistorico(rawBody)
    ? "lote do histórico do app"
    : inboundTemProvaDePosse({ session: sessao, rawBody, headers: req.headers, secret })
      ? null
      : "sem prova de posse da conexão";
  const arquivo = await abrirArquivoDoWebhook(admin, {
    organizationId: sessao.organization_id,
    channelSessionId: sessao.id,
    provider: sessao.provider,
    rawBody: motivoDaOmissao ? "" : rawBody,
    ...(motivoDaOmissao
      ? { corpoOmitido: { motivo: motivoDaOmissao, bytes: Buffer.byteLength(rawBody, "utf8") } }
      : {}),
    headers: req.headers,
    segredos: [tokenDoCaminho],
  });

  try {
    if (
      !(await inboundPayloadBelongsToSession(admin, {
        session: sessao,
        rawBody,
        headers: req.headers,
        secret,
      }))
    ) {
      // Assinatura BOA, conta errada: `validSignature: true` de propósito. Marcar
      // `false` aqui mandaria quem investiga procurar um problema de segredo que
      // não existe — o segredo está certo, o evento é que é de outra conta.
      await fecharArquivoDoWebhook(admin, arquivo, {
        status: "error",
        validSignature: true,
        erro: "evento_de_outra_conta",
      });
      return ok({ status: "ignored", reason: "evento_de_outra_conta" }, { requestId });
    }

    const r = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody,
      headers: req.headers,
      secret,
    });

    if (r.ok) {
      await fecharArquivoDoWebhook(admin, arquivo, {
        status: "processed",
        validSignature: true,
        // O desfecho do seam vai junto: é ele que distingue "ingerido" de
        // "ignorado por falta de identidade" quando alguém for contar depois.
        erro: typeof r.body.reason === "string" ? r.body.reason : null,
      });
      return ok(r.body, { requestId });
    }

    // `captura_falhou` (lote do histórico do app que não foi gravado, D-172): 503 para o provedor
    // reentregar — o lote não volta de outro jeito. `tentar_de_novo`: o banco falhou por um
    // instante e a mensagem do cliente não entrou; a reentrega a grava.
    const reentregar = r.code === "captura_falhou" || r.code === "tentar_de_novo";
    const status = r.code === "unauthorized" ? 401 : reentregar ? 503 : 400;
    await fecharArquivoDoWebhook(admin, arquivo, {
      status: "error",
      // `false` SÓ quando a recusa foi por assinatura. Um payload bem assinado
      // que o parser recusou não é problema de segredo, e marcá-lo como se
      // fosse mandaria quem investiga procurar no lugar errado.
      validSignature: r.code === "unauthorized" ? false : null,
      erro: r.message,
    });
    const codigo =
      r.code === "unauthorized" ? "unauthorized" : r.code === "tentar_de_novo" ? "upstream_unavailable" : "invalid_request";
    return fail(codigo, reentregar ? TEXTO_DA_REENTREGA : r.message, status, { requestId });
  } catch (err) {
    const detalhe = err instanceof Error ? err.message : "ingest_failed";
    const definitiva = ehFalhaDefinitiva(err);
    // O detalhe pode trazer nome de tabela e valor do cliente: arquivo e log, nunca a resposta.
    logger.error("[webhook-canal] entrega não processada", {
      organization_id: sessao.organization_id,
      channel_session_id: sessao.id,
      provider: sessao.provider,
      request_id: requestId,
      transitoria: !definitiva,
      detalhe,
    });
    const desfecho = { status: "error", validSignature: null, erro: detalhe } as const;

    // Definitiva: o mesmo corpo falharia sempre, então 200 (o motivo e o corpo ficam no
    // arquivo). O resto, inclusive erro que ninguém previu, pede a reentrega.
    if (definitiva) {
      await fecharArquivoDoWebhook(admin, arquivo, desfecho);
      return ok({ status: "ignored", reason: "mensagem_nao_gravada" }, { requestId });
    }
    await fecharArquivoDoWebhook(admin, arquivo, desfecho);
    return fail("upstream_unavailable", TEXTO_DA_REENTREGA, 503, { requestId });
  }
}
