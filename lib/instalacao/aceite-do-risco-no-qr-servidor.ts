import "server-only";

import { createHash } from "node:crypto";
import type { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { fail } from "@/lib/api/wrappers";
import type { ApiError } from "@/lib/api/wrappers";
import { auditConfirmado } from "@/lib/audit";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";

import {
  ACEITE_NAO_REGISTRADO,
  ACEITE_OBRIGATORIO,
  CHAVE_EXIGIR_ACEITE,
  CHAVE_TEXTO_DO_ACEITE,
  TEXTO_PADRAO_DO_ACEITE,
  type AceiteRegistrado,
  type ConfiguracaoDoAceite,
} from "./aceite-do-risco-no-qr";

/** A versão do texto aceito: trocar o aviso depois não reescreve o que alguém aceitou antes. */
export function hashDoTextoDoAceite(texto: string): string {
  return createHash("sha256").update(texto).digest("hex");
}

/**
 * Lê as duas chaves. Só `ligado` exige. Nunca lança: `lida: false` diz que o banco não respondeu,
 * e quem conecta segue pelo caminho de sempre (sem aviso), para um banco lento não impedir o
 * cliente de ligar o próprio número.
 */
export async function lerConfiguracaoDoAceite(
  db: SupabaseClient,
): Promise<ConfiguracaoDoAceite & { lida: boolean }> {
  try {
    const { data, error } = await db
      .from("platform_config")
      .select("chave, valor")
      .in("chave", [CHAVE_EXIGIR_ACEITE, CHAVE_TEXTO_DO_ACEITE]);
    if (error) throw new Error(error.message);
    const valores = new Map(
      ((data ?? []) as Array<{ chave: string; valor: string | null }>).map((l) => [l.chave, l.valor?.trim() ?? ""]),
    );
    return {
      exigir: valores.get(CHAVE_EXIGIR_ACEITE)?.toLowerCase() === "ligado",
      texto: valores.get(CHAVE_TEXTO_DO_ACEITE) || TEXTO_PADRAO_DO_ACEITE,
      lida: true,
    };
  } catch (erro) {
    logger.error("aceite do risco no QR: configuração não lida, a conexão segue sem o aviso", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { exigir: false, texto: TEXTO_PADRAO_DO_ACEITE, lida: false };
  }
}

/**
 * A porta das rotas que CRIAM uma conexão por QR. Chamar antes de criar qualquer coisa: o registro
 * vem primeiro, e sem ele nenhuma conexão nasce. O `request_id` é o elo com a linha da conexão
 * criada em seguida.
 */
export async function cobrarAceiteDoRisco(
  db: SupabaseClient,
  p: {
    aceitou: boolean;
    organizationId: string;
    user: { id: string; full_name?: string | null; email?: string | null };
    requestId: string;
    headers: Headers;
    t: (texto: string) => string;
  },
): Promise<{ ok: true; aceite: AceiteRegistrado | null } | { ok: false; response: NextResponse<ApiError> }> {
  const config = await lerConfiguracaoDoAceite(db);
  if (!config.exigir) return { ok: true, aceite: null };
  if (!p.aceitou) {
    return {
      ok: false,
      response: fail(ACEITE_OBRIGATORIO, p.t("Leia e aceite o aviso antes de conectar por QR Code."), 422, {
        requestId: p.requestId,
      }),
    };
  }
  const gravou = await auditConfirmado({
    action: "channel.qr_risk_accepted",
    actorUserId: p.user.id,
    organizationId: p.organizationId,
    resourceType: "channel_session",
    requestId: p.requestId,
    ip: ipDoCliente(p.headers),
    userAgent: p.headers.get("user-agent") ?? null,
    metadata: { texto_hash: hashDoTextoDoAceite(config.texto) },
  });
  if (!gravou) {
    return {
      ok: false,
      response: fail(ACEITE_NAO_REGISTRADO, p.t("Não foi possível registrar o aceite. Tente de novo."), 503, {
        requestId: p.requestId,
      }),
    };
  }
  return { ok: true, aceite: { nome: p.user.full_name || p.user.email || "", em: new Date().toISOString() } };
}
