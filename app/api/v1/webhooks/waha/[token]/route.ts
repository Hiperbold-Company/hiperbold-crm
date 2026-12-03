/**
 * POST /api/v1/webhooks/waha/[token]
 *
 * Rota per-tenant canônica de produção: cada channel_session tem um
 * webhook_path_token único url-safe. Pipeline: lookup por token -> verifica
 * HMAC SHA512 -> loga em webhook_events_log -> processarEventoWaha (ingestão
 * compartilhada, ver lib/waha/ingest.ts).
 *
 * Idempotência e resolução atômica de contato/conversa vivem no módulo
 * compartilhado — este handler só faz auth + roteamento.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { carregarComportamentoDaInstalacao } from "@/lib/instalacao/comportamento-servidor";
import { logger } from "@/lib/logger";
import { lerCorpoDaRequisicao } from "@/lib/http/corpo-com-limite";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { checkRateLimit, peekRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { conferirContratoWaha, lerRoteamentoWahaPorToken } from "@/lib/waha/envelope";
import { processarEventoWaha, REENTREGA_EM_SEGUNDOS } from "@/lib/waha/desfecho-do-webhook";
import { esquecerSessaoDoWebhook, sessaoDoWebhook } from "@/lib/waha/sessao-do-webhook";
import { cabecalhosDoArquivo, hashDaAssinatura } from "@/lib/waha/arquivo-sem-reenvio";
import { authenticateWahaWebhook } from "@/lib/waha/webhook-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Teto do corpo de uma entrega do WAHA (pode trazer mídia inline em instalação que a liga). */
const TETO_CORPO_BYTES = 5 * 1024 * 1024;

/** Tokens desconhecidos por IP e por minuto antes do 429 (só a resposta a token desconhecido). */
const RECUSAS_POR_MINUTO = 30;
const JANELA_DE_RECUSAS_S = 60;
const bucketDeRecusas = (balde: string) => `waha-webhook-recusado:${balde}`;
async function contarRecusa(balde: string): Promise<void> {
  try {
    await checkRateLimit(bucketDeRecusas(balde), RECUSAS_POR_MINUTO, JANELA_DE_RECUSAS_S);
  } catch {
    // Contador fora do ar não muda a resposta da recusa.
  }
}

interface RouteCtx {
  params: Promise<{ token: string }>;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const requestId = randomUUID();
  const { token } = await ctx.params;

  // Freio de TOKEN DESCONHECIDO por IP (D-240). Só a resposta a token que não
  // acha conexão passa por ele: uma entrega cujo token resolve NUNCA leva 429,
  // nem com o balde cheio. O WAHA entrega as sessões de todas as organizações
  // de um IP só, e o IP vem de cabeçalho que pode ser forjado (ou cai no balde
  // único "sem-proxy"): um freio antes do lookup deixaria qualquer um, ou uma
  // sessão órfã do próprio WAHA, parar a entrada de mensagens da instalação.
  // Assinatura recusada também não conta: o token já identificou a conexão.
  const balde = ipDoCliente(req.headers) ?? "sem-proxy";
  const recusarTokenDesconhecido = async (): Promise<NextResponse> => {
    if ((await peekRateLimit(bucketDeRecusas(balde), JANELA_DE_RECUSAS_S)) >= RECUSAS_POR_MINUTO) {
      return fail("rate_limited", "Muitas entregas recusadas seguidas.", 429, {
        requestId,
        headers: { "Retry-After": String(JANELA_DE_RECUSAS_S) },
      });
    }
    await contarRecusa(balde);
    return fail("not_found", "unknown webhook token", 404, { requestId });
  };

  if (!token || token.length < 8) {
    return recusarTokenDesconhecido();
  }

  const admin = createAdminClient();

  // Canal ARQUIVADO não ingere: o usuário mandou excluí-lo e a sessão já foi
  // removida do WAHA. O que ainda pode chegar é evento em voo (ou retentativa),
  // e aceitá-lo ressuscitaria o canal no inbox — com o operador sem conseguir
  // responder, porque o arquivamento deixa a sessão STOPPED.
  const base = () =>
    admin
      .from("channel_sessions")
      .select(
        "id, organization_id, waha_session_name, webhook_secret_encrypted, status, is_warmup_complete, warmup_started_at",
      )
      .eq("webhook_path_token", token)
      // Só canal WAHA (D-144): o token de um canal UAZAPI, Zernio ou Datafy não pode
      // injetar mensagem pelo formato WAHA nem contornar o HMAC da rota do próprio canal.
      .eq("provider", "waha");
  // Memória de 30 s por processo: conexão + segredo decifrado. Ver
  // lib/waha/sessao-do-webhook.ts — eram 2 chamadas ao banco por evento.
  const chaveDaSessao = `token:${token}`;
  const lida = await sessaoDoWebhook(
    chaveDaSessao,
    () =>
      queryTolerantToMissingArchived(
        () => base().is(ARCHIVED_AT, null).maybeSingle(),
        () => base().maybeSingle(),
      ),
    async (ciphertext) => {
      // Erro do RPC LANÇA (falha passageira, não guardada); `null` é "não há credencial".
      const dec = await admin.rpc("fn_decrypt_oauth", { ciphertext });
      if (dec.error) throw new Error(dec.error.message);
      return typeof dec.data === "string" ? dec.data : null;
    },
  );

  if (!lida.ok) {
    return falhaInterna("internal_error", lida.erro, { requestId });
  }
  const session = lida.valor?.session ?? null;
  if (!session) {
    return recusarTokenDesconhecido();
  }

  // O corpo (até 5 MB) só é lido DEPOIS de o token achar uma conexão: token
  // desconhecido custa uma consulta indexada, nunca a leitura do corpo (D-240).
  const corpoLido = await lerCorpoDaRequisicao(req, TETO_CORPO_BYTES);
  if (!corpoLido.ok) {
    return fail("payload_too_large", "request body too large", 413, { requestId });
  }
  const rawBody = corpoLido.texto;
  // ─── O contrato do fio, em DOIS momentos ─────────────────────────────────
  //
  // Isto era `JSON.parse(rawBody) as WahaEnvelope`: um cast, que não checa nada
  // em tempo de execução. Um `payload.from` não-string fazia `parseChatId`
  // lançar lá dentro, o `catch` do dispatch engolia, e a rota devolvia **200** —
  // o provider riscava o evento da fila achando que entregou.
  //
  // O estágio 1 confere só o que é preciso para ARQUIVAR o corpo: o evento e o
  // id da mensagem. Aqui quem resolve o tenant é o token do caminho, e a
  // `session` do corpo não entra — recusá-la antes do INSERT jogava fora o corpo
  // cru por causa de um campo que esta rota nem lê. O contrato completo não
  // pode barrar o arquivo, porque o AC do `docs/prd/03-prd-whatsapp-waha.md`
  // §3.3 manda gravar o raw "mesmo se o parse falhar depois" — e o corpo cru de
  // um payload cujo formato mudou é justamente o artefato que responde o que
  // mudou.
  //
  // Desfecho da recusa: 400 com os CAMPOS (nunca os valores: são dado de
  // cliente e podem ter megabytes) e uma linha no log estruturado. O 400 é
  // escolhido por ser BARULHENTO: payload fora do contrato não é "evento que
  // não interessa" — é o fio ter mudado, e um 200 diria que deu tudo certo. Não
  // 500, porque o defeito está no corpo recebido, não numa falha nossa.
  //
  // Esta escolha NÃO se apoia em como o provider reage ao 400 (se reentrega,
  // quantas vezes, se desiste): isso nunca foi medido contra o WAHA.
  //
  // O schema é LOOSE: campo desconhecido passa intacto. Ver lib/waha/envelope.ts.
  const roteamento = lerRoteamentoWahaPorToken(rawBody);
  if (!roteamento.ok) {
    if (roteamento.motivo === "json_invalido") {
      return fail("invalid_request", "invalid_json", 400, { requestId });
    }
    // `warn`, não `error`: esta recusa acontece ANTES do gate de assinatura, e
    // esta rota é pública de propósito (`Caddyfile`), então qualquer um que
    // alcance a URL a provoca. `error` aqui deixaria o log de erro à mercê de
    // quem nem tem o token. A recusa do estágio 2 continua `error` porque exige
    // o token da URL — e não porque exige assinatura: `WAHA_WEBHOOK_REQUIRE_SIGNATURE`
    // vem `false` por padrão (`lib/env.ts`), então sem header a rota segue.
    logger.warn("[waha.webhook] payload fora do contrato do canal", {
      request_id: requestId,
      estagio: "roteamento",
      campos: roteamento.campos,
    });
    return fail("validation_failed", "payload fora do contrato do canal", 400, {
      requestId,
      details: { campos: roteamento.campos },
    });
  }
  // Nome deliberado: isto ainda NÃO é o envelope conferido. É o que o estágio
  // 1 garante — evento e id —, e só. Chamá-lo de `envelope` convidaria a ler
  // `payload.from` daqui, que é justamente o campo ainda não conferido.
  const roteado = roteamento.envelope;


  // Autenticação fail-closed — regras e o porquê em lib/waha/webhook-auth.ts.
  const sigHeader = req.headers.get("x-webhook-hmac") ?? req.headers.get("X-Webhook-Hmac");
  const sessionSecret = lida.valor?.segredo ?? null;

  // O portão lê a exigência de assinatura da MEMÓRIA do processo, de forma
  // síncrona. Sem carregar a linha da instalação aqui, um processo recém-subido
  // responde com o piso do `.env` até alguém abrir outra tela que a carregue —
  // e a escolha feita em /admin/sistema não vale para a entrada de mensagens.
  // O memo de 30 s faz disto no máximo uma leitura por janela; nunca lança.
  await carregarComportamentoDaInstalacao();
  // Rota por token: com segredo próprio a assinatura é obrigatória (interruptor e `.env` não
  // afrouxam); com o segredo indisponível a resposta é 503 retentável, nunca a
  // conferência com o segredo global. Regras em lib/waha/webhook-auth.ts.
  const auth = authenticateWahaWebhook({
    rawBody,
    signatureHeader: sigHeader,
    sessionSecret,
    porToken: { decifraFalhou: lida.valor?.decifraFalhou === true },
  });
  if (!auth.ok && auth.reason === "secret_unavailable") {
    // Falha NOSSA (banco/decifra), não do remetente: o WAHA reentrega. A
    // memória não guardou a leitura que falhou; a próxima relê do banco.
    esquecerSessaoDoWebhook(chaveDaSessao);
    logger.warn("[waha.webhook] segredo da sessão indisponível; pedindo reentrega", {
      request_id: requestId,
      channel_session_id: session.id,
    });
    return fail("upstream_unavailable", "segredo da sessão indisponível — reentregue o evento", 503, {
      requestId,
      headers: { "Retry-After": String(REENTREGA_EM_SEGUNDOS) },
    });
  }
  if (!auth.ok) {
    // Segredo pode ter sido trocado: o próximo evento relê do banco.
    esquecerSessaoDoWebhook(chaveDaSessao);
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: session.organization_id,
      metadata: {
        provider: "waha",
        session: session.waha_session_name,
        event: roteado.event,
        reason: auth.reason,
        had_signature: Boolean(sigHeader),
      },
    });
    return fail("unauthenticated", auth.reason, 401, { requestId });
  }
  const validSignature = auth.signatureVerified;

  // O token resolve a organização e a sessão; a `session` do corpo tem de ser a
  // MESMA. Sem isto, quem tem o token de uma sessão injeta evento em nome de
  // outra sessão da mesma organização. Depois do portão de assinatura, para a
  // diferença 404/401 não virar oráculo do nome da sessão; a resposta é a mesma
  // de token desconhecido e não ecoa nome algum.
  // `session` de TIPO errado (nem texto nem ausente) não é recusada aqui: o estágio 2
  // a reprova pelo contrato e arquiva o corpo cru com esse desfecho (AC do PRD §3.3),
  // e nada é processado.
  const sessaoDoCorpo = (roteado as { session?: unknown }).session;
  const tipoOk = sessaoDoCorpo === undefined || sessaoDoCorpo === null || typeof sessaoDoCorpo === "string";
  if (tipoOk && sessaoDoCorpo !== session.waha_session_name) {
    logger.warn("[waha.webhook] session do corpo difere da sessão do token", {
      request_id: requestId,
      channel_session_id: session.id,
    });
    return fail("not_found", "unknown webhook token", 404, { requestId });
  }

  const eventType = roteado.event ?? "unknown";
  const externalId = roteado.payload?.id ?? null;

  // Sem assinatura, chave nem credencial em claro: o arquivo é legível por
  // gerente+ e não pode servir de reenvio (D-240, lib/waha/arquivo-sem-reenvio.ts).
  const headersJson = cabecalhosDoArquivo(req.headers, { segredos: [token] });
  // Estágio 2: o resto do contrato. Conferido ANTES do INSERT para a linha já
  // nascer com o desfecho — o corpo cru é arquivado nos dois casos. Gravar
  // `received` e corrigir depois abriria uma janela (e um segundo write que pode
  // falhar) em que a recusa fica com a mesma palavra de um evento que deu certo.
  const contrato = conferirContratoWaha(roteado);

  const { data: arquivo } = await admin.from("webhook_events_log").insert({
    organization_id: session.organization_id,
    channel_session_id: session.id,
    provider: "waha",
    webhook_path_token: null,
    http_method: "POST",
    headers: headersJson,
    raw_body: rawBody,
    payload_parsed: roteado as unknown as Record<string, unknown>,
    signature_header: hashDaAssinatura(sigHeader),
    valid_signature: validSignature,
    event_type: eventType,
    external_id: externalId,
    status: contrato.ok ? "received" : "error",
    // Só os NOMES dos campos: o valor recusado é dado de cliente.
    error_message: contrato.ok ? null : `${contrato.motivo}: ${contrato.campos.join(", ")}`,
    attempts: 0,
  }).select("id").maybeSingle();

  if (!contrato.ok) {
    logger.error("[waha.webhook] payload fora do contrato do canal", {
      request_id: requestId,
      estagio: "conteudo",
      campos: contrato.campos,
    });
    return fail("validation_failed", "payload fora do contrato do canal", 400, {
      requestId,
      details: { campos: contrato.campos },
    });
  }

  // Falha TRANSITÓRIA do banco não pode virar 200: o WAHA riscaria o evento
  // achando que entregou, e a mensagem do cliente sumiria (medido: 14/09 e
  // 24/09/2026). 503 + Retry-After pede a reentrega; a reentrega é segura porque
  // `unique (organization_id, external_id)` faz o `23505` virar dedup. Se as
  // reentregas do WAHA também não bastarem, o cron `webhook-replay` reprocessa o
  // arquivo. Ver `lib/waha/desfecho-do-webhook.ts`.
  const desfecho = await processarEventoWaha(
    admin,
    session,
    contrato.envelope,
    requestId,
    (arquivo as { id?: string } | null)?.id ?? null,
  );
  if (desfecho === "tentar_de_novo") {
    return fail("upstream_unavailable", "banco indisponível — reentregue o evento", 503, {
      requestId,
      headers: { "Retry-After": String(REENTREGA_EM_SEGUNDOS) },
    });
  }

  return ok({ accepted: true }, { requestId });
}
