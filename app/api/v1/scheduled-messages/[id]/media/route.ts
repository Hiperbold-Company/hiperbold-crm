/**
 * GET /api/v1/scheduled-messages/[id]/media — o anexo de uma agendada (migration 1302).
 *
 * Quem vê a conversa vê o balão, e quem vê o balão abre o arquivo: a mesma régua
 * da lista (`GET /conversations/:id/scheduled-messages`). A linha é a da
 * organização da sessão, e o caminho é conferido de novo contra a organização e a
 * conversa antes de assinar: o cliente de serviço ignora a RLS do Storage.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { fail, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { arquivoAusente, BUCKET_DO_ANEXO } from "@/lib/mensagens-agendadas/anexo";
import { lerAgendada, lerConversaDoAgendamento } from "@/lib/mensagens-agendadas/servidor";
import { urlAssinadaParaDownload } from "@/lib/messaging/media/download-com-nome";
import { mimeInlineSeguro } from "@/lib/messaging/media/entrega-segura";
import { VALIDADE_DO_LINK_DE_MIDIA_S } from "@/lib/messaging/media/link-temporario";
import { isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "scheduled_messages" });
  if (!authz.ok) return authz.response;
  const { id } = await params;
  const naoEncontrado = () =>
    fail("not_found", traduzir("Mensagem sem mídia.", authz.user.idioma), 404, { requestId });
  if (!z.string().uuid().safeParse(id).success) return naoEncontrado();

  const orgId = authz.org.orgId;
  const servico = createAdminClient();
  const lida = await lerAgendada(servico, orgId, id);
  if (!lida.ok) return falhaInterna("internal_error", lida.erro, { requestId });
  const linha = lida.valor;
  if (!linha?.media_storage_path) return naoEncontrado();

  const conversa = await lerConversaDoAgendamento(await createClient(), servico, orgId, linha.conversation_id);
  if (!conversa.ok) return falhaInterna("internal_error", conversa.erro, { requestId });
  if (!conversa.valor || !isMediaPathOwnedBy(linha.media_storage_path, orgId, linha.conversation_id)) {
    return naoEncontrado();
  }

  // O que o navegador poderia executar sai como download, com o nome original.
  const inline = mimeInlineSeguro(linha.media_mime);
  const nome = inline ? null : (linha.media_filename ?? null);
  const { data, error } = await servico.storage
    .from(BUCKET_DO_ANEXO)
    .createSignedUrl(
      linha.media_storage_path,
      VALIDADE_DO_LINK_DE_MIDIA_S,
      inline ? undefined : { download: nome ?? true },
    );
  // Já apagado (anonimização, limpeza diária): não é falha do servidor.
  if (error && arquivoAusente(error)) return naoEncontrado();
  if (error || !data?.signedUrl) {
    return falhaInterna("internal_error", error ?? new Error("link sem URL"), { requestId });
  }
  const resposta = NextResponse.redirect(nome ? urlAssinadaParaDownload(data.signedUrl, nome) : data.signedUrl, 302);
  resposta.headers.set("X-Request-Id", requestId);
  return resposta;
}
