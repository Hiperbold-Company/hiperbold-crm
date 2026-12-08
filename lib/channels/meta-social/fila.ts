/**
 * A fila de respostas a comentários do Instagram (migration 0991), consumida
 * pelo cron `meta-social-fila` a cada minuto.
 *
 * Regras, nesta ordem de importância:
 *  1. NUNCA enviar em dobro. A linha é reservada (`na_fila` → `enviando`) antes
 *     do envio, e só a reserva que mudou a linha envia. Primeiro envia, depois
 *     grava: se a gravação falhar, a linha fica `enviando` e não é reenviada —
 *     depois de `TRAVADA_APOS_MS` ela vira `falhou` ("sem confirmação").
 *  2. A resposta privada sai ANTES da pública do mesmo comentário. Responder em
 *     público antes deixa o comentário inelegível para a privada (erro 2534025,
 *     de um sistema em produção; NÃO CONFIRMADO NA DOC). A pública espera
 *     enquanto houver privada `na_fila` ou `enviando`.
 *  3. Teto por conta: `TETO_DE_RESPOSTAS_PRIVADAS_POR_HORA` privadas nos
 *     últimos 60 minutos. A pública não entra na conta (outro endpoint).
 *  4. Limite da Meta (códigos 4, 17, 32, 613 ou HTTP 429) reagenda com espera
 *     crescente e não é falha. Comentário com 7 dias ou mais, ou 2534025, vira
 *     `expirada`. Token recusado marca a sessão para reconectar (o mesmo
 *     tratamento do envio do Direct) e a linha espera.
 *  5. Todo desfecho FINAL (`enviada`, `falhou`, `expirada`) emite um evento no
 *     `event_log` (`instagram.resposta_enviada` / `instagram.resposta_falhou`),
 *     DEPOIS de gravar a linha, e só se a gravação deu certo (o evento espelha
 *     a linha: uma `enviada` que não gravou vira `falhou` sem confirmação na
 *     destrava, e é esse o desfecho emitido). Se a emissão falhar, loga e segue:
 *     a linha já está no estado final, e nada é revertido nem reenviado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { z } from "zod";

import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { codigoDaFalhaDeEnvio, marcarTokenInvalido } from "./adapter";
import { botaoDaRespostaPrivadaSchema, MAX_BOTOES_DA_RESPOSTA_PRIVADA, mensagemComBotoes, type BotaoDaRespostaPrivada } from "./botoes";
import { comentarioVencido } from "./comentarios";
import {
  ENTIDADE_DO_EVENTO_RESPOSTA,
  EVENTO_RESPOSTA_ENVIADA,
  EVENTO_RESPOSTA_FALHOU,
  TETO_DE_RESPOSTAS_PRIVADAS_POR_HORA,
  type EventoDesfechoDaResposta,
  type TipoDaFilaDeEnvio,
} from "./comentarios-contrato";
import { credencialDaSessao, type CredencialDoInstagram } from "./credencial";
import { HOST_GRAPH_FACEBOOK, VERSAO_DA_GRAPH_SOCIAL } from "./constantes";
import { registrarEnvio } from "./envios";
import { gravarRespostaPrivadaNoChat } from "./ingest";
import { ErroDaMeta, chamarMeta } from "./oauth";

const GRAPH = `${HOST_GRAPH_FACEBOOK}/${VERSAO_DA_GRAPH_SOCIAL}`;
const HORA_MS = 60 * 60 * 1000;
const MINUTO_MS = 60 * 1000;

/** Linhas lidas por rodada. A rodada é de minuto em minuto. */
export const LOTE_DA_FILA = 200;
/** `enviando` há mais que isto: a rodada que reservou morreu no meio. */
export const TRAVADA_APOS_MS = 10 * MINUTO_MS;
/** Falha de rede antes de desistir. Limite da Meta não conta aqui. */
export const MAX_TENTATIVAS_DE_REDE = 5;
/** Espera quando a Meta recusa o token: o tempo de alguém reconectar. */
export const ESPERA_DO_TOKEN_MS = 30 * MINUTO_MS;

/** Códigos de limite de chamadas da Graph API. */
const CODIGOS_DE_LIMITE: ReadonlySet<number> = new Set([4, 17, 32, 613]);
/** Comentário já não aceita resposta privada (de um sistema em produção). */
export const CODIGO_COMENTARIO_INELEGIVEL = 2534025;

export function ehErroDeLimite(err: ErroDaMeta): boolean {
  return err.status === 429 || (err.codigoDaMeta !== null && CODIGOS_DE_LIMITE.has(err.codigoDaMeta));
}

/** 2, 4, 8… minutos, até 1 hora. */
export function esperaCrescente(tentativas: number): number {
  return Math.min(Math.pow(2, Math.max(1, tentativas)) * MINUTO_MS, HORA_MS);
}

export interface RequisicaoDaFila {
  url: string;
  json?: Record<string, unknown>;
  form?: Record<string, string>;
}

/**
 * Resposta privada: POST /<PAGE_ID>/messages com `recipient.comment_id` e o
 * token da Página. Sem Página (login unificado), /<IG_ID>/messages com o
 * token do usuário do sistema: NÃO CONFIRMADO NA DOC (a doc só mostra a Página).
 * https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/private-replies
 *
 * Com botões, `message` é o modelo de botões (`attachment.template`, ver
 * `botoes.ts`); sem botões, só o texto, como sempre.
 */
export function requisicaoDaRespostaPrivada(input: {
  contaId: string;
  paginaId: string | null;
  commentId: string;
  texto: string;
  botoes?: readonly BotaoDaRespostaPrivada[] | null;
}): RequisicaoDaFila {
  const alvo = input.paginaId ?? input.contaId;
  const message = input.botoes && input.botoes.length > 0 ? mensagemComBotoes(input.texto, input.botoes) : { text: input.texto };
  return {
    url: `${GRAPH}/${encodeURIComponent(alvo)}/messages`,
    json: { recipient: { comment_id: input.commentId }, message },
  };
}

const botoesDaLinhaSchema = z.array(botaoDaRespostaPrivadaSchema).min(1).max(MAX_BOTOES_DA_RESPOSTA_PRIVADA);

/** Os botões gravados na linha, revalidados; inválido ou ausente = só texto. */
function botoesDaLinha(linha: LinhaDaFila): BotaoDaRespostaPrivada[] | null {
  if (linha.tipo !== "resposta_privada" || linha.botoes === null || linha.botoes === undefined) return null;
  const lido = botoesDaLinhaSchema.safeParse(linha.botoes);
  return lido.success ? lido.data : null;
}

/**
 * A Meta recusou os BOTÕES (e não a resposta)? Que a resposta privada aceita o
 * modelo de botões não está na doc; então, num 4xx de parâmetro, a fila reenvia
 * na hora só o texto, uma vez. Larga de propósito dentro da classe "parâmetro":
 * um reenvio a mais custa uma chamada; um a menos deixa a pessoa sem Direct.
 * Nunca para rede (`status` nulo), limite, comentário inelegível ou token: esses
 * seguem o tratamento de sempre.
 */
export function ehRecusaDosBotoes(err: ErroDaMeta): boolean {
  if (err.status === null || err.status < 400 || err.status >= 500) return false;
  if (ehErroDeLimite(err) || err.codigoDaMeta === CODIGO_COMENTARIO_INELEGIVEL) return false;
  if (codigoDaFalhaDeEnvio(err, "instagram") === "meta_social_token_invalid") return false;
  return err.codigoDaMeta === 100 || /attachment|template|button|postback|payload|quick_?repl|param|message\[/i.test(err.message);
}

/**
 * Resposta pública: POST /<COMMENT_ID>/replies com `message`. A doc pede token
 * de usuário; com o token da Página é NÃO CONFIRMADO NA DOC.
 * https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-comment/replies
 */
export function requisicaoDaRespostaPublica(commentId: string, texto: string): RequisicaoDaFila {
  return { url: `${GRAPH}/${encodeURIComponent(commentId)}/replies`, form: { message: texto } };
}

export interface ResumoDaFila {
  examinadas: number;
  enviadas: number;
  /** Voltaram para a fila: teto da conta, limite da Meta, rede, token. */
  reagendadas: number;
  /** Públicas esperando a privada do mesmo comentário. */
  aguardando: number;
  expiradas: number;
  falharam: number;
  /** `enviando` esquecidas por uma rodada que morreu, marcadas `falhou`. */
  destravadas: number;
}

interface LinhaDaFila {
  id: string;
  organization_id: string;
  channel_session_id: string;
  tipo: TipoDaFilaDeEnvio;
  comment_id: string;
  texto: string;
  tentativas: number;
  criado_em: string;
  /** Quem pediu (a automação grava `automacao:<pointer>:<enrollment>:<passo>`). */
  pedido_por: string | null;
  /** Só na privada: os botões (migration 1230). Nulo = só texto. */
  botoes?: unknown;
}

type Credencial = CredencialDoInstagram;

interface ContextoDaSessao {
  credencial: Credencial | null | undefined;
  /** Privadas que ainda cabem nesta hora; `undefined` = ainda não medido. */
  orcamento: number | undefined;
  /** Quando a privada mais velha da janela sai dela (e abre uma vaga). */
  liberaEm: string | null;
  /** Até quando cada tipo desta sessão está parado nesta rodada. */
  pausa: Partial<Record<TipoDaFilaDeEnvio, string>>;
}

/** Privadas que esta sessão enviou nos últimos 60 minutos, e quando a mais velha sai da janela. */
async function medirAJanela(
  admin: SupabaseClient,
  linha: LinhaDaFila,
  agora: Date,
): Promise<{ enviadas: number; liberaEm: string | null }> {
  const desde = new Date(agora.getTime() - HORA_MS).toISOString();
  const { data, error } = await admin
    .from("meta_social_fila_de_envio")
    .select("enviada_em")
    .eq("organization_id", linha.organization_id)
    .eq("channel_session_id", linha.channel_session_id)
    .eq("tipo", "resposta_privada")
    .eq("status", "enviada")
    .gte("enviada_em", desde)
    .order("enviada_em", { ascending: true })
    .limit(TETO_DE_RESPOSTAS_PRIVADAS_POR_HORA);
  if (error) throw new Error("meta_social_queue_window_failed");
  const linhas = (data ?? []) as { enviada_em: string }[];
  const maisVelha = linhas[0]?.enviada_em;
  return {
    enviadas: linhas.length,
    liberaEm: maisVelha ? new Date(Date.parse(maisVelha) + HORA_MS).toISOString() : null,
  };
}

/** `false` = a gravação falhou (já logada); a linha ficou como estava. */
async function atualizarLinha(
  admin: SupabaseClient,
  linha: LinhaDaFila,
  campos: Record<string, unknown>,
  agora: Date,
): Promise<boolean> {
  const { error } = await admin
    .from("meta_social_fila_de_envio")
    .update({ ...campos, atualizado_em: agora.toISOString() })
    .eq("organization_id", linha.organization_id)
    .eq("id", linha.id);
  if (error) {
    logger.error("[meta-social.fila] linha da fila não atualizada", {
      organization_id: linha.organization_id,
      codigo: error.code,
    });
    return false;
  }
  return true;
}

async function atualizarComentario(
  admin: SupabaseClient,
  linha: LinhaDaFila,
  campos: Record<string, unknown>,
): Promise<void> {
  const { error } = await admin
    .from("meta_social_comentarios")
    .update(campos)
    .eq("organization_id", linha.organization_id)
    .eq("comment_id", linha.comment_id);
  if (error) {
    logger.warn("[meta-social.fila] estado do comentário não gravado", {
      organization_id: linha.organization_id,
      codigo: error.code,
    });
  }
}

type LinhaDoDesfecho = Pick<LinhaDaFila, "id" | "organization_id" | "channel_session_id" | "tipo" | "comment_id" | "pedido_por">;

/**
 * Emite o evento de desfecho da linha. Chamado só DEPOIS de a linha ir ao
 * estado final: falhar aqui loga e segue, sem reverter nem reenviar. O payload
 * nunca leva texto (nem da resposta nem do comentário).
 */
async function emitirDesfecho(
  admin: SupabaseClient,
  linha: LinhaDoDesfecho,
  desfecho: { enviada: true } | { enviada: false; motivo: string },
): Promise<void> {
  const payload: EventoDesfechoDaResposta = {
    organization_id: linha.organization_id,
    channel_session_id: linha.channel_session_id,
    comment_id: linha.comment_id,
    tipo: linha.tipo,
    pedido_por: linha.pedido_por ?? null,
    ...(desfecho.enviada ? {} : { motivo: desfecho.motivo }),
  };
  try {
    const { error } = await admin.rpc("emit_event", {
      p_event_type: desfecho.enviada ? EVENTO_RESPOSTA_ENVIADA : EVENTO_RESPOSTA_FALHOU,
      p_entity_kind: ENTIDADE_DO_EVENTO_RESPOSTA,
      p_entity_id: linha.id,
      p_payload: payload,
      p_metadata: { actor_kind: "system", source: "cron/meta-social-fila" },
      p_organization_id: linha.organization_id,
    });
    if (error) {
      logger.error("[meta-social.fila] evento de desfecho não emitido", {
        organization_id: linha.organization_id,
        codigo: error.code,
      });
    }
  } catch (err) {
    logger.error("[meta-social.fila] evento de desfecho não emitido", {
      organization_id: linha.organization_id,
      detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro",
    });
  }
}

/** Reserva a linha para esta rodada. `false` = outra rodada já a pegou. */
async function reservar(admin: SupabaseClient, linha: LinhaDaFila, agora: Date): Promise<boolean> {
  const { data, error } = await admin
    .from("meta_social_fila_de_envio")
    .update({ status: "enviando", tentativas: linha.tentativas + 1, atualizado_em: agora.toISOString() })
    .eq("organization_id", linha.organization_id)
    .eq("id", linha.id)
    .eq("status", "na_fila")
    .select("id");
  if (error) throw new Error("meta_social_queue_claim_failed");
  return (data ?? []).length === 1;
}

async function destravar(admin: SupabaseClient, agora: Date): Promise<number> {
  const limite = new Date(agora.getTime() - TRAVADA_APOS_MS).toISOString();
  const { data, error } = await admin
    .from("meta_social_fila_de_envio")
    .update({ status: "falhou", erro: "envio_sem_confirmacao", atualizado_em: agora.toISOString() })
    .eq("status", "enviando")
    .lt("atualizado_em", limite)
    .select("id, organization_id, channel_session_id, tipo, comment_id, pedido_por");
  if (error) throw new Error("meta_social_queue_unstick_failed");
  const linhas = (data ?? []) as LinhaDoDesfecho[];
  for (const l of linhas) {
    if (l.tipo === "resposta_privada") {
      await atualizarComentario(admin, l as LinhaDaFila, {
        resposta_privada_status: "falhou",
        resposta_privada_erro: "envio_sem_confirmacao",
      });
    }
    await emitirDesfecho(admin, l, { enviada: false, motivo: "envio_sem_confirmacao" });
  }
  return linhas.length;
}

type Desfecho = "enviada" | "reagendada" | "aguardando" | "expirada" | "falhou" | "pulada";

/**
 * Uma rodada da fila. Lança só se a leitura da fila falhar; o erro de UMA
 * linha não interrompe as outras.
 */
export async function processarFilaMetaSocial(
  admin: SupabaseClient,
  agora: Date = new Date(),
  fetcher?: typeof fetch,
): Promise<ResumoDaFila> {
  const resumo: ResumoDaFila = {
    examinadas: 0,
    enviadas: 0,
    reagendadas: 0,
    aguardando: 0,
    expiradas: 0,
    falharam: 0,
    destravadas: await destravar(admin, agora),
  };

  const { data, error } = await admin
    .from("meta_social_fila_de_envio")
    .select("id, organization_id, channel_session_id, tipo, comment_id, texto, tentativas, criado_em, pedido_por, botoes")
    .eq("status", "na_fila")
    .lte("proxima_tentativa_em", agora.toISOString())
    .order("criado_em", { ascending: true })
    .limit(LOTE_DA_FILA);
  if (error) throw new Error("meta_social_queue_read_failed");
  // Privadas antes das públicas: a pública do mesmo comentário, na mesma
  // rodada, já encontra a privada resolvida.
  const linhas = ((data ?? []) as LinhaDaFila[]).sort(
    (a, b) => Number(a.tipo === "resposta_publica") - Number(b.tipo === "resposta_publica"),
  );

  // Org parada (suspensa, em exclusão) não fala com o cliente: o que já estava na
  // fila quando ela parou fica esperando (expira pela regra de sempre) em vez de sair.
  const paradas = linhas.length > 0 ? new Set(await idsDeOrgsParadas(admin)) : new Set<string>();

  const contextos = new Map<string, ContextoDaSessao>();
  for (const linha of linhas) {
    if (paradas.has(linha.organization_id)) continue;
    resumo.examinadas += 1;
    let ctx = contextos.get(linha.channel_session_id);
    if (!ctx) {
      ctx = { credencial: undefined, orcamento: undefined, liberaEm: null, pausa: {} };
      contextos.set(linha.channel_session_id, ctx);
    }
    let d: Desfecho;
    try {
      d = await processarLinha(admin, linha, ctx, agora, fetcher);
    } catch (err) {
      // Erro NOSSO (banco) antes do envio: a linha fica como estava e a
      // próxima rodada tenta de novo.
      logger.error("[meta-social.fila] linha não processada", {
        organization_id: linha.organization_id,
        detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro",
      });
      d = "pulada";
    }
    if (d === "enviada") resumo.enviadas += 1;
    else if (d === "reagendada") resumo.reagendadas += 1;
    else if (d === "aguardando") resumo.aguardando += 1;
    else if (d === "expirada") resumo.expiradas += 1;
    else if (d === "falhou") resumo.falharam += 1;
  }
  return resumo;
}

async function processarLinha(
  admin: SupabaseClient,
  linha: LinhaDaFila,
  ctx: ContextoDaSessao,
  agora: Date,
  fetcher: typeof fetch | undefined,
): Promise<Desfecho> {
  const privada = linha.tipo === "resposta_privada";
  let comentario: ComentarioDaPrivada | undefined;

  const pausa = ctx.pausa[linha.tipo];
  if (pausa) {
    await atualizarLinha(admin, linha, { proxima_tentativa_em: pausa }, agora);
    return "reagendada";
  }

  if (privada) {
    const { data: cs, error: ec } = await admin
      .from("meta_social_comentarios")
      .select("criado_na_meta_em, recebido_em, autor_id, autor_usuario")
      .eq("organization_id", linha.organization_id)
      .eq("comment_id", linha.comment_id)
      .limit(1);
    if (ec) throw new Error("meta_social_comment_lookup_failed");
    const c = ((cs ?? []) as ComentarioDaPrivada[])[0];
    comentario = c;
    if (!c || comentarioVencido(c, agora)) {
      const gravou = await atualizarLinha(admin, linha, { status: "expirada", erro: c ? "prazo_de_7_dias" : "comentario_desconhecido" }, agora);
      if (c) await atualizarComentario(admin, linha, { resposta_privada_status: "expirada" });
      if (gravou) await emitirDesfecho(admin, linha, { enviada: false, motivo: c ? "prazo_de_7_dias" : "comentario_desconhecido" });
      return "expirada";
    }
    if (ctx.orcamento === undefined) {
      const janela = await medirAJanela(admin, linha, agora);
      ctx.orcamento = TETO_DE_RESPOSTAS_PRIVADAS_POR_HORA - janela.enviadas;
      ctx.liberaEm = janela.liberaEm;
    }
    if (ctx.orcamento <= 0) {
      const ate = ctx.liberaEm ?? new Date(agora.getTime() + MINUTO_MS).toISOString();
      ctx.pausa.resposta_privada = ate;
      await atualizarLinha(admin, linha, { proxima_tentativa_em: ate }, agora);
      return "reagendada";
    }
  } else {
    // A pública espera a privada do mesmo comentário sair (ou falhar, ou expirar).
    const { data: ps, error: ep } = await admin
      .from("meta_social_fila_de_envio")
      .select("status, proxima_tentativa_em")
      .eq("organization_id", linha.organization_id)
      .eq("tipo", "resposta_privada")
      .eq("comment_id", linha.comment_id)
      .limit(1);
    if (ep) throw new Error("meta_social_queue_order_failed");
    const p = ((ps ?? []) as { status: string; proxima_tentativa_em: string }[])[0];
    if (p && (p.status === "na_fila" || p.status === "enviando")) {
      const umMinuto = agora.getTime() + MINUTO_MS;
      const ate = new Date(Math.max(umMinuto, Date.parse(p.proxima_tentativa_em) || 0)).toISOString();
      await atualizarLinha(admin, linha, { proxima_tentativa_em: ate }, agora);
      return "aguardando";
    }
  }

  if (ctx.credencial === undefined) {
    ctx.credencial = await credencialDaSessao(admin, linha.organization_id, linha.channel_session_id);
  }
  const cred = ctx.credencial;
  if (!cred) {
    const gravou = await atualizarLinha(admin, linha, { status: "falhou", erro: "conta_indisponivel" }, agora);
    if (privada)
      await atualizarComentario(admin, linha, { resposta_privada_status: "falhou", resposta_privada_erro: "conta_indisponivel" });
    if (gravou) await emitirDesfecho(admin, linha, { enviada: false, motivo: "conta_indisponivel" });
    return "falhou";
  }

  if (!(await reservar(admin, linha, agora))) return "pulada";
  const tentativas = linha.tentativas + 1;

  const botoes = botoesDaLinha(linha);
  const montar = (comBotoes: boolean) =>
    privada
      ? requisicaoDaRespostaPrivada({
          contaId: cred.contaId,
          paginaId: cred.paginaId,
          commentId: linha.comment_id,
          texto: linha.texto,
          botoes: comBotoes ? botoes : null,
        })
      : requisicaoDaRespostaPublica(linha.comment_id, linha.texto);
  const enviar = (req: RequisicaoDaFila) =>
    chamarMeta(
      privada ? "resposta_privada" : "resposta_publica",
      req.url,
      { token: cred.token, ...(req.json ? { json: req.json } : { form: req.form }) },
      fetcher,
    );

  let resposta: Record<string, unknown>;
  /** O rastro dos botões na linha (para aprender com o primeiro envio real). */
  let metadados: Record<string, unknown> | null = botoes ? { botoes_enviados: botoes.length } : null;
  try {
    resposta = await enviar(montar(true));
  } catch (err) {
    if (!(err instanceof ErroDaMeta)) throw err;
    if (!botoes || !ehRecusaDosBotoes(err)) return tratarErroDaMeta(admin, linha, ctx, err, tentativas, agora);
    // A Meta recusou os botões: reenvia já, só o texto, uma vez. O rastro vai
    // para a linha ANTES do reenvio, para sobreviver a qualquer desfecho dele.
    metadados = {
      botoes_recusados: true,
      botoes_erro_status: err.status,
      botoes_erro_codigo: err.codigoDaMeta,
      botoes_erro_mensagem: err.message.slice(0, 200),
    };
    logger.warn("[meta-social.fila] Meta recusou os botões da resposta privada: reenviando só o texto", {
      organization_id: linha.organization_id,
      comment_id: linha.comment_id,
      status: err.status,
      codigo: err.codigoDaMeta,
    });
    await atualizarLinha(admin, linha, { metadados }, agora);
    try {
      resposta = await enviar(montar(false));
    } catch (err2) {
      if (!(err2 instanceof ErroDaMeta)) throw err2;
      logger.warn("[meta-social.fila] reenvio só com o texto também falhou", {
        organization_id: linha.organization_id,
        comment_id: linha.comment_id,
        status: err2.status,
        codigo: err2.codigoDaMeta,
      });
      return tratarErroDaMeta(admin, linha, ctx, err2, tentativas, agora);
    }
    metadados = { ...metadados, texto_sozinho_enviado: true };
    logger.info("[meta-social.fila] resposta privada saiu só com o texto depois da recusa dos botões", {
      organization_id: linha.organization_id,
      comment_id: linha.comment_id,
    });
  }

  // Saiu. Daqui em diante, nada reenvia: falha de gravação deixa a linha
  // `enviando`, e a rodada seguinte a destrava como falha sem confirmação.
  const idDaMeta =
    typeof resposta.message_id === "string"
      ? resposta.message_id
      : typeof resposta.id === "string"
        ? resposta.id
        : null;
  const quando = agora.toISOString();
  // O eco desta DM chega pelo webhook do Direct, e pode chegar em
  // milissegundos: o mid é registrado como envio nosso ANTES de qualquer outra
  // gravação, para o eco não virar mensagem "respondida pelo celular" (que
  // pausaria a IA).
  if (privada && idDaMeta) {
    await registrarEnvio(admin, {
      organizationId: linha.organization_id,
      channelSessionId: linha.channel_session_id,
      mid: idDaMeta,
    });
  }
  const gravou = await atualizarLinha(
    admin,
    linha,
    { status: "enviada", enviada_em: quando, resultado_id: idDaMeta, erro: null, ...(metadados ? { metadados } : {}) },
    agora,
  );
  if (privada) {
    ctx.orcamento = (ctx.orcamento ?? 1) - 1;
    ctx.liberaEm ??= new Date(agora.getTime() + HORA_MS).toISOString();
    await atualizarComentario(admin, linha, {
      resposta_privada_status: "enviada",
      resposta_privada_mid: idDaMeta,
      resposta_privada_em: quando,
      resposta_privada_erro: null,
    });
  } else {
    await atualizarComentario(admin, linha, { resposta_publica_id: idDaMeta, resposta_publica_em: quando });
  }
  if (gravou) await emitirDesfecho(admin, linha, { enviada: true });
  // Por último: o desfecho da automação não espera o Chat, e falha aqui só
  // vai ao log.
  if (privada && idDaMeta) await levarPrivadaAoChat(admin, linha, cred, comentario, resposta, idDaMeta, quando);
  return "enviada";
}

interface ComentarioDaPrivada {
  criado_na_meta_em: string | null;
  recebido_em: string;
  autor_id?: string | null;
  autor_usuario?: string | null;
}

/**
 * A privada que saiu entra na conversa do comentarista no Chat. O envio JÁ
 * aconteceu: nada aqui lança, reverte ou reenvia — falha só vai ao log.
 *
 * O destinatário é o `recipient_id` que a Meta devolveu no envio (o IGSID do
 * Direct, o mesmo `clienteId` do eco e das próximas mensagens); sem ele, o
 * autor do comentário.
 */
async function levarPrivadaAoChat(
  admin: SupabaseClient,
  linha: LinhaDaFila,
  cred: Credencial,
  comentario: ComentarioDaPrivada | undefined,
  resposta: Record<string, unknown>,
  mid: string,
  quando: string,
): Promise<void> {
  const daMeta = typeof resposta.recipient_id === "string" && resposta.recipient_id ? resposta.recipient_id : null;
  const doComentario = comentario?.autor_id || null;
  if (daMeta && doComentario && daMeta !== doComentario) {
    logger.warn("[meta-social.fila] destinatário da privada difere do autor do comentário", {
      organization_id: linha.organization_id,
      comment_id: linha.comment_id,
    });
  }
  const clienteId = daMeta ?? doComentario;
  if (!clienteId) {
    logger.warn("[meta-social.fila] privada enviada sem destinatário conhecido: não entrou no Chat", {
      organization_id: linha.organization_id,
      comment_id: linha.comment_id,
    });
    return;
  }
  try {
    const r = await gravarRespostaPrivadaNoChat(admin, {
      organizationId: linha.organization_id,
      channelSessionId: linha.channel_session_id,
      contaId: cred.contaId,
      clienteId,
      mid,
      texto: linha.texto,
      enviadaEm: quando,
      autorUsuario: comentario?.autor_usuario ?? null,
    });
    if (r.status === "ignored") {
      logger.warn("[meta-social.fila] privada enviada não entrou no Chat", {
        organization_id: linha.organization_id,
        comment_id: linha.comment_id,
        reason: r.reason,
      });
    } else if (r.status === "duplicate") {
      // O mid já era linha desta organização: o eco chegou antes do registro
      // e entrou pela ingestão do Direct (como "celular"). Rastro para achar.
      logger.warn("[meta-social.fila] privada já estava no Chat (eco antes do registro)", {
        organization_id: linha.organization_id,
        comment_id: linha.comment_id,
      });
    }
  } catch (err) {
    logger.error("[meta-social.fila] privada enviada não entrou no Chat", {
      organization_id: linha.organization_id,
      comment_id: linha.comment_id,
      detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro",
    });
  }
}

async function tratarErroDaMeta(
  admin: SupabaseClient,
  linha: LinhaDaFila,
  ctx: ContextoDaSessao,
  err: ErroDaMeta,
  tentativas: number,
  agora: Date,
): Promise<Desfecho> {
  const privada = linha.tipo === "resposta_privada";
  const voltarParaAFila = async (esperaMs: number, erro: string) => {
    const ate = new Date(agora.getTime() + esperaMs).toISOString();
    await atualizarLinha(admin, linha, { status: "na_fila", proxima_tentativa_em: ate, erro }, agora);
    return ate;
  };

  if (ehErroDeLimite(err)) {
    ctx.pausa[linha.tipo] = await voltarParaAFila(esperaCrescente(tentativas), `limite_da_meta:${err.codigoDaMeta ?? err.status}`);
    return "reagendada";
  }
  if (privada && err.codigoDaMeta === CODIGO_COMENTARIO_INELEGIVEL) {
    const gravou = await atualizarLinha(admin, linha, { status: "expirada", erro: `inelegivel:${CODIGO_COMENTARIO_INELEGIVEL}` }, agora);
    await atualizarComentario(admin, linha, { resposta_privada_status: "expirada" });
    if (gravou) await emitirDesfecho(admin, linha, { enviada: false, motivo: `inelegivel:${CODIGO_COMENTARIO_INELEGIVEL}` });
    return "expirada";
  }
  const codigo = codigoDaFalhaDeEnvio(err, "instagram");
  if (codigo === "meta_social_token_invalid") {
    await marcarTokenInvalido(admin, linha.organization_id, linha.channel_session_id);
    const ate = await voltarParaAFila(ESPERA_DO_TOKEN_MS, codigo);
    ctx.pausa.resposta_privada = ate;
    ctx.pausa.resposta_publica = ate;
    return "reagendada";
  }
  if (err.status === null && tentativas < MAX_TENTATIVAS_DE_REDE) {
    await voltarParaAFila(esperaCrescente(tentativas), "rede");
    return "reagendada";
  }
  const erro = `${codigo}:${err.codigoDaMeta ?? err.status ?? "rede"}`;
  const gravou = await atualizarLinha(admin, linha, { status: "falhou", erro }, agora);
  if (privada) await atualizarComentario(admin, linha, { resposta_privada_status: "falhou", resposta_privada_erro: erro });
  if (gravou) await emitirDesfecho(admin, linha, { enviada: false, motivo: erro });
  return "falhou";
}
