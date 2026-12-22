"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import type { RecusaDeEscritaDeAdmin } from "@/lib/auth/recusa-de-escrita-de-admin";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import {
  CHAVE_EXIGIR_ACEITE,
  CHAVE_TEXTO_DO_ACEITE,
  TAMANHO_MAXIMO_DO_AVISO,
} from "@/lib/instalacao/aceite-do-risco-no-qr";
import { hashDoTextoDoAceite } from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";
import { gravarPelaTela } from "@/lib/instalacao/config";

export type SalvarAceiteResult =
  | { ok: true }
  | { ok: false; error: "invalid_input" | "write_failed" }
  | RecusaDeEscritaDeAdmin;

const entradaSchema = z.object({
  exigir: z.boolean(),
  texto: z.string().trim().min(1).max(TAMANHO_MAXIMO_DO_AVISO),
});

/**
 * Liga ou desliga o aviso de risco antes do QR Code e troca o texto dele, para a instalação
 * inteira. O texto grava ANTES da chave: se a segunda falhar, ninguém fica exigindo um texto que
 * não foi salvo.
 */
export async function salvarAceiteDoRiscoNoQr(input: z.infer<typeof entradaSchema>): Promise<SalvarAceiteResult> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return escrita;
  const { user } = escrita.ctx;

  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };
  const { exigir, texto } = parsed.data;

  const opcoes = { ehSegredo: false, ator: user.id };
  if (!(await gravarPelaTela(CHAVE_TEXTO_DO_ACEITE, texto, opcoes)).ok) return { ok: false, error: "write_failed" };
  if (!(await gravarPelaTela(CHAVE_EXIGIR_ACEITE, exigir ? "ligado" : "desligado", opcoes)).ok) {
    return { ok: false, error: "write_failed" };
  }

  const hdrs = await headers();
  await audit({
    action: "platform.config_changed",
    actorUserId: user.id,
    actingAsPlatformAdmin: true,
    resourceType: "platform_config",
    metadata: { chave: CHAVE_EXIGIR_ACEITE, exigir, texto_hash: hashDoTextoDoAceite(texto) },
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
  });

  revalidatePath("/admin/sistema");
  return { ok: true };
}
