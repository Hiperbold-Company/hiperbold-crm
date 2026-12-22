/**
 * GET|POST /api/v1/webhooks/meta/[token] — webhook da WhatsApp Cloud API.
 *
 * `GET` é o handshake de verificação: a Meta só começa a entregar eventos depois
 * que o endpoint devolve `hub.challenge` **em texto puro**. Envelopar em
 * `{data:...}` (o wrapper padrão da nossa API) faz a verificação falhar com uma
 * mensagem inútil no dashboard — por isso esta é a única rota do repo que
 * responde texto cru, e está aqui escrito o motivo.
 *
 * `POST` verifica HMAC **SHA-256** com o App Secret, e só então age. O outro canal
 * do repo usa SHA-512 com segredo por sessão — não reaproveite a verificação dele;
 * o detalhe está em `lib/channels/meta/webhook.ts`.
 *
 * Por que ainda existe token no path se o App Secret é global: o segredo é do APP,
 * e um app serve N WABAs de N organizações. O token amarra o payload a UMA org
 * antes de qualquer escrita — sem ele, quem conhecesse o App Secret escreveria em
 * qualquer tenant.
 *
 * ─── De onde vêm as duas credenciais (issue #850, migration 0257) ─────────────
 *
 * Do BANCO (`platform_meta_app`), não do ambiente: as duas são da INSTALAÇÃO
 * inteira, não da organização — é isto que faz o 2º número conectar sem ninguém
 * voltar na VPS para editar `.env` e reiniciar. O `.env` continua sendo o PISO
 * (rollback, e clone que ainda não aplicou a migration) e as duas fontes NÃO se
 * misturam: segredo de um lado com verify token do outro é um app que não existe,
 * e a falha é um 401 calado que ninguém liga a configuração. A precedência, o TTL
 * e esse motivo estão escritos em `lib/channels/meta/app.ts`.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { registrarEntregaDoAviso } from "@/lib/automacoes/entrega-do-aviso";
import { appDaMeta, type AppDaMetaEmVigor } from "@/lib/channels/meta/app";
import { lerEnvelopeMeta } from "@/lib/channels/meta/envelope";
import { parseMetaWebhook, verificationChallenge, verifyMetaSignature } from "@/lib/channels/meta/webhook";
import { statusUpdate } from "@/lib/channels/meta/status-update";
import {
  ingestMetaAppContactSync,
  ingestMetaEcho,
  ingestMetaInbound,
  ingestMetaReaction,
  type IngestOutcome,
} from "@/lib/channels/meta/ingest";
import { capturarLoteDoHistorico } from "@/lib/channels/meta/historico-captura";
import { arquivarEntregaDaMeta } from "@/lib/channels/meta/recusa-do-webhook";
import { metaSessionByWebhookToken, type MetaWebhookSession } from "@/lib/channels/meta/session";
import { PREFIXO_TRANSITORIA } from "@/lib/channels/falha-da-ingestao";
import { logger } from "@/lib/logger";
import {
  emitirFalhaDeEntrega,
  telefoneDoEmbed,
  type EmbedDoContato,
} from "@/lib/messaging/falha-de-entrega";
import { lerCorpoDaRequisicao } from "@/lib/http/corpo-com-limite";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Uma entrega comum da Meta é de poucos KB, mas um lote do HISTÓRICO do app (campo `history`,
 * coexistência, D-172) pode trazer milhares de mensagens num corpo só. 5 MB, o mesmo teto das
 * outras rotas de webhook de canal: um lote recusado por tamanho não volta.
 */
const TETO_CORPO_BYTES = 5 * 1024 * 1024;

interface RouteCtx {
  params: Promise<{ token: string }>;
}

/** Pede a reentrega. Texto fixo: o motivo fica no log, nunca no corpo da resposta. */
function pedirReentregaAMeta(requestId: string): NextResponse {
  return fail("upstream_unavailable", "banco indisponível — reentregue o evento", 503, { requestId });
}

/** `undefined` = não deu para perguntar ao banco; `null` = a conexão não existe. */
async function sessaoDoToken(token: string, requestId: string): Promise<MetaWebhookSession | null | undefined> {
  try {
    return await metaSessionByWebhookToken(token);
  } catch (err) {
    logger.error("[meta.webhook] leitura da conexão falhou", {
      request_id: requestId,
      detail: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/** `null` = o banco não respondeu: a entrega tem de voltar, e não morrer como assinatura errada. */
async function appOuNada(requestId: string): Promise<AppDaMetaEmVigor | null> {
  try {
    return await appDaMeta({ lancarSePassageira: true });
  } catch (err) {
    logger.error("[meta.webhook] leitura do aplicativo falhou", {
      request_id: requestId,
      detail: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const { token } = await ctx.params;
  const session = await sessaoDoToken(token, randomUUID());
  if (session === undefined) return new NextResponse("unavailable", { status: 503 });
  if (!session) return new NextResponse("not found", { status: 404 });

  // Do BANCO (platform_meta_app, migration 0257), com o `.env` como piso: é a
  // credencial da INSTALAÇÃO inteira, não da organização — e um clone que ainda
  // não aplicou a migration continua verificado pelo ambiente. A precedência e
  // o porquê estão em `lib/channels/meta/app.ts`.
  const app = await appOuNada(randomUUID());
  if (!app) return new NextResponse("unavailable", { status: 503 });
  const { verifyToken } = app;
  const challenge = verificationChallenge(req.nextUrl.searchParams, verifyToken ?? "");
  if (challenge === null) return new NextResponse("forbidden", { status: 403 });

  // Texto puro, sem wrapper — ver o cabeçalho.
  return new NextResponse(challenge, {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const requestId = randomUUID();
  const { token } = await ctx.params;

  const session = await sessaoDoToken(token, requestId);
  if (session === undefined) return pedirReentregaAMeta(requestId);
  const desconhecido = () => fail("not_found", "unknown webhook token", 404, { requestId });
  // Sem conexão e sem assinatura não é a Meta: nem lê o corpo.
  if (!session && !req.headers.get("x-hub-signature-256")) return desconhecido();

  // Teto de tamanho ANTES da assinatura: `req.text()` lê tudo o que o remetente mandar,
  // e esta rota é alcançável por quem conhece o token (ele está na URL do painel da Meta).
  const corpoLido = await lerCorpoDaRequisicao(req, TETO_CORPO_BYTES);
  if (!corpoLido.ok) {
    return fail("payload_too_large", "request body too large", 413, { requestId });
  }
  const rawBody = corpoLido.texto;
  // Do mesmo lugar que o handshake: BANCO primeiro, `.env` como piso (0257). Sem
  // segredo nenhum configurado a verificação devolve `false` e a entrega morre em
  // 401 — que é o desfecho de hoje, e não um 500.
  const app = await appOuNada(requestId);
  if (!app) return pedirReentregaAMeta(requestId);
  const { appSecret } = app;
  if (!verifyMetaSignature(rawBody, req.headers.get("x-hub-signature-256"), appSecret ?? "")) {
    return session ? fail("unauthorized", "invalid_signature", 401, { requestId }) : desconhecido();
  }
  // Conexão que não existe (excluída no CRM, ainda cadastrada na Meta), numa entrega
  // assinada: 200. Um 404 faria a Meta repetir por dias o que nunca vamos aceitar.
  if (!session) {
    logger.warn("[meta.webhook] entrega assinada para conexão que não existe", { request_id: requestId });
    return NextResponse.json({ received: 0, outcomes: ["no_session"] }, { status: 200 });
  }
  const admin = createAdminClient();

  // ─── O contrato do fio, ANTES do parser ───────────────────────────────────
  //
  // Isto era `JSON.parse(rawBody)` seguido de um `as`: cast, que não confere
  // nada em execução. `parseMetaWebhook` então faz `for (const entry of
  // envelope.entry ?? [])` — e `for...of` sobre um número LANÇA. Não há
  // try/catch em volta: a exceção subia sem ninguém tratá-la (o framework
  // responde 5xx) e a Meta reentregava em backoff um corpo que nunca melhora.
  //
  // 200 e não 400: a Meta reentrega o que não recebe 2xx, e este corpo nunca vai
  // melhorar. O fio ter mudado continua visível: `error` no log e o corpo cru no
  // arquivo de webhooks, com o motivo. O schema é loose e todo campo é opcional,
  // então chegar aqui exige um campo que a gente LÊ vir com o tipo errado. Ver
  // lib/channels/meta/envelope.ts.
  const leitura = lerEnvelopeMeta(rawBody);
  if (!leitura.ok) {
    const motivo =
      leitura.motivo === "json_invalido" ? "json_invalido" : `contrato_violado: ${leitura.campos.join(", ")}`;
    logger.error("[meta.webhook] payload fora do contrato do canal", {
      request_id: requestId,
      organization_id: session.organizationId,
      motivo,
    });
    await arquivarEntregaDaMeta(admin, { sessao: session, token, rawBody, headers: req.headers }, motivo);
    return NextResponse.json({ received: 0, outcomes: ["recusado:payload_invalido"] }, { status: 200 });
  }

  const eventos = parseMetaWebhook(leitura.envelope);
  const now = new Date().toISOString();
  /**
   * Desfecho de cada ingestão. Existe porque a versão anterior fazia
   * `await ingestMetaInbound(...)` e DESCARTAVA o retorno: um insert que falhava
   * virava `{"received": 1}` com nada gravado, e "chegou e falhou" ficava
   * indistinguível de "não chegou". Custou uma hora de diagnóstico no lugar errado.
   */
  const desfechos: string[] = [];
  /**
   * O que fazer com a entrega quando uma mensagem dela não entrou. O 200 diz à Meta
   * "guardei", e ela não manda de novo: responder 200 com o banco fora por um instante
   * apagava a mensagem do cliente. Decide no FIM do lote, para a que falhou não segurar
   * as outras; repetir o lote é seguro, porque `unique (organization_id, external_id)`
   * devolve `duplicate`, antes dos efeitos, para o que já entrou.
   */
  let pedirReentrega = false;
  const falhasDefinitivas: string[] = [];
  const ingerir = async (tipo: string, gravar: () => Promise<IngestOutcome>): Promise<IngestOutcome> => {
    let r: IngestOutcome;
    try {
      r = await gravar();
    } catch (err) {
      // Exceção solta já virava 5xx; aqui ela só deixa de interromper o lote.
      r = { status: "failed", reason: err instanceof Error ? err.message : String(err), transitoria: true };
    }
    if (r.status === "failed") {
      if (r.transitoria) pedirReentrega = true;
      else falhasDefinitivas.push(`${tipo}: ${r.reason}`);
    }
    return r;
  };

  for (const e of eventos) {
    // O evento chega carimbado com a WABA; se não for a desta sessão, ignoramos.
    // Confiar no `entry.id` para escolher a org seria aceitar o corpo como fonte.
    if (session.wabaId && e.wabaId && e.wabaId !== session.wabaId) {
      // O lote do histórico não volta: o descarte deixa rastro (sem dado pessoal).
      if (e.kind === "history_chunk") {
        logger.warn("[meta.webhook] lote do histórico de outra WABA descartado", {
          request_id: requestId,
          organization_id: session.organizationId,
          channel_session_id: session.id,
        });
      }
      continue;
    }

    if (e.kind === "history_chunk") {
      // Histórico do app (coexistência, D-172): só GUARDA o lote; o cron `meta-history-import`
      // importa. Organização e sessão do TOKEN, nunca do corpo. É o único evento que responde 5xx
      // quando falha: a sincronização só pode ser pedida uma vez, e perder o lote é pior que a
      // reentrega (absorvida pela deduplicação por `external_id`).
      const r = await capturarLoteDoHistorico(
        admin,
        { organizationId: session.organizationId, channelSessionId: session.id },
        e,
      );
      if (!r.ok) {
        logger.error("[meta.webhook] lote do histórico não gravado", {
          request_id: requestId,
          organization_id: session.organizationId,
          motivo: r.motivo,
        });
        return fail("upstream_unavailable", "history_chunk_not_stored", 503, { requestId });
      }
      desfechos.push(r.repetido ? "historico:repetido" : "historico:capturado");
      continue;
    }

    if (e.kind === "inbound_message") {
      // A metade que faltava: mensagem do contato vira linha no inbox, move lead,
      // acorda o agente — e carimba `last_inbound_at`, que é o que ABRE a janela
      // de 24h que o gate da Fase 4 calcula.
      // A organização vem do TOKEN DO PATH, nunca do corpo: é a mesma fonte que
      // decide onde os dois updates abaixo escrevem. Sem ela a ingestão
      // resolvia a sessão só pelo `phone_number_id` do payload — e duas
      // organizações com o mesmo número faziam a mensagem ser descartada para
      // as duas, com 200 na resposta (issue #236).
      const r = await ingerir("mensagem", () =>
        ingestMetaInbound(admin, e, { organizationId: session.organizationId }),
      );
      desfechos.push(r.status);
      if (r.status === "failed" || r.status === "no_session") {
        // A falha NÃO fica muda: vai ao log aqui, e `ingerir` decide entre pedir a
        // reentrega e arquivar. `no_session` segue 2xx: é número que não
        // administramos, e reentregar não muda isso.
        console.error("[meta.ingest] inbound não ingerido", {
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          external_id: e.externalId,
          phone_number_id: e.phoneNumberId,
        });
      }
      continue;
    }

    if (e.kind === "reaction") {
      // Reação (#2797): linha LIGADA à mensagem alvo, e sem carimbo nenhum —
      // o carimbo abriria a janela de 24h, moveria a ordenação da Inbox e
      // geraria prévia/contador por um gesto que não é mensagem. Quem grava é
      // `ingestMetaReaction`, que também trata a remoção (emoji vazio) e o
      // descarte de reação sem alvo.
      const r = await ingerir("reacao", () =>
        ingestMetaReaction(admin, e, { organizationId: session.organizationId }),
      );
      desfechos.push(`reacao:${r.status}`);
      if (r.status === "failed" || r.status === "no_session") {
        logger.error("[meta.ingest] reação não ingerida", {
          request_id: requestId,
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          external_id: e.externalId,
        });
      }
      continue;
    }

    if (e.kind === "outbound_echo") {
      // Coexistência: resposta dada pelo app WhatsApp Business. Entra na conversa
      // como saída de humano e pausa a IA — ver `ingestMetaEcho`. A falha segue
      // a régua da mensagem (`ingerir`): a reentrega bate no unique, antes da pausa.
      const r = await ingerir("eco", () =>
        ingestMetaEcho(admin, e, { organizationId: session.organizationId }),
      );
      desfechos.push(`eco:${r.status}`);
      if (r.status === "failed" || r.status === "no_session") {
        logger.error("[meta.ingest] eco do app não ingerido", {
          request_id: requestId,
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          external_id: e.externalId,
          phone_number_id: e.phoneNumberId,
        });
      }
      continue;
    }

    if (e.kind === "app_contact_sync") {
      // Coexistência: contato criado/editado no ENDEREÇO do app. Entra no CRM com
      // o nome do celular — sem conversa, sem mensagem e sem tocar na IA, porque
      // nada foi trocado (ver `ingestMetaAppContactSync`). Mesma régua de
      // falha da mensagem: reaplicar o mesmo contato não muda nada.
      const r = await ingerir("contato", () =>
        ingestMetaAppContactSync(admin, e, { organizationId: session.organizationId }),
      );
      desfechos.push(`contato:${r.status}`);
      if (r.status === "failed" || r.status === "no_session") {
        logger.error("[meta.ingest] contato do app não sincronizado", {
          request_id: requestId,
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          phone_number_id: e.phoneNumberId,
        });
      }
      continue;
    }

    // O aviso ao atendente não tem linha em `messages`: o retorno dele vai para o
    // histórico da automação. Sem rastreio nosso, não faz nada.
    if (e.kind === "message_status" && e.rastreio) {
      await registrarEntregaDoAviso(admin, session.organizationId, {
        rastreio: e.rastreio,
        status: e.status,
        codigoDoErro: e.errorCode,
      });
    }

    if (e.kind === "template_status") {
      await admin
        .from("meta_templates")
        .update({ status: e.event, rejected_reason: e.reason, updated_at: now })
        .eq("organization_id", session.organizationId)
        .eq("waba_id", e.wabaId)
        .eq("name", e.templateName)
        .eq("language", e.templateLanguage);
    } else if (e.status === "failed") {
      // A recusa da plataforma chega DEPOIS do 200 (131047 fora da janela,
      // 131026 número não registrado, 132015 template pausado). O evento inteiro
      // vira colunas como no ramo de baixo — e a falha emite `message.failed`
      // para quem integra (#1614), que até aqui não tinha gatilho nenhum.
      //
      // `.neq("status", "failed")` é o "uma vez": a Meta reentrega o mesmo
      // status enquanto não recebe 2xx, e cada reentegra seria mais um aviso
      // para o sistema do integrador sobre a MESMA falha. Só a primeira
      // atualiza uma linha, e só a primeira devolve linha — `linha` é o gatilho
      // da emissão, então 0 linhas = 0 eventos.
      const { data: linha } = await admin
        .from("messages")
        .update(statusUpdate(e, now))
        .eq("organization_id", session.organizationId)
        .eq("external_id", e.externalId)
        .neq("status", "failed")
        .select(
          "id, conversation_id, contact_id, sent_via, error_code, error_message, contacts:contact_id(phone_number)",
        )
        .maybeSingle();
      if (linha) {
        const falha = linha as {
          id: string;
          conversation_id: string | null;
          contact_id: string | null;
          sent_via: string | null;
          error_code: string | null;
          error_message: string | null;
          // FK de N para 1: o PostgREST devolve OBJETO em tempo de execução,
          // embora a tipagem gerada diga lista. `telefoneDoEmbed` aceita os dois.
          contacts: EmbedDoContato;
        };
        await emitirFalhaDeEntrega(admin, {
          organizationId: session.organizationId,
          source: "meta-status-webhook",
          requestId,
          falha: {
            message_id: falha.id,
            conversation_id: falha.conversation_id,
            contact_id: falha.contact_id,
            contact: telefoneDoEmbed(falha.contacts),
            sent_via: falha.sent_via,
            erro: { codigo: falha.error_code ?? "", titulo: falha.error_message },
          },
        });
      }
    } else {
      // O evento inteiro vira colunas, não só `status`: quando a Meta ACEITA o
      // template e reprova a entrega depois, o motivo só existe aqui. Ver
      // `lib/channels/meta/status-update.ts`.
      //
      // `failed` é final (D-130): um `sent`/`delivered` atrasado não pode devolver a
      // linha a `sent` e esconder a falha. E o carimbo de entrega e de leitura vale
      // o PRIMEIRO: a Meta reentrega o mesmo status, e reescrever `delivered_at`
      // andava a hora para frente a cada reentrega.
      const { delivered_at, read_at, ...atualizacao } = statusUpdate(e, now);
      await admin
        .from("messages")
        .update(atualizacao)
        .eq("organization_id", session.organizationId)
        .eq("external_id", e.externalId)
        .neq("status", "failed");
      if (delivered_at) {
        await admin
          .from("messages")
          .update({ delivered_at })
          .eq("organization_id", session.organizationId)
          .eq("external_id", e.externalId)
          .neq("status", "failed")
          .is("delivered_at", null);
      }
      if (read_at) {
        await admin
          .from("messages")
          .update({ read_at })
          .eq("organization_id", session.organizationId)
          .eq("external_id", e.externalId)
          .neq("status", "failed")
          .is("read_at", null);
      }
    }
  }

  // Tentar de novo conserta: a Meta reentrega o que não recebe 2xx.
  // A entrega fica guardada também: se ela parar de reentregar antes de o banco voltar, o
  // cron `webhook-replay` a reprocessa. O que já entrou bate no unique.
  if (pedirReentrega) {
    await arquivarEntregaDaMeta(
      admin,
      { sessao: session, token, rawBody, headers: req.headers },
      `${PREFIXO_TRANSITORIA} entrega com mensagem que o banco não gravou`,
    );
    return pedirReentregaAMeta(requestId);
  }

  // Tentar de novo NÃO conserta: 200, e o corpo cru fica no arquivo com o motivo.
  if (falhasDefinitivas.length > 0) {
    await arquivarEntregaDaMeta(
      admin,
      { sessao: session, token, rawBody, headers: req.headers },
      `ingestao: ${falhasDefinitivas.join("; ")}`,
    );
  }

  // 200 para o que foi processado, inclusive para evento que não nos
  // interessa: a Meta re-entrega tudo que não recebe 2xx, e recusar o que
  // ignoramos vira re-tentativa em backoff por horas.
  // `outcomes` no corpo: quem depura vê o que aconteceu com cada evento em vez de
  // ler um contador que não distingue sucesso de falha.
  return NextResponse.json(
    { received: eventos.length, outcomes: desfechos },
    { status: 200 },
  );
}
