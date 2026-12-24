/**
 * GET|POST /api/v1/webhooks/meta-social — webhook do Instagram e do Messenger
 * pela conexão oficial da Meta. UM endereço para a instalação inteira (é o que
 * se cadastra no painel do app), não por sessão.
 *
 * GET: handshake (`hub.challenge` em TEXTO PURO, com o verify token da
 * instalação — o mesmo do WhatsApp oficial, `appDaMeta()`).
 *
 * POST: limite de taxa e teto do corpo → assinatura ANTES de parsear (qualquer
 * segredo da instalação) → leitura → para cada evento, a sessão de
 * `(plataforma pelo object, entry.id)` entre as não arquivadas. É a LINHA DO
 * BANCO que diz a organização; conta desconhecida é ignorada com 200.
 *
 * 200 quando a assinatura confere e nada ficou por tentar de novo: a Meta reentrega o que não
 * recebe 2xx, e recusar o que ignoramos (conta desconhecida, envelope assinado
 * fora do contrato, entrada sem `entry[].id`) viraria reentrega em backoff por
 * horas, sem nada que ela pudesse mudar.
 *
 * 503 quando algum evento falhou de um jeito que passa (banco fora do ar, leitura
 * da sessão): aí a reentrega é justamente o que salva a mensagem. A falha
 * DEFINITIVA (`ehFalhaDefinitiva`: dado que o banco nunca vai aceitar)
 * fica em 200 com o motivo no log, porque reentregar daria no mesmo. É seguro
 * porque a ingestão é idempotente — o que já entrou volta como `duplicate`
 * (`unique (organization_id, external_id)`, 23505) e só o que falhou é gravado.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { ehFalhaDefinitiva } from "@/lib/channels/falha-da-ingestao";
import { verificationChallenge } from "@/lib/channels/meta/webhook";
import { ingerirComentario, lerComentariosMetaSocial } from "@/lib/channels/meta-social/comentarios";
import { configMetaSocial, type ConfigMetaSocial } from "@/lib/channels/meta-social/config";
import { ingerirEventoMetaSocial, sessaoPelaConta, type SessaoMetaSocial } from "@/lib/channels/meta-social/ingest";
import {
  assinaturaMetaSocialConfere,
  envelopeMetaSocial,
  lerEventosMetaSocial,
} from "@/lib/channels/meta-social/webhook";
import { lerCorpoDaRequisicao } from "@/lib/http/corpo-com-limite";
import { ipDoClienteParaInet } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A Meta documenta cargas de até 3 MB. */
const TETO_CORPO_BYTES = 4 * 1024 * 1024;
/** Por IP: a Meta entrega em rajadas, mas de poucos IPs; folga larga. */
const LIMITE_POR_IP_POR_MIN = 600;

/** `null` = o banco não respondeu: a entrega tem de voltar, e não morrer como assinatura errada. */
async function configOuNada(requestId: string): Promise<ConfigMetaSocial | null> {
  try {
    return await configMetaSocial({ lancarSePassageira: true });
  } catch (err) {
    logger.error("[meta-social.webhook] leitura do aplicativo falhou", {
      request_id: requestId,
      detail: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const cfg = await configOuNada(randomUUID());
  if (!cfg) return new NextResponse("unavailable", { status: 503 });
  const { verifyToken } = cfg;
  const challenge = verificationChallenge(req.nextUrl.searchParams, verifyToken ?? "");
  if (challenge === null) return new NextResponse("forbidden", { status: 403 });
  return new NextResponse(challenge, { status: 200, headers: { "content-type": "text/plain" } });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const ip = ipDoClienteParaInet(req.headers);
  if (ip) {
    const rl = await checkRateLimit(`meta_social_webhook_ip:${ip}`, LIMITE_POR_IP_POR_MIN, 60);
    if (!rl.allowed) {
      return fail("rate_limited", "Too many requests.", 429, { requestId, headers: { "Retry-After": "60" } });
    }
  }

  const corpo = await lerCorpoDaRequisicao(req, TETO_CORPO_BYTES);
  if (!corpo.ok) return fail("payload_too_large", "request body too large", 413, { requestId });

  const cfg = await configOuNada(requestId);
  if (!cfg) return fail("upstream_unavailable", "banco indisponível — reentregue o evento", 503, { requestId });
  if (!assinaturaMetaSocialConfere(corpo.texto, req.headers.get("x-hub-signature-256"), cfg.segredos)) {
    return fail("unauthorized", "invalid_signature", 401, { requestId });
  }

  let json: unknown;
  try {
    json = JSON.parse(corpo.texto);
  } catch {
    return fail("invalid_request", "invalid_json", 400, { requestId });
  }
  const envelope = envelopeMetaSocial.safeParse(json);
  if (!envelope.success) {
    // Assinado pela Meta e fora do contrato: recusar só geraria reentrega do
    // mesmo corpo. Fica registrado e ignorado.
    logger.warn("[meta-social.webhook] envelope assinado fora do contrato; ignorado", { request_id: requestId });
    const ignorado = NextResponse.json({ received: 0, outcomes: ["ignored:fora_do_contrato"] }, { status: 200 });
    ignorado.headers.set("X-Request-Id", requestId);
    return ignorado;
  }

  const eventos = lerEventosMetaSocial(envelope.data);
  const admin = createAdminClient();
  const sessoes = new Map<string, SessaoMetaSocial | null>();
  const desfechos: string[] = [];
  let pedirReentrega = false;

  for (const e of eventos) {
    const chave = `${e.plataforma}:${e.contaId}`;
    try {
      if (!sessoes.has(chave)) sessoes.set(chave, await sessaoPelaConta(admin, e.plataforma, e.contaId));
      const sessao = sessoes.get(chave) ?? null;
      if (!sessao) {
        desfechos.push("ignored:conta_desconhecida");
        continue;
      }
      const r = await ingerirEventoMetaSocial(admin, sessao, e, { appIdsProprios: cfg.appIds });
      desfechos.push(r.reason ? `${r.status}:${r.reason}` : r.status);
    } catch (err) {
      // Não interrompe o laço: os outros eventos do lote seguem sendo gravados,
      // e a reentrega (pelo 503 abaixo) refaz só o que faltou.
      const transitoria = !ehFalhaDefinitiva(err);
      if (transitoria) pedirReentrega = true;
      desfechos.push("failed");
      logger.error("[meta-social.webhook] evento não ingerido", {
        request_id: requestId,
        plataforma: e.plataforma,
        organization_id: sessoes.get(chave)?.organizationId ?? null,
        transitoria,
        detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro",
      });
    }
  }

  // Comentários do Instagram (0991): mesma resolução da organização pela
  // conta do `entry.id`, gravação idempotente e um evento por comentário novo.
  const comentarios = lerComentariosMetaSocial(envelope.data);
  for (const c of comentarios) {
    const chave = `instagram:${c.contaId}`;
    try {
      if (!sessoes.has(chave)) sessoes.set(chave, await sessaoPelaConta(admin, "instagram", c.contaId));
      const sessao = sessoes.get(chave) ?? null;
      if (!sessao) {
        desfechos.push("ignored:conta_desconhecida");
        continue;
      }
      const r = await ingerirComentario(admin, sessao, c);
      desfechos.push(`${r.status}:${r.reason}`);
    } catch (err) {
      const transitoria = !ehFalhaDefinitiva(err);
      if (transitoria) pedirReentrega = true;
      desfechos.push("failed");
      logger.error("[meta-social.webhook] comentário não ingerido", {
        request_id: requestId,
        organization_id: sessoes.get(chave)?.organizationId ?? null,
        transitoria,
        detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro",
      });
    }
  }

  const resposta = NextResponse.json(
    { received: eventos.length + comentarios.length, outcomes: desfechos },
    { status: pedirReentrega ? 503 : 200 },
  );
  resposta.headers.set("X-Request-Id", requestId);
  return resposta;
}
