/**
 * O segundo passo do cron `webhook-replay`: os canais além do canal por QR
 * (`CANAIS_RETOMADOS_PELO_REPLAY`). O irmão, `./reprocessar-arquivo-de-webhook.ts`, cuida daquele.
 *
 * Relê duas famílias de `webhook_events_log`:
 *
 *   - `error` com `transitoria:`: o banco recusou por um instante;
 *   - `received` parada há mais de `ESPERA_MS`: o processo caiu no meio da entrega (esta também
 *     no canal por QR, cujo `transitoria:` é do irmão).
 *
 * Só MENSAGEM é reprocessada. Confirmação de entrega, queda de conexão, modelo e edição fora de
 * hora escreveriam um estado velho por cima do novo: essas linhas só são fechadas.
 *
 * A assinatura (ou o token) foi conferida ANTES de a linha ser arquivada, e a recusada não guarda
 * corpo. Aqui se confere de novo só de quem é a mensagem: a conta e o número.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ehBancoFora } from "@/lib/channels/banco-fora";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import {
  CANAIS_RETOMADOS_PELO_REPLAY,
  CHANNEL_PROVIDER_DATAFY,
  CHANNEL_PROVIDER_META,
  CHANNEL_PROVIDER_UAZAPI,
  CHANNEL_PROVIDER_WAHA,
  CHANNEL_PROVIDER_ZERNIO,
} from "@/lib/channels/capabilities";
import type { Reprocessamento } from "@/lib/channels/entrada-reprocessada";
import { ehFalhaDefinitiva } from "@/lib/channels/falha-da-ingestao";
import { graphPartnerRefsDaSessao } from "@/lib/channels/graph-parceiro/session";
import { acceptsInboundWebhook, inboundPayloadBelongsToSession } from "@/lib/channels/inbound";
import { lerEnvelopeMeta } from "@/lib/channels/meta/envelope";
import { ingestMetaEcho, ingestMetaInbound } from "@/lib/channels/meta/ingest";
import { parseMetaWebhook } from "@/lib/channels/meta/webhook";
import {
  avisarMensagemPerdida,
  ESPERA_MS,
  marcarMorta,
  MAX_TENTATIVAS,
  type LinhaArquivada,
  type ResultadoDoReplay,
} from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { lerEnvelopeUazapi } from "@/lib/channels/uazapi/envelope";
import { ingestUazapiMensagem } from "@/lib/channels/uazapi/ingest";
import { parseUazapiMensagem } from "@/lib/channels/uazapi/webhook";
import { avisoDoEvento } from "@/lib/channels/zernio/avisos";
import { lerEnvelopeZernio } from "@/lib/channels/zernio/envelope";
import { ingestZernioInbound } from "@/lib/channels/zernio/ingest";
import { parseZernioEdicao, parseZernioInbound } from "@/lib/channels/zernio/webhook";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { conferirContratoWaha, type WahaRoteamento } from "@/lib/waha/envelope";
import { FalhaTransitoriaDeIngestao, PREFIXO_TRANSITORIA } from "@/lib/waha/falha-transitoria";
import { dispatchWahaEvent } from "@/lib/waha/ingest";

type Admin = ReturnType<typeof createAdminClient>;

/** Mais velha que isso a entrada não é retomada: a conversa já andou por outro lado. */
export const IDADE_MAXIMA_DA_RETOMADA_MS = 72 * 60 * 60 * 1000;
const LOTE = 50;
const FALHAS_SEGUIDAS_PARA_PARAR = 3;

interface LinhaDeCanal extends LinhaArquivada {
  provider: string;
  status: string;
}

interface SessaoDoReplay {
  id: string;
  organization_id: string;
  provider: string;
  phone_number: string | null;
  meta_waba_id: string | null;
  /** O que a ingestão do canal por QR lê da conexão. */
  waha_session_name: string | null;
  status: string | null;
  is_warmup_complete: boolean | null;
  warmup_started_at: string | null;
}

type Desfecho = { ok: true; motivo: string | null } | { ok: false; motivo: string };

const FORA: Desfecho = { ok: true, motivo: "replay: evento sem mensagem a retomar" };

/** Reprocessa UMA entrega. LANÇA quando o banco falhou; `ok: false` é corpo que nunca vai entrar. */
export async function reprocessarEntrega(
  admin: SupabaseClient,
  sessao: SessaoDoReplay,
  payload: unknown,
  reprocessamento: Reprocessamento,
  requestId: string,
): Promise<Desfecho> {
  const rawBody = JSON.stringify(payload);
  const entrada = {
    session: { id: sessao.id, organization_id: sessao.organization_id, provider: sessao.provider, phone_number: sessao.phone_number },
    rawBody,
    headers: new Headers(),
    secret: null,
  };
  const dono = { organizationId: sessao.organization_id, channelSessionId: sessao.id };

  if (sessao.provider === CHANNEL_PROVIDER_WAHA) {
    const contrato = conferirContratoWaha(payload as WahaRoteamento);
    if (!contrato.ok) return { ok: false, motivo: "replay: corpo fora do contrato" };
    const { event } = contrato.envelope;
    if (event !== "message" && event !== "message.any") return FORA;
    // A saída do aparelho entra e pausa a IA; os comandos (#on/#off) não são reaplicados fora de hora.
    await dispatchWahaEvent(admin as never, sessao as never, contrato.envelope, requestId, reprocessamento);
    return { ok: true, motivo: null };
  }

  if (sessao.provider === CHANNEL_PROVIDER_UAZAPI) {
    const leitura = lerEnvelopeUazapi(rawBody);
    if (!leitura.ok) return { ok: false, motivo: "replay: corpo fora do contrato" };
    if (leitura.envelope.EventType !== "messages") return FORA;
    if (!(await inboundPayloadBelongsToSession(admin, entrada))) return FORA;
    const lida = parseUazapiMensagem(leitura.envelope);
    if (!lida.ok) return FORA;
    const r = await ingestUazapiMensagem(admin, { ...dono, msg: lida.msg, requestId, reprocessamento });
    return { ok: true, motivo: r.reason ?? null };
  }

  if (sessao.provider === CHANNEL_PROVIDER_ZERNIO) {
    const leitura = lerEnvelopeZernio(rawBody);
    if (!leitura.ok) return { ok: false, motivo: "replay: corpo fora do contrato" };
    if (!(await inboundPayloadBelongsToSession(admin, entrada))) return FORA;
    if (avisoDoEvento(leitura.envelope) || parseZernioEdicao(leitura.envelope)) return FORA;
    if (parseZernioInbound(leitura.envelope)?.kind !== "message") return FORA;
    const r = await ingestZernioInbound(admin, { ...dono, payload: leitura.envelope, reprocessamento });
    return { ok: true, motivo: r.reason ?? null };
  }

  if (sessao.provider === CHANNEL_PROVIDER_META || sessao.provider === CHANNEL_PROVIDER_DATAFY) {
    const leitura = lerEnvelopeMeta(rawBody);
    if (!leitura.ok) return { ok: false, motivo: "replay: corpo fora do contrato" };
    const parceiro = sessao.provider === CHANNEL_PROVIDER_DATAFY;
    const refs = parceiro
      ? await graphPartnerRefsDaSessao(admin, sessao.organization_id, sessao.id)
      : { wabaId: sessao.meta_waba_id, phoneNumberId: null };
    const recusadas: string[] = [];
    let mensagens = 0;
    for (const e of parseMetaWebhook(leitura.envelope)) {
      if (e.kind !== "inbound_message" && e.kind !== "outbound_echo") continue;
      if (refs.wabaId && e.wabaId && e.wabaId !== refs.wabaId) continue;
      if (parceiro && e.phoneNumberId !== refs.phoneNumberId) continue;
      mensagens += 1;
      // No canal oficial o número do evento é quem diz a conexão, dentro da organização do token.
      const donoDoEvento = {
        organizationId: sessao.organization_id,
        ...(parceiro ? { channelSessionId: sessao.id } : {}),
        reprocessamento,
      };
      const r =
        e.kind === "outbound_echo"
          ? await ingestMetaEcho(admin, e, donoDoEvento)
          : await ingestMetaInbound(admin, e, donoDoEvento);
      if (r.status !== "failed") continue;
      // Uma falha passageira refaz o lote inteiro: o que já entrou volta como repetido.
      if (r.transitoria) throw new FalhaTransitoriaDeIngestao("replay", { message: r.reason });
      recusadas.push(r.reason);
    }
    if (recusadas.length > 0) return { ok: false, motivo: `ingestao: ${recusadas.join("; ")}` };
    return mensagens > 0 ? { ok: true, motivo: null } : FORA;
  }
  return FORA;
}

async function lerLinhas(db: SupabaseClient, now: Date): Promise<LinhaDeCanal[]> {
  const base = (providers: string[]) =>
    db
      .from("webhook_events_log")
      .select("id, organization_id, channel_session_id, provider, status, payload_parsed, attempts, error_message, received_at")
      .in("provider", providers)
      .lt("received_at", new Date(now.getTime() - ESPERA_MS).toISOString())
      .gt("received_at", new Date(now.getTime() - IDADE_MAXIMA_DA_RETOMADA_MS).toISOString())
      .lt("attempts", MAX_TENTATIVAS)
      // Quem já falhou mais vai para o fim: linha ruim não segura a das outras empresas.
      .order("attempts", { ascending: true })
      .order("received_at", { ascending: true })
      .limit(LOTE);
  const [recusadas, paradas] = await Promise.all([
    base([...CANAIS_RETOMADOS_PELO_REPLAY]).eq("status", "error").like("error_message", `${PREFIXO_TRANSITORIA}%`),
    base([...CANAIS_RETOMADOS_PELO_REPLAY, CHANNEL_PROVIDER_WAHA]).eq("status", "received"),
  ]);
  const erro = recusadas.error ?? paradas.error;
  if (erro) throw new Error(`query_failed: ${erro.message}`);
  return ([...(recusadas.data ?? []), ...(paradas.data ?? [])] as LinhaDeCanal[]).sort(
    (a, b) => a.attempts - b.attempts || (a.received_at < b.received_at ? -1 : 1),
  );
}

export async function reprocessarArquivoDosCanais(admin: Admin, now: Date, requestId: string): Promise<ResultadoDoReplay> {
  const db = admin as unknown as SupabaseClient;
  const linhas = await lerLinhas(db, now);
  const r: ResultadoDoReplay = { lidas: linhas.length, processadas: 0, ainda_falhando: 0, desistidas: 0 };
  let seguidas = 0;

  for (const linha of linhas) {
    if (seguidas >= FALHAS_SEGUIDAS_PARA_PARAR) break;
    const tentativas = linha.attempts + 1;
    // A trava: duas rodadas juntas não pegam a mesma linha, e a entrega que acabou de fechar sai.
    const { data: minha, error: erroDaTrava } = await db
      .from("webhook_events_log")
      .update({ attempts: tentativas })
      .eq("id", linha.id)
      .eq("organization_id", linha.organization_id)
      .eq("attempts", linha.attempts)
      .eq("status", linha.status)
      .select("id");
    if (erroDaTrava) {
      seguidas += 1;
      r.ainda_falhando += 1;
      continue;
    }
    if ((minha ?? []).length === 0) continue;

    if (!linha.payload_parsed) {
      await marcarMorta(admin, linha, "replay: arquivo sem corpo legível", tentativas);
      // Linha que caiu no meio pode ser lote de histórico (corpo omitido): sem aviso.
      if (linha.status === "error") await avisarMensagemPerdida(admin, linha, tentativas);
      r.desistidas += 1;
      continue;
    }

    try {
      const base = () =>
        db
          .from("channel_sessions")
          .select(
            "id, organization_id, provider, phone_number, meta_waba_id, waha_session_name, status, is_warmup_complete, warmup_started_at",
          )
          .eq("id", linha.channel_session_id ?? "")
          .eq("organization_id", linha.organization_id);
      const { data: sessao, error } = await queryTolerantToMissingArchived(
        () => base().is(ARCHIVED_AT, null).maybeSingle(),
        () => base().maybeSingle(),
      );
      if (error) throw new FalhaTransitoriaDeIngestao("channel_sessions", error);
      const s = sessao as SessaoDoReplay | null;
      if (!s || s.provider !== linha.provider || (s.provider === CHANNEL_PROVIDER_DATAFY && !acceptsInboundWebhook(s.provider))) {
        await marcarMorta(admin, linha, "replay: canal inexistente ou arquivado", tentativas);
        r.desistidas += 1;
        continue;
      }

      const d = await reprocessarEntrega(db, s, linha.payload_parsed, { recebidaEm: linha.received_at }, requestId);
      const { error: erroDoFecho } = await db
        .from("webhook_events_log")
        .update({
          status: d.ok ? "processed" : "error",
          error_message: d.motivo?.slice(0, 500) ?? null,
          processed_at: now.toISOString(),
        })
        .eq("id", linha.id)
        .eq("organization_id", linha.organization_id);
      // Não fechou: a próxima rodada relê a linha e a mensagem volta como repetida.
      if (erroDoFecho) throw new FalhaTransitoriaDeIngestao("webhook_events_log", erroDoFecho);
      seguidas = 0;
      if (d.ok) r.processadas += 1;
      else {
        await avisarMensagemPerdida(admin, { ...linha, error_message: d.motivo }, tentativas);
        r.desistidas += 1;
      }
    } catch (err) {
      const detalhe = err instanceof Error ? err.message : String(err);
      const definitiva = ehFalhaDefinitiva(err);
      logger.warn("[webhook-replay] entrega ainda não entrou", {
        log_id: linha.id,
        organization_id: linha.organization_id,
        tentativas,
        definitiva,
        detail: detalhe.slice(0, 160),
      });
      // Só o banco fora do ar para a rodada; a linha que falha sozinha não segura as outras.
      seguidas = ehBancoFora(err) ? seguidas + 1 : 0;
      if (definitiva || tentativas >= MAX_TENTATIVAS) {
        await marcarMorta(admin, linha, detalhe, tentativas);
        await avisarMensagemPerdida(admin, { ...linha, error_message: detalhe }, tentativas);
        r.desistidas += 1;
      } else r.ainda_falhando += 1;
    }
  }
  return r;
}
