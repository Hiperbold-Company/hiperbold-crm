/**
 * Ingestão da instância UAZAPI: mensagem lida → contato, conversa, mensagem.
 *
 * A leitura do payload é do módulo puro ao lado (`./webhook.ts`); aqui moram os
 * EFEITOS, pelo mesmo motivo do irmão intermediado: o que decide dá para provar
 * sem banco, e o que escreve fica pequeno.
 *
 * ─── Idempotência ───────────────────────────────────────────────────────────
 *
 * O servidor reentrega quando não recebe 200, e reentrega o MESMO evento. A
 * chave é `(organization_id, external_id)` no INSERT, com captura do `23505`,
 * exatamente como os outros canais: sem isso, uma retentativa duplica a
 * mensagem no inbox.
 *
 * Por isso a falha do banco LANÇA (`lancarFalhaDeIngestao`), e nunca volta como
 * `ignored`: a entrada pede a reentrega da passageira e registra a definitiva.
 *
 * ─── O eco do nosso envio ───────────────────────────────────────────────────
 *
 * O webhook NÃO filtra o que saiu pela API (ver `registrarWebhookUazapi`), então
 * três saídas chegam por aqui e parecem iguais: a digitada no aparelho, a que
 * outro sistema mandou pelo mesmo número, e o eco do nosso próprio envio.
 *
 * GRAVAR a linha é tolerante nas três: o eco que chega antes de o envio saber o
 * id vira linha que o próprio envio apaga por id exato, e o que chega depois
 * bate no unique. PAUSAR a IA é estrito, na direção oposta: só não pausa quando
 * a saída veio pela API E há um envio nosso em voo que a explica. Calar a IA
 * porque ela mesma falou é o defeito que o canal por QR já pagou (#519).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { ehAvisoAoAtendente } from "@/lib/automacoes/aviso-na-ingestao";
import { encontrarContatoPorTelefone } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import { marcarConversaComMensagem } from "@/lib/channels/marcar-conversa";
import { pausarIaPorAtendimentoManual } from "@/lib/escalacao/atendimento-manual";
import { consumirRespostaDoSuporteNoWhatsApp } from "@/lib/escalacao/resposta-whatsapp-ao-caso";
import {
  CHAVE_RESPOSTA_AUTOMATICA,
  saidaEhRespostaAutomaticaDoApp,
} from "@/lib/escalacao/resposta-automatica-do-app";

import { estamparAtribuicaoDoContato, metadataDoAnuncio } from "@/lib/leads/atribuicao-de-anuncio";
import { ancoraCtwaDaMensagem } from "@/lib/leads/prova-meta-lead-submitted";

import { UAZAPI_REFERENCIA_DE_MIDIA } from "../adapters/uazapi";
import { ehEntradaTardia, METADATA_DA_ENTRADA_TARDIA, type Reprocessamento } from "../entrada-reprocessada";
import { MOTIVO_TITULAR_APAGADO } from "../meta/titular-apagado";
import { aplicarEfeitosPosEntrada } from "../pos-entrada";
import {
  aplicarEfeitosDaEntradaTardia,
  conferirEfeitosDaRepetida,
  marcarConversaTardia,
  pausarPelaSaidaRetomada,
} from "../refazer-efeitos";
import { mensagemDeTitularApagado } from "../titular-na-retomada";

import { ehFalhaTransitoria, lancarFalhaDeIngestao } from "@/lib/waha/falha-transitoria";

import type { UazapiMensagemLida, UazapiTipoDeMensagem } from "./webhook";

export interface UazapiIngestResult {
  status: "ingested" | "duplicate" | "ignored";
  conversationId?: string;
  messageId?: string;
  /** Por que foi ignorado — vai para o arquivo do webhook, e é o que se lê quando "sumiu". */
  reason?: string;
}

const CANAL = "uazapi";

/** O banco não reclamou e não devolveu a linha: sem código, a régua trata como passageira. */
const SEM_ID = { message: "sem id" };

/** O que a lista de conversas mostra quando a mensagem não tem texto. */
const ROTULO: Record<Exclude<UazapiTipoDeMensagem, "text">, string> = {
  image: "Imagem",
  video: "Vídeo",
  audio: "Áudio",
  document: "Documento",
  sticker: "Figurinha",
};

export async function ingestUazapiMensagem(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    channelSessionId: string;
    msg: UazapiMensagemLida;
    requestId?: string;
    /** Só o cron de reprocessamento passa isto. Ver `../entrada-reprocessada.ts`. */
    reprocessamento?: Reprocessamento;
  },
): Promise<UazapiIngestResult> {
  const { msg } = input;
  const tardia = ehEntradaTardia(input.reprocessamento, msg.sentAt);

  // O aviso da automação ao atendente (D-261), nas duas pontas: o eco na conexão
  // que enviou e a entrada na conexão de quem recebe. Antes do contato.
  if (
    await ehAvisoAoAtendente(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      direction: msg.direction,
      externalId: msg.externalId,
      texto: msg.text,
      // Na saída o destino é o chat; na entrada, a própria conexão (lida lá).
      telefoneDoDestino: msg.direction === "outbound" ? msg.phone : null,
    })
  ) {
    return { status: "ignored", reason: "aviso_ao_atendente" };
  }

  // O número interno de avisos não vira atendimento, e a resposta dele a um caso é consumida
  // aqui: antes do contato, porque é o nascimento da conversa que pede rodízio e aciona a IA.
  if (
    await consumirRespostaDoSuporteNoWhatsApp(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      identidade: { kind: msg.phone ? "phone" : msg.lid ? "lid" : "unknown", phone: msg.phone, lid: msg.lid },
      direction: msg.direction,
      texto: msg.text,
      externalId: msg.externalId,
    })
  ) {
    return { status: "ignored", reason: "numero_interno_de_aviso" };
  }

  const enviadaEm = msg.sentAt ?? input.reprocessamento?.recebidaEm ?? new Date().toISOString();
  if (
    input.reprocessamento &&
    (await mensagemDeTitularApagado(admin, {
      organizationId: input.organizationId,
      telefone: msg.phone,
      lid: msg.lid,
      enviadaEm,
    }))
  ) {
    return { status: "ignored", reason: MOTIVO_TITULAR_APAGADO };
  }

  const contactId = await upsertContact(admin, input.organizationId, msg);
  if (contactId === "sem_identidade") return { status: "ignored", reason: "sem_identidade_utilizavel" };

  // Antes da mensagem e dos efeitos de entrada: o nascimento do negócio copia o
  // `source_metadata` do contato. Best-effort (a função loga e não lança).
  if (msg.anuncio) await estamparAtribuicaoDoContato(admin, input.organizationId, contactId, msg.anuncio);

  const { data: conversa, error: erroConversa } = await admin.rpc("fn_upsert_wa_conversation", {
    p_org: input.organizationId,
    p_contact: contactId,
    p_session: input.channelSessionId,
  });
  if (erroConversa || !conversa) lancarFalhaDeIngestao("conversa_nao_resolvida", erroConversa ?? SEM_ID);
  const conversationId = conversa as string;

  // A saudação que o app WhatsApp Business manda sozinho. Saída pela API
  // desta instância fica de fora: é outro sistema respondendo, e robô responde em
  // 1 s. Robô ligado como aparelho conectado não se distingue da saudação.
  const respostaAutomatica =
    msg.direction === "outbound" &&
    !msg.viaApi &&
    (await saidaEhRespostaAutomaticaDoApp(admin, {
      organizationId: input.organizationId,
      conversationId,
      tipo: msg.tipo,
      enviadaEm: msg.sentAt ? new Date(msg.sentAt) : null,
    }));

  const inserted = await insertMessage(admin, {
    organizationId: input.organizationId,
    conversationId,
    contactId,
    channelSessionId: input.channelSessionId,
    msg,
    respostaAutomatica,
    tardia,
  });
  if (inserted === "duplicate") {
    await conferirEfeitosDaRepetida(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      externalId: msg.externalId,
    });
    return { status: "duplicate", conversationId };
  }

  // Não carimba no `duplicate`: a reentrega é a MESMA mensagem, e somar de novo
  // inflaria o contador de não lidas a cada retentativa do servidor.
  const carimbo = {
    organizationId: input.organizationId,
    conversationId,
    direction: msg.direction,
    preview: (msg.text ?? (msg.tipo === "text" ? "" : ROTULO[msg.tipo])).slice(0, 200),
    // A hora em que a mensagem foi ESCRITA, não a da entrega do webhook: a ordem
    // da lista e a janela usam este campo, e numa reentrega atrasada divergem.
    at: enviadaEm,
    canal: CANAL,
  } as const;
  // Saída retomada, mesmo recente: só para a frente, para não zerar as não lidas de quem escreveu depois.
  if (input.reprocessamento && msg.direction === "outbound") await marcarConversaTardia(admin, carimbo);
  else if (!tardia) await marcarConversaComMensagem(admin, carimbo);

  if (msg.tipo !== "text") {
    await pedirPersistenciaDaMidia(admin, input.organizationId, conversationId, inserted);
  }

  if (tardia && msg.direction === "inbound") {
    await aplicarEfeitosDaEntradaTardia(admin, {
      organizationId: input.organizationId,
      contactId,
      conversationId,
      messageId: inserted,
      channelSessionId: input.channelSessionId,
      texto: msg.text,
      nomeDoContato: msg.displayName,
      requestId: input.requestId,
      origem: "uazapi_replay",
      enviadaEm: carimbo.at,
      previa: carimbo.preview,
    });
  } else if (msg.direction === "inbound") {
    // Opt-out, nascimento do lead e despacho do agente são regra do PRODUTO, não
    // deste transporte: o passo compartilhado decide, igual para todo canal.
    await aplicarEfeitosPosEntrada(admin, {
      organizationId: input.organizationId,
      contactId,
      conversationId,
      messageId: inserted,
      channelSessionId: input.channelSessionId,
      texto: msg.text,
      nomeDoContato: msg.displayName,
      requestId: input.requestId,
      origem: "uazapi_webhook",
    });
  } else if (!(msg.viaApi && (await ehEcoDeEnvioNosso(admin, input.organizationId, conversationId, msg, input.reprocessamento ? enviadaEm : null)))) {
    // Alguém de FORA do CRM respondeu este cliente: uma pessoa no aparelho ou
    // outro sistema pelo mesmo número. Nos dois casos a IA responder junto é
    // o cliente recebendo duas respostas.
    const pausa = {
      organizationId: input.organizationId,
      conversationId,
      canal: CANAL,
      ...(respostaAutomatica ? { somenteSeJaSilenciada: true } : {}),
    };
    if (input.reprocessamento) await pausarPelaSaidaRetomada(admin, { ...pausa, em: enviadaEm });
    else await pausarIaPorAtendimentoManual(admin, pausa);
  }

  return { status: "ingested", conversationId, messageId: inserted };
}

/** Quanto tempo um envio nosso pode estar em voo e ainda explicar um eco. */
const JANELA_DO_ECO_MS = 60_000;

/**
 * Há um envio do CRM em voo nesta conversa que explica esta saída?
 *
 * Em voo = nasceu aqui (`ai`/`user`), ainda sem `external_id` e em
 * `queued`/`sending`: é exatamente a janela em que o eco não casa por id. Texto
 * compara o corpo; mídia só tem a existência do envio de mídia como prova, que
 * é mais fraca e fica escrita para ninguém supor o contrário.
 *
 * Erro de leitura responde `false`: na dúvida a IA pausa, que é o desfecho de
 * quando há um humano.
 *
 * `retomadaDe`: a hora da mensagem que volta pelo reprocessamento. O envio que a explica já saiu de
 * "em voo" (caiu, ou ficou sem id), então a janela é em volta dela e o status não filtra.
 */
async function ehEcoDeEnvioNosso(
  admin: SupabaseClient,
  organizationId: string,
  conversationId: string,
  msg: UazapiMensagemLida,
  retomadaDe: string | null,
): Promise<boolean> {
  const referencia = retomadaDe ? Date.parse(retomadaDe) : Date.now();
  let consulta = admin
    .from("messages")
    .select("body, type, metadata")
    .eq("organization_id", organizationId)
    .eq("conversation_id", conversationId)
    .eq("direction", "outbound")
    .in("sent_via", ["ai", "user"])
    .is("external_id", null)
    .gte("created_at", new Date(referencia - JANELA_DO_ECO_MS).toISOString());
  consulta = retomadaDe
    ? consulta.lte("created_at", new Date(referencia + JANELA_DO_ECO_MS).toISOString())
    : consulta.in("status", ["queued", "sending"]);
  const { data, error } = await consulta.limit(20);
  if (error) {
    logger.warn("[uazapi] checagem de eco falhou", { conversationId, detail: error.message });
    return false;
  }

  const corpo = (msg.text ?? "").trim();
  return ((data ?? []) as Array<{ body: string | null; type: string | null; metadata?: unknown }>).some((linha) => {
    if (msg.tipo !== "text") return (linha.type ?? "text") !== "text";
    const nossa = (linha.body ?? "").trim();
    if (corpo.length === 0 || nossa.length === 0) return false;
    if (nossa === corpo) return true;
    // Menu de botões/lista: o eco pode trazer o texto com as opções junto. A
    // linha nossa é o texto SEM elas, então vale o começo igual — só quando a
    // linha ofereceu opções, para não afrouxar a régua das outras mensagens.
    const comOpcoes = !!(linha.metadata as { interactive?: unknown } | null | undefined)?.interactive;
    return comOpcoes && corpo.startsWith(nossa);
  });
}

/**
 * Resolve o contato pela âncora que o evento trouxe: telefone quando há, `@lid`
 * quando só existe identidade opaca. Reusa a RPC do canal por QR, que já resolve
 * a corrida de dois webhooks simultâneos numa transação.
 */
async function upsertContact(
  admin: SupabaseClient,
  organizationId: string,
  msg: UazapiMensagemLida,
): Promise<string | "sem_identidade"> {
  const kind = msg.phone ? "phone" : msg.lid ? "lid" : null;
  if (!kind) return "sem_identidade";

  const existente = msg.phone ? await encontrarContatoPorTelefone(admin, organizationId, msg.phone) : null;
  const phone = existente?.phone_number
    ? canonicalPhoneBR(existente.phone_number)
    : msg.phone
      ? canonicalPhoneBR(msg.phone)
      : null;

  const { data, error } = await admin.rpc("fn_upsert_wa_contact", {
    p_org: organizationId,
    p_kind: kind,
    p_phone: phone,
    p_lid: kind === "lid" ? msg.lid : null,
    p_chat_id: msg.chatId,
    p_notify: msg.displayName,
  });
  if (error || !data) lancarFalhaDeIngestao("contato_nao_resolvido", error ?? SEM_ID);
  const contactId = data as string;

  // O telefone entra mesmo quando a âncora foi o `@lid`. `is null` no filtro:
  // não sobrescreve uma correção feita à mão na tela.
  if (msg.phone) {
    await admin
      .from("contacts")
      .update({ phone_number: canonicalPhoneBR(msg.phone) })
      .eq("id", contactId)
      .is("phone_number", null);
  }

  return contactId;
}

async function insertMessage(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    conversationId: string;
    contactId: string;
    channelSessionId: string;
    msg: UazapiMensagemLida;
    respostaAutomatica: boolean;
    tardia: boolean;
  },
): Promise<string | "duplicate"> {
  const { msg } = input;
  const temMidia = msg.tipo !== "text";

  const gravar = (externalId: string) => admin
    .from("messages")
    .insert({
      organization_id: input.organizationId,
      conversation_id: input.conversationId,
      contact_id: input.contactId,
      channel_session_id: input.channelSessionId,
      external_id: externalId,
      direction: msg.direction,
      // Toda linha nascida do webhook veio de FORA do CRM. O default da coluna é
      // `'crm'`, e as funções de fricção contam só `external_device`.
      sent_via: "external_device",
      status: msg.direction === "outbound" ? "sent" : "delivered",
      type: msg.tipo,
      body: msg.text,
      // O evento não traz o arquivo, só a mensagem: a referência é o id, e quem
      // sabe transformá-la em bytes é o `fetchInboundMedia` do adapter, chamado
      // pelo worker de persistência.
      ...(temMidia
        ? { media_url: `${UAZAPI_REFERENCIA_DE_MIDIA}${msg.externalId}`, media_mime: msg.mime }
        : {}),
      // `via_api` separa, depois, o que outro sistema mandou do que foi digitado
      // no aparelho: os dois são `external_device`, porque é esse o valor que o
      // envio procura para apagar o próprio eco.
      metadata: {
        ...(input.tardia ? METADATA_DA_ENTRADA_TARDIA : {}),
        ...(msg.viaApi ? { via_api: true } : {}),
        ...(input.respostaAutomatica ? { [CHAVE_RESPOSTA_AUTOMATICA]: true } : {}),
        // O anúncio DESTA mensagem: o contato guarda só o primeiro.
        ...metadataDoAnuncio(msg.anuncio),
        // O botão/item tocado: a mesma forma do canal oficial (`metadata.reply`).
        ...(msg.reply ? { reply: msg.reply } : {}),
        ...ancoraCtwaDaMensagem(msg.anuncio),
      },
      ...(msg.sentAt ? { sent_at: msg.sentAt } : {}),
    })
    .select("id")
    .maybeSingle();

  let { data, error } = await gravar(msg.externalId);

  // 23505 = unique (organization_id, external_id): desfecho ESPERADO de uma
  // reentrega. Tratar como falha faria a rota devolver 500 e o servidor reenviar
  // para sempre.
  //
  // Mas a chave é da ORGANIZAÇÃO, e o número A mandando para o número B quando os
  // dois são da mesma organização gera o MESMO id de mensagem nos dois webhooks (saída
  // de A, entrada de B). O segundo lado batia no unique e virava `duplicate`: a
  // mensagem sumia da conversa de B (D-130). Se a linha que já existe é de OUTRA
  // conexão, o lado que chega é outra mensagem: grava com o id marcado pela conexão
  // (a reentrega desse lado bate no unique do id marcado e segue sendo `duplicate`).
  // O id original fica na referência de mídia, que é o que o provedor entende.
  if (error?.code === "23505") {
    const { data: existente, error: erroDaLeitura } = await admin
      .from("messages")
      .select("channel_session_id")
      .eq("organization_id", input.organizationId)
      .eq("external_id", msg.externalId)
      .maybeSingle();
    // Sem esta leitura não se sabe se é reentrega ou a mensagem da outra ponta: dizer
    // `duplicate` aqui perderia a segunda.
    if (erroDaLeitura && ehFalhaTransitoria(erroDaLeitura)) {
      lancarFalhaDeIngestao("uazapi_ingest_duplicate_lookup_failed", erroDaLeitura);
    }
    const outraConexao =
      existente && (existente as { channel_session_id: string | null }).channel_session_id !== input.channelSessionId;
    if (!outraConexao) return "duplicate";
    ({ data, error } = await gravar(`${msg.externalId}~${input.channelSessionId}`));
    if (error?.code === "23505") return "duplicate";
  }
  if (error || !data) lancarFalhaDeIngestao("uazapi_ingest_insert_failed", error ?? SEM_ID);
  return (data as { id: string }).id;
}

/**
 * Pede a persistência dos bytes. Mesmo evento e mesmo payload dos outros canais:
 * o consumidor é um só (`workers/media-persist-worker.ts`).
 *
 * Best-effort: a mensagem já está gravada e visível, e derrubar a ingestão aqui
 * trocaria uma mídia faltando por uma tempestade de reentregas.
 */
async function pedirPersistenciaDaMidia(
  admin: SupabaseClient,
  organizationId: string,
  conversationId: string,
  messageId: string,
): Promise<void> {
  const { error } = await admin.rpc("emit_event" as never, {
    p_event_type: "media.persist_requested",
    p_entity_kind: "message",
    p_entity_id: messageId,
    p_payload: { message_id: messageId, conversation_id: conversationId },
    p_metadata: { source: "uazapi_webhook" },
    p_organization_id: organizationId,
  } as never);
  if (error) {
    logger.warn("[uazapi] emit media.persist_requested falhou", { messageId, detail: error.message });
  }
}
