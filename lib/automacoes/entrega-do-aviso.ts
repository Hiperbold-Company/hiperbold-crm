/**
 * O que aconteceu com o aviso DEPOIS que o WhatsApp o aceitou.
 *
 * A ação "Avisar atendente no WhatsApp" só sabe que a plataforma ACEITOU o
 * envio. Entregue ou recusado chega minutos depois, pelo webhook de status, e o
 * aviso não tem linha em `messages` que receba esse retorno. Por isso ele sai
 * com um RASTREIO (`biz_opaque_callback_data`, devolvido pela Meta em cada
 * status da mensagem), e o retorno vira UMA linha no histórico da execução.
 *
 * O rastreio leva só a execução, a referência do envio e a chave do passo: nada
 * de telefone, nome ou texto. O id da mensagem na plataforma contém o telefone
 * em base64 e por isso nunca é gravado cru (`impressaoDaMensagem`).
 *
 * ⚠️ Service role: a organização é a da CONEXÃO que recebeu o webhook, nunca a
 * do corpo. Execução de outra organização se comporta como inexistente.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { EVENTO_DA_EXECUCAO_AVISO_ENTREGUE, EVENTO_DA_EXECUCAO_AVISO_NAO_ENTREGUE } from "./chaves";

const PREFIXO = "aviso";
/** Teto da plataforma para o campo (512), com folga. */
const TETO_DO_RASTREIO = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFERENCIA = /^[0-9a-f]{24}$/;

const resumo = (texto: string) => createHash("sha256").update(texto).digest("hex");

/** A referência de UM envio: a mesma para o mesmo passo e a mesma pessoa. */
export function referenciaDoAviso(enrollmentId: string, chave: string, userId: string): string {
  return resumo(`${enrollmentId}|${chave}|${userId}`).slice(0, 24);
}

/** `aviso:<execução>:<referência>:<nó>:<passo>`; sem o fim quando não cabe no campo. */
export function rastreioDoAviso(enrollmentId: string, referencia: string, chave: string): string {
  const base = `${PREFIXO}:${enrollmentId}:${referencia}`;
  const inteiro = `${base}:${chave}`;
  return inteiro.length <= TETO_DO_RASTREIO ? inteiro : base;
}

/** O id da mensagem na plataforma sem o telefone que ele carrega: serve só para conferir. */
export function impressaoDaMensagem(externalId: string): string {
  return resumo(externalId);
}

export interface AvisoRastreado {
  enrollmentId: string;
  referencia: string;
  /** O nó do bloco que avisou (`null` quando não coube no rastreio). */
  noId: string | null;
}

/** Lê o rastreio; `null` para o que não saiu desta ação. */
export function lerRastreioDoAviso(rastreio: unknown): AvisoRastreado | null {
  if (typeof rastreio !== "string" || rastreio.length > TETO_DO_RASTREIO) return null;
  const [prefixo, enrollmentId = "", referencia = "", ...chave] = rastreio.split(":");
  if (prefixo !== PREFIXO || !UUID.test(enrollmentId) || !REFERENCIA.test(referencia)) return null;
  // O nó pode ter `:`; o passo é o último pedaço.
  const noId = chave.slice(0, -1).join(":");
  return { enrollmentId, referencia, noId: noId || null };
}

export interface StatusDoAviso {
  rastreio: string | null | undefined;
  /** O status como a plataforma o chama: sent, delivered, read, failed. */
  status: string;
  codigoDoErro: number | null;
}

export type ResultadoDaEntrega = "gravado" | "ja_gravado" | "ignorado" | "falhou";

/**
 * Grava o desfecho do aviso no histórico. Nunca lança: o webhook responde 2xx e
 * os outros eventos do mesmo lote seguem.
 *
 * Vale o PRIMEIRO desfecho (entregue, lido ou recusado): a chave é uma por
 * envio, então status repetido não duplica e status atrasado não regride.
 */
export async function registrarEntregaDoAviso(
  admin: SupabaseClient,
  organizationId: string,
  s: StatusDoAviso,
): Promise<ResultadoDaEntrega> {
  const aviso = lerRastreioDoAviso(s.rastreio);
  if (!aviso) return "ignorado";
  // `read` sem `delivered` acontece: lido implica entregue.
  const entregue = s.status === "delivered" || s.status === "read";
  if (!entregue && s.status !== "failed") return "ignorado";

  const problema = (codigo: string | undefined): ResultadoDaEntrega => {
    logger.warn("automacao: entrega do aviso não registrada", {
      organization_id: organizationId,
      enrollment_id: aviso.enrollmentId,
      codigo,
    });
    return "falhou";
  };
  try {
    const { data, error } = await admin
      .from("followup_enrollments")
      .select("current_node_id")
      .eq("organization_id", organizationId)
      .eq("id", aviso.enrollmentId)
      .eq("lane", "automacao")
      .maybeSingle();
    if (error) return problema(error.code);
    const noAtual = (data as { current_node_id: string | null } | null)?.current_node_id;
    if (!noAtual) return "ignorado";

    const { error: erroAoGravar } = await admin.from("followup_enrollment_events").insert({
      organization_id: organizationId,
      enrollment_id: aviso.enrollmentId,
      // O nó ATUAL, como no desfecho do Instagram: gravar com o nó do bloco faria
      // a espera que veio depois dele "esquecer" que já estacionou.
      node_id: noAtual,
      event_type: entregue ? EVENTO_DA_EXECUCAO_AVISO_ENTREGUE : EVENTO_DA_EXECUCAO_AVISO_NAO_ENTREGUE,
      payload: {
        aviso: aviso.referencia,
        ...(aviso.noId ? { no_id: aviso.noId } : {}),
        // Só o código: o texto do erro da plataforma pode citar o número.
        ...(!entregue && s.codigoDoErro !== null ? { codigo: String(s.codigoDoErro) } : {}),
      },
      // Não termina em `:<número>` (essa forma é a chave de PASSO do motor).
      idempotency_key: `aviso_entrega:${aviso.referencia}:fim`,
    });
    if (!erroAoGravar) return "gravado";
    return erroAoGravar.code === "23505" ? "ja_gravado" : problema(erroAoGravar.code);
  } catch {
    return problema(undefined);
  }
}
