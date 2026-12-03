"use server";

/**
 * GRAVA A TAG QUE A FICHA NOVA RECEBE (porte da 1.132.0 do oficial, #5558;
 * ideia do #5441).
 *
 * A opção mora em `organizations.settings.crm.tag_de_contato_novo`. Quem a
 * aplica é o banco, no ramo de INSERT de `fn_upsert_wa_contact` (migration
 * 1086), e o `upsertSocialContact` do Instagram/Messenger: só a ficha que NASCE
 * depois de ligar recebe a tag, e nenhuma ficha que já existe é tocada. Texto
 * vazio desliga (a chave sai do jsonb).
 *
 * Piso `manager`, service role e `resolveActiveOrg` pelos mesmos motivos de
 * `definirTagsDaEquipe`, a irmã desta na mesma tela (o porquê está no
 * cabeçalho de lá). A gravação é só da folha, pelo banco
 * (`atualizarSettingDaOrganizacao`, D-132) — não o ler-mesclar-gravar do
 * oficial, que perdia a escrita de outra chave feita quase junto.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { normalizarTag, TAMANHO_MAXIMO_DA_TAG } from "@/lib/contacts/tag-normalizada";
import { supportWriteError } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { atualizarSettingDaOrganizacao } from "@/lib/organizations/atualizar-setting";
import { tagDeContatoNovoDaOrg } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

const entradaSchema = z.object({
  tag: z.string().max(TAMANHO_MAXIMO_DA_TAG),
});

export type ResultadoTagDeContatoNovo =
  | { ok: true; tag: string | null }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_tenant"
        | "forbidden_role"
        | "mfa_required"
        | "erro_ao_gravar";
    };

export async function definirTagDeContatoNovo(
  input: z.infer<typeof entradaSchema>,
): Promise<ResultadoTagDeContatoNovo> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const entrada = entradaSchema.safeParse(input);
  if (!entrada.success) return { ok: false, error: "validation_failed" };

  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  // Mesmo piso da tela de Tags.
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  // A mesma régua que o banco repete ao ler: a tag gravada é a tag aplicada.
  const tag = normalizarTag(entrada.data.tag) || null;

  const admin = createAdminClient();
  // A anterior só vai para a auditoria; falha na leitura não impede gravar.
  const { data: atual } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org.orgId)
    .maybeSingle();
  const anterior = tagDeContatoNovoDaOrg((atual as { settings?: unknown } | null)?.settings);

  // `null` remove a chave: o banco volta a ler "ausente" (desligada).
  const gravado = await atualizarSettingDaOrganizacao(admin, org.orgId, ["crm", "tag_de_contato_novo"], tag);
  if (!gravado.ok) {
    logger.error("[tag-de-contato-novo] gravação falhou", {
      organization_id: org.orgId,
      code: gravado.motivo,
      error: gravado.detalhe,
    });
    return { ok: false, error: "erro_ao_gravar" };
  }

  await audit({
    action: "crm.tag_de_contato_novo_alterada",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    metadata: { tag, anterior },
  });

  revalidatePath("/app/settings/tags");
  return { ok: true, tag };
}
