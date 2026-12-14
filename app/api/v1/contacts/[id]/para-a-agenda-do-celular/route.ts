/**
 * GET /api/v1/contacts/[id]/para-a-agenda-do-celular — o contato da ficha vai
 * para a agenda do celular (#5011).
 *
 * ─── Por que um arquivo, e não a escrita na agenda pelo transporte ─────────
 *
 * A issue sugeriu gravar direto na agenda pelo transporte (um PUT de contato
 * por sessão), que só funciona em contas que já receberam a atualização do
 * WhatsApp para gerenciar contatos. Enquanto o
 * número não tem essa atualização, o caminho não devolve NADA — e o produto não
 * tem como saber, antes do clique, se a conta está nela. O vCard é o formato
 * que Android e iOS importam de fábrica, não depende de atualização do
 * WhatsApp, e é o MESMO writer do export que já existe (#2759): o nome do CRM
 * chega ao aparelho com `N` e `FN` escapados como o RFC 6350 manda — `;` e `,`
 * dentro de um nome viajam como `\;` e `\,`, senão a agenda corta `Silva;
 * Filhos` em `Silva` (#5662).
 *
 * ─── Papel ─────────────────────────────────────────────────────────────────
 *
 * A MESMA régua do lote (`../../para-a-agenda-do-celular`) e do export: a
 * permissão por perfil `contatos.exportar` (padrão `manager`). Um cartão por
 * clique, repetível pela lista, também é levar a base em arquivo — e a
 * organização que liberou a exportação ao atendente liberou as duas portas; a
 * que a tirou do gerente tirou as duas. A ficha só mostra o botão a quem tem a
 * permissão (`usePermission("contact.export")`).
 *
 * Suporte somente-leitura não baixa o arquivo (`requireSupportWrite`, a mesma
 * guarda do export): o acompanhamento administrativo não leva dado pessoal
 * para fora em nome do cliente.
 *
 * ─── Mesmas fichas da lista ────────────────────────────────────────────────
 *
 * Só pessoa (`kind='person'`) e só ficha viva (`is_merged_into is null`), como
 * o lote: o placeholder de grupo e a lápide de uma fusão respondem 404.
 *
 * ─── LGPD ──────────────────────────────────────────────────────────────────
 *
 * O titular anonimizado a pedido NÃO volta para a agenda do celular: a
 * anonimização zera nome e telefone, e a rota recusa antes de montar o cartão —
 * um resquício de dado não pode reabrir o cadastro. O audit registra quem pediu
 * e qual contato saiu, nunca o conteúdo.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { fail } from "@/lib/api/wrappers";
import {
  cartaoParaAAgenda,
  nomeDoArquivoDaAgenda,
  nomeParaAAgenda,
  type ContatoParaAAgenda,
} from "@/lib/contacts/para-a-agenda-do-celular";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** Só o que o cartão usa — e o marcador do titular apagado. */
const COLUNAS: string = "name, display_name, phone_number, email, is_anonymized";

export async function GET(_req: NextRequest, ctx: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await exigirPermissao("contatos.exportar", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const supabase = await createClient();
  // Filtro de organização EXPLÍCITO: a sessão tem RLS, mas a regra do
  // repositório é não depender só dela.
  const { data, error } = await supabase
    .from("contacts")
    .select(COLUNAS)
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .eq("kind", "person")
    .is("is_merged_into", null)
    .maybeSingle();

  if (error) {
    return fail(
      "internal_error",
      t("Não foi possível ler o contato para salvar na agenda do celular."),
      500,
      { requestId },
    );
  }
  if (!data) {
    return fail("not_found", t("Contato não encontrado."), 404, { requestId });
  }

  const contato = data as ContatoParaAAgenda;
  if (contato.is_anonymized) {
    return fail(
      "validation_failed",
      t("Contato anonimizado (LGPD) não volta para a agenda do celular."),
      422,
      { requestId },
    );
  }

  const cartao = cartaoParaAAgenda(contato);
  if (!cartao) {
    return fail(
      "validation_failed",
      t("Este contato não tem nome nem telefone para salvar na agenda do celular."),
      422,
      { requestId },
    );
  }

  await audit({
    action: "contacts.exported",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "contact",
    resourceId: id,
    requestId,
    metadata: {
      actor_type: "user",
      formato: "vcf",
      total: 1,
      // A ORIGEM do arquivo: o export de gerente e o clique da ficha auditam a
      // mesma ação, e esta marca diz qual dos dois levou o dado.
      origem: "agenda-do-celular",
    },
  });

  return new Response(cartao, {
      status: 200,
      headers: {
        "Content-Type": "text/vcard; charset=utf-8",
        "Content-Disposition": `attachment; filename="${nomeDoArquivoDaAgenda(nomeParaAAgenda(contato))}"`,
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
}
