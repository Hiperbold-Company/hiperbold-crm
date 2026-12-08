/**
 * Adapter do canal social oficial (Instagram Direct e Messenger pela Meta).
 *
 * Tradutor de formato, como todo adapter: a janela de 24h é da cadeia
 * `before_send` (`freeformOutsideWindow: false` na matriz), não daqui.
 *
 * O destinatário é o IGSID/PSID guardado na conversa
 * (`conversations.provider_conversation_id`, gravado pela ingestão) e chega em
 * `envelope.providerConversationId`. `resolveRecipient` só diz "há endereço":
 * o contato não carrega o id da rede.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { lerComTeto } from "@/lib/messaging/media/ler-com-teto";
import { MAX_MEDIA_BYTES, MediaTooLargeError } from "@/lib/messaging/media/types";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ChannelAdapter, OutboundEnvelope } from "../types";
import { CHANNEL_PROVIDER_META_SOCIAL } from "../capabilities";
import { fraseDaFalhaDeCanal } from "../frases-de-falha";
import { textoComOpcoesNumeradas } from "../opcoes-numeradas";
import { tetoDoTexto, type PlataformaMetaSocial } from "./constantes";
import { ErroDaMeta, ehErroDeLimite, enviar, montarEnvioComMensagem, montarEnvios, type RequisicaoDeEnvio } from "./oauth";
import { formaDasOpcoesNoDirect } from "./opcoes-do-direct";
import { credencialDaConta } from "./store";
import { registrarEnvio } from "./envios";
import { MOTIVO_TOKEN_VENCE_EM_BREVE } from "./renovacao";

/** `status_reason` da sessão cujo token a Meta recusou no envio: a tela pede "Reconectar". */
export const MOTIVO_TOKEN_INVALIDO = "token_invalido";

/**
 * A Meta recusou o token num envio: a sessão passa a pedir "Reconectar" na
 * tela, e o vigia `channel-health` (pelo `checkHealth` abaixo) abre o aviso.
 * Usado pelo envio do Direct e pela fila de respostas a comentários.
 */
export async function marcarTokenInvalido(
  admin: SupabaseClient,
  organizationId: string,
  sessionId: string,
): Promise<void> {
  await admin
    .from("channel_sessions")
    .update({ status: "FAILED", status_reason: MOTIVO_TOKEN_INVALIDO, last_status_change_at: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .eq("id", sessionId);
}

const FRASE_DE_RESERVA = "A rede recusou o envio. Confira a conexão em Conexões › Redes sociais.";

/**
 * Erro da Meta no envio → código do canal (traduzido por `frases-de-falha.ts`).
 * Os códigos da Graph que mudam o que o operador faz:
 *   190 token inválido/vencido (ou o cliente tirou o app do portfólio / moveu
 *       a conta de portfólio) → reconectar;
 *   200 no Instagram: o dono desligou "Permitir acesso às mensagens";
 *   10 com "business or creator" ou "instagram_manage_messages" na mensagem:
 *       conta não profissional ou permissão faltando → ajustar e reconectar;
 *   10 / 2018278 / 2534022 fora da janela de 24h → esperar o cliente escrever;
 *   551 pessoa indisponível → não há o que fazer daqui.
 * Erros do login unificado:
 * https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/eligibility-and-troubleshooting
 */
export function codigoDaFalhaDeEnvio(err: ErroDaMeta, plataforma?: PlataformaMetaSocial): string {
  if (err.codigoDaMeta === 190 || err.status === 401) return "meta_social_token_invalid";
  if (plataforma === "instagram" && err.codigoDaMeta === 200) return "meta_social_messages_access_off";
  if (err.codigoDaMeta === 10 && /business or creator|instagram_manage_messages/i.test(err.message))
    return "meta_social_account_not_eligible";
  if (err.codigoDaMeta === 10 || err.codigoDaMeta === 2018278 || err.codigoDaMeta === 2534022)
    return "meta_social_outside_window";
  if (err.codigoDaMeta === 551) return "meta_social_recipient_unavailable";
  if (err.status === null) return "meta_social_error";
  return "meta_social_send_failed";
}

/**
 * A Meta recusou as OPÇÕES (botões ou respostas rápidas), e não a mensagem?
 * Só então o Direct reenvia, na hora e uma vez, o texto numerado. 4xx cuja
 * mensagem cita o que só a forma com opções leva — anexo, modelo, botão,
 * postback, payload ou respostas rápidas — e que o mapa de falhas não
 * reconhece como outra coisa. O código 100 sozinho NÃO basta: ele é o
 * "parâmetro inválido" genérico da Graph (destinatário inválido inclusive),
 * e o texto numerado seria recusado do mesmo jeito. Token, acesso desligado,
 * conta não profissional, janela de 24h, pessoa indisponível e limite de
 * chamadas seguem o tratamento de sempre — reenviar ali só repetiria a recusa. Rede (`status` nulo) e 5xx nunca: a
 * mensagem pode ter saído.
 */
export function ehRecusaDasOpcoesNoDirect(err: ErroDaMeta): boolean {
  if (err.status === null || err.status < 400 || err.status >= 500) return false;
  if (ehErroDeLimite(err)) return false;
  if (codigoDaFalhaDeEnvio(err, "instagram") !== "meta_social_send_failed") return false;
  return /attachment|template|button|postback|payload|quick_?repl/i.test(err.message);
}

export const metaSocialAdapter: ChannelAdapter = {
  provider: CHANNEL_PROVIDER_META_SOCIAL,
  resolveRecipient: (input) => (input.isGroup ? null : "provider-thread"),
  // A credencial é por conta, na sessão: não há configuração global a faltar.
  isConfigured: () => true,
  codes: {
    notConfigured: "meta_social_not_configured",
    sendFailed: "meta_social_send_failed",
    unknownError: "meta_social_error",
  },

  async send(envelope: OutboundEnvelope) {
    if (!envelope.providerConversationId)
      throw new Error("Aguarde uma mensagem do cliente para responder nesta rede.");
    if (envelope.kind !== "text" && envelope.kind !== "image")
      throw new Error("Este tipo de mensagem ainda não é suportado nesta rede.");
    const cred = await credencialDaConta(
      createAdminClient(),
      envelope.organizationId,
      envelope.sessionRef,
    );
    if (!cred) throw new Error("Reconecte esta conta em Conexões › Redes sociais.");
    const destino = {
      plataforma: cred.plataforma,
      contaId: envelope.sessionRef,
      // Instagram conectado pela Página: envia pela Página, com o token dela.
      paginaId: cred.paginaId,
      destinatario: envelope.providerConversationId,
    };
    const teto = tetoDoTexto(cred.plataforma);
    const admin = createAdminClient();

    // Erro da Meta → frase do operador (nunca o texto cru da Meta).
    const falha = async (err: unknown): Promise<never> => {
      if (err instanceof ErroDaMeta) {
        const codigo = codigoDaFalhaDeEnvio(err, cred.plataforma);
        // Token recusado: a sessão passa a pedir "Reconectar" na tela, e o
        // vigia `channel-health` (pelo `checkHealth` abaixo) abre o aviso.
        if (codigo === "meta_social_token_invalid") {
          await marcarTokenInvalido(admin, envelope.organizationId, cred.sessionId);
        }
        throw new Error(fraseDaFalhaDeCanal(codigo) ?? FRASE_DE_RESERVA);
      }
      throw err;
    };
    // TODO mid devolvido vira registro de envio nosso, na hora: o eco de cada
    // pedaço (e da imagem) chega pelo webhook sem `app_id` em parte dos casos,
    // e só o último mid vira `external_id` da mensagem.
    const registrar = (mid: string) =>
      registrarEnvio(admin, { organizationId: envelope.organizationId, channelSessionId: cred.sessionId, mid });
    const enviarEmSerie = async (envios: RequisicaoDeEnvio[]): Promise<string | null> => {
      let ultimo: string | null = null;
      for (const r of envios) {
        let mid: string;
        try {
          mid = await enviar(r, cred.token);
        } catch (err) {
          return falha(err);
        }
        await registrar(mid);
        ultimo = mid;
      }
      return ultimo;
    };

    // ─── Opções (botões ou respostas rápidas) ─────────────────────────────
    // A forma sai de `formaDasOpcoesNoDirect`; o que não cabe vai numerado.
    // `opcoesComoTexto: true` diz ao handler que a pessoa leu o texto
    // numerado, e ele grava esse texto e `entrega: "texto_numerado"`.
    if (envelope.kind === "text" && envelope.interactive) {
      const corpo = envelope.body ?? "";
      const numerado = textoComOpcoesNumeradas(corpo, envelope.interactive);
      const forma = formaDasOpcoesNoDirect({ plataforma: cred.plataforma, corpo, opcoes: envelope.interactive, teto });
      const comoTexto = async () => {
        const envios = montarEnvios({ ...destino, texto: numerado, teto });
        if (envios.length === 0) throw new Error("Mensagem vazia.");
        return enviarEmSerie(envios);
      };
      await envelope.beforeSend?.();
      if (forma.forma === "texto") return { externalId: await comoTexto(), opcoesComoTexto: true };
      let mid: string;
      try {
        mid = await enviar(montarEnvioComMensagem(destino, forma.message), cred.token);
      } catch (err) {
        if (!(err instanceof ErroDaMeta) || !ehRecusaDasOpcoesNoDirect(err)) return falha(err);
        // A Meta recusou as opções: o texto numerado sai já, uma vez.
        logger.warn("[meta-social.adapter] Meta recusou as opções do Direct: reenviando como texto numerado", {
          organization_id: envelope.organizationId,
          forma: forma.forma,
          status: err.status,
          codigo: err.codigoDaMeta,
          mensagem: err.message.slice(0, 200),
        });
        return { externalId: await comoTexto(), opcoesComoTexto: true };
      }
      await registrar(mid);
      // As respostas rápidas vão junto do texto numerado (no computador elas
      // não aparecem): o que a pessoa leu é o numerado.
      return { externalId: mid, ...(forma.forma === "respostas_rapidas" ? { opcoesComoTexto: true } : {}) };
    }

    const envios = montarEnvios({
      ...destino,
      texto: envelope.kind === "image" ? (envelope.media?.caption ?? null) : (envelope.body ?? ""),
      imagemUrl: envelope.kind === "image" ? (envelope.media?.url ?? null) : null,
      teto,
    });
    if (envios.length === 0) throw new Error("Mensagem vazia.");
    await envelope.beforeSend?.();
    return { externalId: await enviarEmSerie(envios) };
  },

  /** A mídia recebida vem com URL assinada da CDN da Meta, sem token. */
  async fetchInboundMedia(input) {
    const url = new URL(input.url);
    if (url.protocol !== "https:") throw new Error("Endereço de mídia inválido.");
    assertSafeOutboundUrl(url.toString());
    await assertDestinoResolvidoSeguro(url.hostname);
    const resposta = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!resposta.ok) throw new Error(`Falha ao baixar mídia (HTTP ${resposta.status}).`);
    const buffer = await lerComTeto(resposta, MAX_MEDIA_BYTES);
    if (!buffer) throw new MediaTooLargeError();
    return {
      buffer,
      mime:
        resposta.headers.get("content-type")?.split(";")[0]?.trim() ||
        input.hintMime ||
        "application/octet-stream",
    };
  },

  /**
   * Saúde lida da SESSÃO, sem ir à Meta: o que derruba este canal é token
   * vencido, perto de vencer (o cron `meta-social-tokens` marca) ou recusado
   * num envio. O vigia de conexão (`channel-health`) transforma a
   * resposta em aviso na Central, como faz com os outros canais.
   */
  async checkHealth(input) {
    const { data } = await createAdminClient()
      .from("channel_sessions")
      .select("status, status_reason, meta_social_token_encrypted, meta_social_token_expires_at, metadata")
      .eq("organization_id", input.organizationId)
      .eq("provider", CHANNEL_PROVIDER_META_SOCIAL)
      .eq("meta_social_account_id", input.sessionRef)
      .is("archived_at", null)
      .limit(1)
      .maybeSingle();
    if (!data) return { reachable: true, status: "FAILED", detail: "conexao_ausente" };
    const l = data as {
      status_reason: string | null;
      meta_social_token_encrypted: string | null;
      meta_social_token_expires_at: string | null;
      metadata: Record<string, unknown> | null;
    };
    if (!l.meta_social_token_encrypted)
      return { reachable: true, status: "FAILED", detail: "credencial_indisponivel" };
    if (l.meta_social_token_expires_at && Date.parse(l.meta_social_token_expires_at) <= Date.now())
      return { reachable: true, status: "FAILED", detail: "token_vencido" };
    if (l.metadata?.token_erro)
      return { reachable: true, status: "FAILED", detail: "renovacao_do_token_falhou" };
    if (l.status_reason === MOTIVO_TOKEN_INVALIDO)
      return { reachable: true, status: "FAILED", detail: "token_invalido" };
    if (l.status_reason === MOTIVO_TOKEN_VENCE_EM_BREVE)
      return { reachable: true, status: "FAILED", detail: "token_vence_em_breve" };
    if (l.status_reason === "assinatura_do_webhook_falhou")
      return { reachable: true, status: "FAILED", detail: "recebimento_nao_configurado" };
    return { reachable: true, status: "WORKING", detail: null };
  },
};
