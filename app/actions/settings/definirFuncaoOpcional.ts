"use server";

/**
 * LIGAR E DESLIGAR UMA FUNÇÃO OPCIONAL DA EMPRESA no interruptor de
 * Configurações › Recursos opcionais.
 *
 * Uma action só para as funções que não têm tela própria, com lista FECHADA
 * (`FUNCOES_OPCIONAIS`): o `id` que chega de fora escolhe entre caminhos
 * escritos no código, e nunca vira caminho em `settings`.
 *
 * ⚠️ SERVICE ROLE COM `organization_id` DE FONTE CONFIÁVEL, como as vizinhas
 * (`definirClientePelaVenda`): o id vem de `resolveActiveOrg`, nunca de
 * argumento. A gravação é da folha, com a linha travada, e o resto de
 * `settings` fica como está. O gate é `admin`.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { supportWriteError } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { atualizarSettingsDaOrganizacaoEmLote } from "@/lib/organizations/atualizar-setting";
import { FUNCOES_OPCIONAIS, type FuncaoOpcional } from "@/lib/recursos-opcionais/catalogo";
import { createAdminClient } from "@/lib/supabase/admin";

const entradaSchema = z.object({
  id: z.enum(Object.keys(FUNCOES_OPCIONAIS) as [FuncaoOpcional, ...FuncaoOpcional[]]),
  ligado: z.boolean(),
});

export type EntradaFuncaoOpcional = z.infer<typeof entradaSchema>;

export type ResultadoFuncaoOpcional =
  | { ok: true; ligado: boolean }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_role"
        | "forbidden_tenant"
        | "mfa_required"
        | "erro_ao_gravar";
    };

export async function definirFuncaoOpcional(input: EntradaFuncaoOpcional): Promise<ResultadoFuncaoOpcional> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const entrada = entradaSchema.safeParse(input);
  if (!entrada.success) return { ok: false, error: "validation_failed" };
  const { id, ligado } = entrada.data;

  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  if (!podeAdministrarEmpresa(user, org)) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const resultado = await atualizarSettingsDaOrganizacaoEmLote(createAdminClient(), org.orgId, [
    { caminho: [...FUNCOES_OPCIONAIS[id]], valor: ligado },
  ]);
  if (!resultado.ok) {
    logger.error("[funcao-opcional] a gravação falhou", {
      organization_id: org.orgId,
      funcao: id,
      code: resultado.motivo,
      error: resultado.detalhe,
    });
    return { ok: false, error: "erro_ao_gravar" };
  }

  await audit({
    action: "crm.funcao_opcional_alterada",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    metadata: { funcao: id, ligado },
  });

  revalidatePath("/app/settings/recursos");
  // O layout monta o `ActiveOrg`, e é por ele que o quadro e a ficha sabem da chave.
  revalidatePath("/app", "layout");

  return { ok: true, ligado };
}
