import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/leads/[id]/reactivation
 *
 * O humano decide sobre a proposta de reativação: `accept` ou `dismiss`. Os
 * DOIS geram atividade — recusa é sinal, não ausência de sinal. "Vi e decidi
 * não retomar" é o que distingue um negócio encerrado com critério de um
 * negócio esquecido, e sem registro os dois ficam idênticos na timeline.
 *
 * ⚠️ A TRAVA COMPARA A IDENTIDADE DA PROPOSTA (`proposal_id`), não o estado do
 * lead. Entre o render e o clique a proposta pode ter VENCIDO — e aceitar uma
 * proposta vencida executaria, em nome de quem clicou, uma decisão que o
 * sistema já registrou como não tomada. O `status = 'pending'` no UPDATE (o da
 * recusa aqui, o do aceite em `agendarRetomada`, junto com o agendamento) fecha a
 * corrida no banco: quem perder recebe 409 e vê a tela atualizada.
 *
 * Mesmo raciocínio da wave 4, um degrau adiante: lá a trava era contra o agente
 * reescrever a proposta; aqui é contra o RELÓGIO tê-la encerrado.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { audit } from "@/lib/audit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requestTurnDeps } from "@/lib/agent-engine/agent/request-deps";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import {
  agendarRetomada,
  cancelarRetomada,
  desfazerAceite,
  mensagemDaRetomada,
  verificarEnvioDaRetomada,
  type VerificacaoDaRetomada,
} from "@/lib/leads/envio-da-retomada";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const Body = z.object({
  decision: z.enum(["accept", "dismiss"]),
  /** QUAL proposta estava na tela. Ver o ⚠️ do cabeçalho. */
  proposal_id: z.string().uuid(),
});

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;

  const guard = await requireRole("agent", { requestId });
  if (!guard.ok) return guard.response;
  const t = (texto: string) => traduzir(texto, guard.user.idioma);
  const orgId = guard.org.orgId;
  const userId = guard.user.id;

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_body", t("decision e proposal_id são obrigatórios."), 400, { requestId });
  }
  const { decision, proposal_id } = parsed.data;

  const supabase = await createClient();

  /** A proposta não espera mais decisão: diz por quê, para a pessoa não clicar de novo. */
  const jaDecidida = async (): Promise<Response> => {
    // Não distinguimos "não existe" de "já não está pendente" na MENSAGEM por
    // vazamento? Não: aqui distinguir ajuda e não expõe nada — a pessoa precisa
    // saber que a proposta venceu, senão ela clica de novo achando que falhou.
    const { data: existe } = await supabase
      .from("crm_lead_reactivations")
      .select("status, decided_at, expires_at")
      .eq("id", proposal_id)
      .eq("lead_id", leadId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (existe) {
      const proposta = existe as {
        status: string;
        decided_at: string | null;
        expires_at: string | null;
      };
      // `expired` tem mais de um motivo (oficial #6721). O vencimento só alcança
      // proposta com o prazo no passado e grava `decided_at = agora`; o fecho do
      // negócio (gatilho da migration 1288) grava ANTES do prazo. Encerrada
      // antes do prazo com o negócio aberto = ele fechou e reabriu, ou voltou a
      // andar: não dá para dizer "o negócio fechou" a quem o vê aberto.
      let motivo = t("decidida");
      if (proposta.status === "pending") {
        motivo = t("encerrada pelo prazo");
      } else if (proposta.status === "expired") {
        const peloPrazo =
          !proposta.decided_at ||
          !proposta.expires_at ||
          new Date(proposta.decided_at).getTime() >= new Date(proposta.expires_at).getTime();
        if (peloPrazo) {
          motivo = t("encerrada pelo prazo");
        } else {
          const { data: negocio } = await supabase
            .from("crm_leads")
            .select("status")
            .eq("id", leadId)
            .eq("organization_id", orgId)
            .maybeSingle();
          motivo =
            (negocio as { status: string } | null)?.status === "open"
              ? t("encerrada porque o negócio voltou a andar")
              : t("encerrada porque o negócio fechou");
        }
      }
      return fail(
        "reactivation_not_pending",
        `${t("Esta sugestão já foi")} ${motivo}.`,
        409,
        { requestId },
      );
    }
    return fail("not_found", t("Sugestão não encontrada."), 404, { requestId });
  };

  const { data: lead } = await supabase
    .from("crm_leads")
    .select("contact_id")
    .eq("id", leadId)
    .eq("organization_id", orgId)
    .maybeSingle();
  const contactId = (lead as { contact_id: string | null } | null)?.contact_id ?? null;

  let retornoId: string | null = null;
  let envio: VerificacaoDaRetomada | null = null;
  if (decision === "accept") {
    // Lida com o acesso de quem clicou: a escrita vai pelo pool, que ignora a RLS.
    const { data: viva, error } = await supabase
      .from("crm_lead_reactivations")
      .select("id")
      .eq("id", proposal_id)
      .eq("lead_id", leadId)
      .eq("organization_id", orgId)
      .eq("status", "pending")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (error) return falhaInterna("internal_error", error, { requestId });
    if (!viva) return jaDecidida();

    try {
      const pool = getRequestPool();
      const { llmCfg, log, knobs } = requestTurnDeps();
      envio = await verificarEnvioDaRetomada(
        { pool, llmCfg, log, tetoDeTurnosPorHora: knobs.maxAiTurnsPerContactPerHour },
        { organizationId: orgId, contactId },
      );
      // `cron_jobs` + `followup_turn` é como toda mensagem agendada sai deste
      // produto, com a fronteira do atendimento capturada agora: sem ela o
      // worker recusa o turno.
      if (envio.envia && contactId) {
        const agendamento = await agendarRetomada(pool, {
          organizationId: orgId,
          leadId,
          contactId,
          conversationId: envio.conversationId,
          proposalId: proposal_id,
          userId,
        });
        if (agendamento.agendada) retornoId = agendamento.retorno.id;
        else if (agendamento.motivo === "proposta_decidida") return jaDecidida();
        else envio = { envia: false, conversationId: envio.conversationId, ...agendamento };
      }
    } catch (err) {
      registraFalhaDoEnvio(err, { orgId, leadId, requestId });
      return fail(
        "internal_error",
        t("Não foi possível agendar a mensagem. A sugestão continua no negócio para você tentar de novo."),
        500,
        { requestId },
      );
    }

    // Veto: nada foi gravado e a proposta segue esperando. Não é decisão tomada,
    // então não há atividade nem auditoria; a tela diz o motivo.
    if (!envio.envia) {
      return ok(
        {
          id: proposal_id,
          status: "pending",
          envio_agendado: false,
          motivo: envio.motivo,
          mensagem: mensagemDaRetomada(t, envio),
          conversation_id: envio.conversationId,
        },
        { requestId },
      );
    }
  } else {
    // O UPDATE condicional É a trava: `status = 'pending'` no WHERE. Ler-e-depois-
    // escrever deixaria a janela em que o watcher vence a proposta no meio.
    const { data: recusada, error } = await supabase
      .from("crm_lead_reactivations")
      .update({ status: "dismissed", decided_at: new Date().toISOString(), decided_by_user_id: userId })
      .eq("id", proposal_id)
      .eq("lead_id", leadId)
      .eq("organization_id", orgId)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (error) return falhaInterna("internal_error", error, { requestId });
    if (!recusada) return jaDecidida();
  }

  const atividade = await emitLeadActivity(supabase, {
    organizationId: orgId,
    leadId,
    contactId,
    type: decision === "accept" ? "reactivation_accepted" : "reactivation_dismissed",
    sourceModule: "crm",
    sourceId: leadId,
    actor: { type: "user", id: userId },
    // Nomeia a decisão, nunca o conteúdo da proposta nem dado do negócio.
    // Canônico em português: quem traduz é a LEITURA (`t(item.reason)`). Ver o
    // bloco "vocabulario de dominio persistido" em `lib/i18n/dicionario.ts`.
    reason:
      decision === "accept"
        ? "Retomada de contato aprovada"
        : "Retomada de contato descartada — decisão registrada",
    payload: { proposal_id },
  });
  if (!atividade.ok) {
    // ALTO: esta atividade É O REGISTRO DA DECISÃO, não rastro de algo já
    // visível. Sem ela, o negócio volta ao normal e ninguém sabe quem mandou —
    // e a próxima proposta nasce sem saber que esta foi recusada.
    await registraFalhaDeAtividade(supabase, {
      organizationId: orgId,
      leadId,
      tipo: decision === "accept" ? "reactivation_accepted" : "reactivation_dismissed",
      origem: "api/v1/leads/[id]/reactivation",
      erro: atividade.error,
      requestId,
    });
    // Só diz "nada foi enviado" se o agendamento foi mesmo retirado. Já
    // disparado, a mensagem segue e a falha do registro fica no aviso acima.
    const parado = !retornoId || (await cancelarRetomada(getRequestPool(), orgId, retornoId).catch(() => false));
    if (parado) {
      if (decision === "accept") {
        await desfazerAceite(getRequestPool(), { organizationId: orgId, leadId, proposalId: proposal_id, userId });
      }
      return fail(
        "activity_write_failed",
        t("A decisão não pôde ser registrada. Nada foi enviado ao cliente."),
        500,
        { requestId },
      );
    }
  }

  if (retornoId) {
    await audit({
      action: "followup.scheduled",
      actorUserId: userId,
      organizationId: orgId,
      resourceType: "cron_job",
      resourceId: retornoId,
      requestId,
      metadata: { via: "reactivation", contact_id: contactId, lead_id: leadId, proposal_id },
    });
  }

  await audit({
    action: decision === "accept" ? "lead.reactivation_accepted" : "lead.reactivation_dismissed",
    actorUserId: userId,
    organizationId: orgId,
    resourceType: "crm_lead",
    resourceId: leadId,
    requestId,
    metadata: {
      proposal_id,
      ...(envio ? { envio_agendado: true, motivo: null } : {}),
    },
  });

  return ok(
    {
      id: proposal_id,
      status: decision === "accept" ? "accepted" : "dismissed",
      envio_agendado: envio !== null,
      motivo: null,
      /** Pronta para a tela, no idioma de quem aprovou. `null` na recusa. */
      mensagem: envio ? mensagemDaRetomada(t, envio) : null,
      conversation_id: envio?.conversationId ?? null,
    },
    { requestId },
  );
}

function registraFalhaDoEnvio(
  err: unknown,
  onde: { orgId: string; leadId: string; requestId: string },
): void {
  logger.error("reativacao.envio_nao_agendado", {
    organization_id: onde.orgId,
    lead_id: onde.leadId,
    request_id: onde.requestId,
    error: (err instanceof Error ? err.message : String((err as { message?: unknown } | null)?.message ?? err)).slice(0, 200),
  });
}
