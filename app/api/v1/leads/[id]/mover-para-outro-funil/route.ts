import { requireSupportWrite } from "@/lib/impersonate/support";
import { recortarLinhaDaResposta } from "@/lib/campos/resposta-recortada";
/**
 * POST /api/v1/leads/[id]/mover-para-outro-funil — levar o MESMO negócio para
 * uma etapa de outro funil.
 *
 * Decisão do dono do produto (07/12/2026): a troca MANUAL de funil move o mesmo
 * negócio, como o bloco "Mover negócio" da automação com `trocar_funil` já fazia
 * — nunca clona nem encerra a origem como perdida. É a tela de
 * `moverParaOutroFunilHandler` (`app/api/v1/leads/_handler.ts`), a operação
 * nomeada que passa a trava do banco (`fn_mover_negocio_para_outro_funil`,
 * migration 1013). Até aqui nenhuma rota a alcançava: `/move` recusa etapa de
 * outro funil de propósito, e o `/clone` segue existindo para integradores.
 *
 * As guardas que o handler NÃO tem (ele nasceu para a automação, com client de
 * serviço) ficam aqui, ANTES de entregar o client de serviço a ele:
 *  - a leitura do negócio, do funil e das etapas de destino é feita com o client
 *    da SESSÃO (RLS + filtro explícito de organização): um id de outra
 *    organização responde 404;
 *  - só negócio ABERTO troca de funil (`recusaTrocaDeFunil` sem modo de
 *    reabertura): mover um encerrado o reabriria em silêncio;
 *  - sem etapa escolhida, a primeira aberta do destino (`escolheEtapaDeDestino`),
 *    e etapa de fechamento é recusada.
 *
 * Campos obrigatórios e motivo de ganho/perda da etapa de destino, linha do tempo
 * (`stage_changed` com `troca_de_funil: true`), `lead.stage_changed` e a
 * auditoria (`lead.pipeline_moved`) são do handler — sem `audit()` próprio aqui.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { moverParaOutroFunilHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  FUNIL_DE_DESTINO_NAO_ENCONTRADO,
  escolheEtapaDeDestino,
  recusaTrocaDeFunil,
  type EtapaDoFunil,
} from "@/lib/leads/clonar-para-funil";
import { conferirPermissao } from "@/lib/permissoes/servidor";
import { moverParaOutroFunilSchema, validateRequest } from "@/lib/schemas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;

  const supabase = await createClient();
  // spec 13 §4: escrita é agent+; por cima, a escolha da organização em
  // "Mover negócios entre etapas" — a mesma chave do `/move` e do `/clone`.
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const semPermissao = conferirPermissao(authz, "negocios.mover", { requestId, resource: "crm_leads" });
  if (semPermissao) return semPermissao;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  const handlerCtx: HandlerCtx = {
    organization_id: orgId,
    actor: { type: "user", id: authz.user.id },
    requestId,
    idioma: authz.user.idioma,
  };

  try {
    const input = await validateRequest(moverParaOutroFunilSchema, req);

    const { data: lead, error: leadErr } = await supabase
      .from("crm_leads")
      .select("id, pipeline_id, status")
      .eq("id", leadId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (leadErr) return falhaInterna("internal_error", leadErr, { requestId });
    if (!lead) return fail("not_found", t("Lead não encontrado."), 404, { requestId });

    // Sem modo de reabertura: aqui NENHUM encerrado troca de funil (no `/clone`
    // o `novo_negocio` deixava, porque nascia outro negócio; aqui é o mesmo).
    const recusa = recusaTrocaDeFunil(
      lead as { pipeline_id: string; status: string },
      input.pipeline_id,
    );
    if (recusa) return fail(recusa.code, t(recusa.texto), recusa.status, { requestId });

    const { data: funil, error: funilErr } = await supabase
      .from("crm_pipelines")
      .select("id")
      .eq("id", input.pipeline_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (funilErr) return falhaInterna("internal_error", funilErr, { requestId });
    if (!funil) {
      return fail("pipeline_not_found", t(FUNIL_DE_DESTINO_NAO_ENCONTRADO), 404, { requestId });
    }

    const { data: etapas, error: etapasErr } = await supabase
      .from("crm_stages")
      .select("id, pipeline_id, position, is_won, is_lost, is_archived")
      .eq("organization_id", orgId)
      .eq("pipeline_id", input.pipeline_id)
      .eq("is_archived", false)
      .order("position", { ascending: true });
    if (etapasErr) return falhaInterna("internal_error", etapasErr, { requestId });

    const destino = escolheEtapaDeDestino((etapas ?? []) as EtapaDoFunil[], input.stage_id);
    if (!destino.ok) return fail(destino.code, t(destino.texto), destino.status, { requestId });

    // Client de SERVIÇO: só a função nomeada passa a trava do banco que impede
    // trocar `pipeline_id` num UPDATE solto. O handler filtra `organization_id`
    // em toda leitura e escrita, com a organização do `authz` (nunca do corpo).
    // `exigirAberto`: a leitura acima é da SESSÃO e anterior; o handler refaz a
    // pergunta na leitura cujo `updated_at` trava a RPC — um negócio encerrado
    // entre as duas não é movido (nem reaberto pelo gatilho de etapa).
    const movido = await moverParaOutroFunilHandler(createAdminClient(), handlerCtx, leadId, {
      to_stage_id: destino.etapa.id,
      exigirAberto: true,
    });

    // 1015: a resposta segue o recorte do GET (campo não público só para administrador).
    const recortado = await recortarLinhaDaResposta(supabase, orgId, movido, authz.org.role, requestId);
    if (!recortado.ok) return recortado.resposta;
    return ok({ lead: recortado.linha }, { requestId });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }
}
