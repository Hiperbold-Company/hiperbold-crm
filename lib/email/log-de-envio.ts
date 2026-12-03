/**
 * Registro geral dos e-mails enviados pelo sistema (migration 1033, `email_send_log`).
 *
 * LGPD: nunca guarda o endereço completo nem o corpo — só o destinatário mascarado.
 * Fire-and-forget: falha ao gravar o log NUNCA impede nem altera o resultado do envio.
 * Quem lê é só o administrador da instalação (/admin/email), pelo service role.
 */
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/** Vocabulário ABERTO (a coluna não tem CHECK); `kind` livre é aceito. */
export const TIPO_DE_EMAIL = {
  outro: "outro",
  automacao: "automacao",
  convite: "convite",
  lgpd: "lgpd",
  cadencia: "cadencia",
} as const;

export const RETENCAO_DO_LOG_DE_EMAIL_DIAS = 90;

export type StatusDoEnvio = "enviado" | "falhou";

/** `joao@empresa.com` vira `j***@empresa.com`. */
export function mascararDestinatario(email: string): string {
  const [local = "", dominio = ""] = email.trim().split("@");
  return `${local.slice(0, 1)}***@${dominio}`.slice(0, 200);
}

export interface RegistroDeEnvio {
  to: string | string[];
  kind?: string;
  organizationId?: string | null;
  ok: boolean;
  error?: string;
  via?: string;
}

/** Nunca lança, nunca rejeita. */
export async function registrarEnvio(r: RegistroDeEnvio): Promise<void> {
  try {
    const destinos = (Array.isArray(r.to) ? r.to : [r.to]).filter((d) => typeof d === "string" && d.length > 0);
    if (destinos.length === 0) return;
    const kind = (r.kind ?? TIPO_DE_EMAIL.outro).slice(0, 60) || TIPO_DE_EMAIL.outro;
    const linhas = destinos.map((d) => ({
      organization_id: r.organizationId ?? null,
      kind,
      to_masked: mascararDestinatario(d),
      status: r.ok ? "enviado" : "falhou",
      error_code: r.ok ? null : (r.error ?? "send_failed").slice(0, 60),
      provider: r.via ?? null,
    }));
    const { error } = await createAdminClient().from("email_send_log").insert(linhas);
    if (error) logger.warn("[email-log] não gravou o registro de envio", { motivo: error.message });
  } catch (err) {
    logger.warn("[email-log] não gravou o registro de envio", {
      motivo: err instanceof Error ? err.message.slice(0, 120) : "erro",
    });
  }
}
