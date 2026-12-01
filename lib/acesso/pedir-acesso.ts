import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { marcaDaSaida } from "@/lib/branding/saida";
import { emailsDosAdmins } from "@/lib/cobranca/emails";
import { emailConfigurado, sendEmail } from "@/lib/email/roteador";
import { buildPedidoDeAcessoEmail } from "@/lib/email/templates/pedido-de-acesso";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

/** Um pedido por pessoa por tela a cada 24 h. */
export const JANELA_DO_PEDIDO_MS = 24 * 60 * 60 * 1000;
/** Marca dos avisos desta funcionalidade em `agent_inbox_items.ref_kind`. */
export const REF_KIND_PEDIDO_DE_ACESSO = "access_request";
const TETO_DE_ADMINISTRADORES = 10;

/** Só caminho interno do app: nunca URL de fora, nunca query nem hash. */
export const corpoDoPedidoSchema = z.object({
  tela: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .transform((v) => v.split(/[?#]/)[0] ?? "")
    .refine((v) => v.startsWith("/") && !v.startsWith("//") && !v.includes("\\"), "tela inválida")
    .refine((v) => /^\/(app|admin)(\/|$)/.test(v), "tela inválida"),
  motivo: z
    .string()
    .trim()
    .max(280)
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type CorpoDoPedido = z.infer<typeof corpoDoPedidoSchema>;

type DesfechoDoEmail = "enviado" | "nao_configurado" | "falhou" | "sem_destinatario";

export type DesfechoDoPedido =
  | { status: "enviado"; avisos: number; email: DesfechoDoEmail }
  | { status: "ja_pedido" }
  | { status: "sem_administrador" };

/** UUID determinístico de (usuário, tela): é o `ref_id` que sustenta o limite de 24 h. */
export function refDoPedido(userId: string, tela: string): string {
  const h = createHash("sha256").update(`${userId}|${tela}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

async function idsDosAdministradores(admin: SupabaseClient, organizationId: string, exceto: string): Promise<string[]> {
  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("role", "admin")
    .eq("provisional_until_handover", false)
    .is("revoked_at", null)
    .not("accepted_at", "is", null)
    .order("created_at", { ascending: true })
    .limit(TETO_DE_ADMINISTRADORES + 1);
  if (error || !data) return [];
  return [...new Set((data as Array<{ user_id: string }>).map((l) => l.user_id))]
    .filter((id) => id !== exceto)
    .slice(0, TETO_DE_ADMINISTRADORES);
}

export async function pedirAcesso(input: {
  admin: SupabaseClient;
  /** Da sessão, nunca do corpo. */
  organizationId: string;
  userId: string;
  requestId?: string;
  corpo: CorpoDoPedido;
}): Promise<DesfechoDoPedido> {
  const { admin, organizationId, userId, corpo } = input;
  const ref = refDoPedido(userId, corpo.tela);

  const desde = new Date(Date.now() - JANELA_DO_PEDIDO_MS).toISOString();
  const { data: previo, error: erroPrevio } = await admin
    .from("agent_inbox_items")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("ref_kind", REF_KIND_PEDIDO_DE_ACESSO)
    .eq("ref_id", ref)
    .gte("created_at", desde)
    .limit(1);
  if (erroPrevio) throw new Error(`pedido anterior ilegível (${erroPrevio.code ?? "sem_codigo"})`);
  if ((previo ?? []).length > 0) return { status: "ja_pedido" };

  const admins = await idsDosAdministradores(admin, organizationId, userId);
  if (admins.length === 0) return { status: "sem_administrador" };

  const nome = (await nomesDosAtendentes([userId])).get(userId)?.trim() || "Alguém da equipe";
  const titulo = `${nome} pediu acesso a ${corpo.tela}`;
  const texto = corpo.motivo ? `Motivo: ${corpo.motivo}` : "Libere em Equipe › Permissões, se fizer sentido.";

  const { error: erroAviso } = await admin.from("agent_inbox_items").insert(
    admins.map((para) => ({
      organization_id: organizationId,
      para_user_id: para,
      kind: "other",
      severity: "info",
      title: titulo,
      body: texto,
      ref_kind: REF_KIND_PEDIDO_DE_ACESSO,
      ref_id: ref,
    })),
  );
  if (erroAviso) throw new Error(`aviso não gravado (${erroAviso.code ?? "sem_codigo"})`);

  const email = await enviarEmail(admin, organizationId, userId, nome, corpo);

  void audit({
    action: "access.requested",
    actorUserId: userId,
    organizationId,
    resourceType: "access_request",
    resourceId: ref,
    requestId: input.requestId ?? null,
    metadata: { tela: corpo.tela, com_motivo: Boolean(corpo.motivo), avisos: admins.length, email },
  });

  return { status: "enviado", avisos: admins.length, email };
}

/** Acessório: nunca lança; sem e-mail configurado só devolve o desfecho. */
async function enviarEmail(
  admin: SupabaseClient,
  organizationId: string,
  userId: string,
  nome: string,
  corpo: CorpoDoPedido,
): Promise<DesfechoDoEmail> {
  try {
    if (!(await emailConfigurado())) return "nao_configurado";
    const para = await emailsDosAdmins(admin, organizationId, { semProvisorio: true, exceto: [userId] });
    if (para.length === 0) return "sem_destinatario";
    const marca = await marcaDaSaida(organizationId);
    const { data: org } = await admin.from("organizations").select("display_name").eq("id", organizationId).maybeSingle();
    const orgName = ((org as { display_name: string | null } | null)?.display_name ?? "").trim() || "sua organização";
    const email = buildPedidoDeAcessoEmail({
      quem: nome,
      tela: corpo.tela,
      motivo: corpo.motivo ?? null,
      orgName,
      permissoesUrl: `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/app/team`,
      marca,
    });
    let algum = false;
    for (const to of para.slice(0, TETO_DE_ADMINISTRADORES)) {
      const r = await sendEmail({ to, ...email, fromName: marca.nome, tags: [{ name: "tipo", value: "pedido_de_acesso" }] });
      if (r.ok) algum = true;
      else logger.warn("acesso.pedido_email_nao_saiu", { erro: r.error ?? "desconhecido", via: r.via ?? null });
    }
    return algum ? "enviado" : "falhou";
  } catch (err) {
    logger.warn("acesso.pedido_email_falhou", { error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
    return "falhou";
  }
}
