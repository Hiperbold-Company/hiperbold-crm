/**
 * POST /api/v1/contacts/[id]/documento — abre o documento do contato (CPF, NIF,
 * SSN/EIN…) com o MOTIVO de quem pede.
 *
 * Por que rota própria, e o motivo no CORPO: ele ia no cabeçalho
 * `x-decrypt-purpose` do GET da ficha, e o `fetch` do navegador recusa
 * cabeçalho com caractere acima de U+00FF (aspas curvas, travessão, emoji,
 * chinês) — o "Mostrar" falhava antes de sair do navegador.
 *
 * Só sessão de usuário: NÃO está em `lib/auth/public-paths.ts`, então o proxy
 * recusa Bearer antes daqui. Gerente ou acima (conferido no handler, pela
 * filiação no banco), guarda de suporte só-leitura antes de decifrar, negação
 * auditada (`authz.denied`), leitura auditada (`contact.cpf_decrypted`, com o
 * motivo) e confirmada antes de o número sair. Toda resposta é `no-store`.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { loadAuthUser } from "@/lib/auth/server";
import { motivoDaLeituraSchema } from "@/lib/contacts/motivo-da-leitura";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

import { auditarDocumentoNegadoPeloSuporte, revelarDocumentoDoContato } from "../../_handler";

export const dynamic = "force-dynamic";

const SEM_CACHE = { "Cache-Control": "no-store" } as const;

const corpoSchema = z.object({ purpose: motivoDaLeituraSchema }).strict();

/** A resposta da guarda de suporte, com o `no-store` de toda resposta desta rota. */
function semCache(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;

  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) {
    return fail("unauthenticated", "Auth required.", 401, { requestId, headers: SEM_CACHE });
  }

  const authUser = await loadAuthUser();
  const t = (texto: string) => traduzir(texto, authUser?.idioma ?? "pt-BR");
  const ativa = await orgAtivaDaApi(authUser, requestId);
  if (!ativa.ok) return semCache(ativa.response);
  const activeOrg = ativa.org;
  if (!activeOrg) {
    return fail("no_active_org", t("No active organization."), 403, { requestId, headers: SEM_CACHE });
  }

  let cru: unknown;
  try {
    cru = await req.json();
  } catch {
    cru = null;
  }
  const corpo = corpoSchema.safeParse(cru);
  if (!corpo.success) {
    return fail("validation_failed", t("Escreva o motivo para ver o documento (de 3 a 200 caracteres)."), 422, {
      requestId,
      headers: SEM_CACHE,
    });
  }

  const ctxDoHandler = {
    organization_id: activeOrg.orgId,
    actor: { type: "user" as const, id: user.id },
    requestId,
    idioma: authUser?.idioma,
  };

  // Acompanhamento só-leitura nunca vê o número: a leitura grava auditoria, e é
  // a guarda de efeito que responde (403) antes de qualquer decifragem. A
  // tentativa negada fica na trilha, sem o número.
  const suporteNegado = await requireSupportWrite(activeOrg.orgId);
  if (suporteNegado) {
    await auditarDocumentoNegadoPeloSuporte(ctxDoHandler, id);
    return semCache(suporteNegado);
  }

  try {
    const documento = await revelarDocumentoDoContato(supabase, ctxDoHandler, {
      contactId: id,
      purpose: corpo.data.purpose,
    });
    return ok(documento, { requestId, headers: SEM_CACHE });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { requestId, headers: SEM_CACHE });
    }
    throw err;
  }
}
