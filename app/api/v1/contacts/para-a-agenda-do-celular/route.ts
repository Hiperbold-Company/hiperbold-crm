/**
 * POST /api/v1/contacts/para-a-agenda-do-celular — os contatos SELECIONADOS na
 * tela de Contatos viram UM arquivo vCard para a agenda do aparelho (#5011).
 *
 * ─── Por que POST, e não um link como o export ─────────────────────────────
 *
 * O export da tela é `GET` com os filtros na query (#2759). Aqui o sujeito é a
 * SELEÇÃO: são até 500 UUIDs, e 500 × 36 caracteres não cabem numa URL com
 * folga. O corpo leva os ids, o teto é o mesmo da sincronização da agenda que
 * já existe (500 por vez), e o que passa disso é recusado ANTES de qualquer
 * leitura — um lote que o produto não pretende entregar não pode virar uma
 * consulta de 20 mil linhas.
 *
 * ─── O que NÃO muda em relação ao cartão da ficha ──────────────────────────
 *
 * O cartão é o mesmo (`lib/contacts/para-a-agenda-do-celular.ts`), com o nome
 * do CRM e `N`/`FN` escapados como o RFC 6350 manda. Anonimizado a pedido não
 * entra (LGPD); quem não tem nome nem telefone não gera cartão e não derruba o
 * lote — o arquivo sai com os que sobraram, como o export em lote do #2759.
 *
 * ─── Papel ─────────────────────────────────────────────────────────────────
 *
 * A MESMA permissão por perfil de `contacts/export`: `contatos.exportar`
 * (padrão `manager`, liberável até `viewer` em Equipe › Permissões). Até 500
 * contatos por clique, repetível, é levar a base em arquivo — e a organização
 * que tirou a exportação do gerente tirou também este caminho; a que a deu ao
 * atendente deu os dois. A tela só oferece o item de lote a quem vê "Exportar"
 * (`usePermission("contact.export")`, que aponta para a mesma chave), então as
 * duas portas batem.
 *
 * ─── Mesmas fichas da lista ────────────────────────────────────────────────
 *
 * Só pessoa (`kind='person'`) e só ficha viva (`is_merged_into is null`), os
 * filtros de `listContactsHandler` (`../_handler.ts`) — que o export herda. Sem
 * eles, o id de um placeholder de grupo ou da lápide de uma fusão virava cartão.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail } from "@/lib/api/wrappers";
import {
  TETO_POR_VEZ,
  montarCartoesParaAAgenda,
  nomeDoArquivoDaAgenda,
  nomeParaAAgenda,
  type ContatoParaAAgenda,
} from "@/lib/contacts/para-a-agenda-do-celular";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({
  ids: z
    .array(z.string().uuid())
    .min(1)
    .max(TETO_POR_VEZ),
});

const COLUNAS = "id, name, display_name, phone_number, email, is_anonymized";

/** `contatos-YYYY-MM-DD.vcf` — a mesma data do export em lote (#2759). */
function nomeDoArquivoDoLote(hoje: Date = new Date()): string {
  return `contatos-${hoje.toISOString().slice(0, 10)}.vcf`;
}

export async function POST(req: NextRequest): Promise<Response> {
  // A guarda de EFEITO do acompanhamento (support_readonly não baixa arquivo em
  // nome do cliente). POST por causa do corpo com os ids, mas a ação continua
  // sendo leitura — a régua é a do export; `requireSupportWrite` não
  // substitui o `exigirPermissao` abaixo, soma-se a ele.
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  const authz = await exigirPermissao("contatos.exportar", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    const grande = corpo.error.issues.some((i) => i.code === "too_big");
    return fail(
      "validation_failed",
      // O teto vai por PLACEHOLDER, não por template: chave montada em runtime
      // não existe em dicionário nenhum e a frase cairia no português para
      // quem escolheu espanhol (a cerca de i18n reprova, e com razão).
      grande
        ? t(
            "Salvar na agenda do celular vai até {teto} contatos por vez. Selecione menos e repita.",
          ).replace("{teto}", String(TETO_POR_VEZ))
        : t("Selecione pelo menos um contato para salvar na agenda do celular."),
      422,
      { requestId },
    );
  }

  const supabase = await createClient();
  // Em LOTES de 100 (`buscaEmLotes`): 500 uuids num `.in()` só passam do teto de
  // URL do Kong e do header `Content-Location` que o PostgREST devolve — a
  // consulta falharia como "fetch failed" justamente na seleção grande. Os
  // filtros de organização, tipo e fusão vão em CADA lote.
  const { data, error } = await buscaEmLotes(corpo.data.ids, (lote) =>
    supabase
      .from("contacts")
      .select(COLUNAS)
      .in("id", lote)
      .eq("organization_id", authz.org.orgId)
      .eq("kind", "person")
      .is("is_merged_into", null),
  );

  if (error) {
    return fail(
      "internal_error",
      t("Não foi possível ler os contatos para salvar na agenda do celular."),
      500,
      { requestId },
    );
  }

  // A ORDEM é a da seleção, não a que o PostgREST devolveu: o arquivo é lido
  // de cima para baixo por quem importa, e a tela mostra os contatos na ordem
  // em que a pessoa os marcou.
  const porId = new Map((data as unknown as Array<ContatoParaAAgenda & { id: string }>).map((c) => [c.id, c]));
  const selecionados = corpo.data.ids
    .map((id) => porId.get(id))
    .filter((c): c is ContatoParaAAgenda & { id: string } => Boolean(c));

  if (selecionados.length === 0) {
    return fail(
      "not_found",
      t("Nenhum dos contatos selecionados está nesta organização."),
      404,
      { requestId },
    );
  }

  // O total do audit é o de cartões que SAÍRAM no arquivo, não o de ids lidos:
  // quem não tem nome nem telefone não foi exportado e não entra na conta.
  const { arquivo, incluidos } = montarCartoesParaAAgenda(selecionados);
  if (!arquivo) {
    return fail(
      "validation_failed",
      t("Os contatos selecionados não têm nome nem telefone para salvar na agenda do celular."),
      422,
      { requestId },
    );
  }

  await audit({
    action: "contacts.exported",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "contact",
    resourceId: null,
    requestId,
    metadata: {
      actor_type: "user",
      formato: "vcf",
      total: incluidos.length,
      origem: "agenda-do-celular",
    },
  });

  const soUm = incluidos.length === 1;
  return new Response(arquivo, {
      status: 200,
      headers: {
        "Content-Type": "text/vcard; charset=utf-8",
        "Content-Disposition": `attachment; filename="${
          soUm ? nomeDoArquivoDaAgenda(nomeParaAAgenda(incluidos[0]!)) : nomeDoArquivoDoLote()
        }"`,
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
}
