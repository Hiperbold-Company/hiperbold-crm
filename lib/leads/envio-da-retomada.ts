/**
 * O ENVIO DE UMA RETOMADA APROVADA: ele vai sair? Se não vai, por quê?
 *
 * A rota de aprovação agendava um `followup_turn` sem fronteira de atendimento
 * (`service_boundary`) e respondia "agendado": o worker recusava TODOS por
 * `service_boundary_stale` e a pessoa não ficava sabendo. Aqui a pergunta é
 * feita ANTES de agendar, com as mesmas réguas que o turno aplica depois
 * (`executarTurnoDoAgente`): conta parada, elegibilidade da conversa, handoff e
 * o agente que o resolvedor escolheria. O que o turno pularia em silêncio vira
 * motivo na hora.
 *
 * `verificarEnvioDaRetomada` só LÊ. A captura da fronteira abre ou reabre o
 * atendimento (`fn_service_begin`), então só acontece em `agendarRetomada`,
 * depois do sim.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import type { PublishedAgentConfig } from "@/lib/agent-engine/agent/agent-config";
import { isLeadInHandoff } from "@/lib/agent-engine/agent/human-handoff";
import { resolveConversationTurn } from "@/lib/agent-engine/agent/resolve-turn-agent";
import type { LlmEdgeConfig } from "@/lib/agent-engine/edge/llm/run-model-call";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { decidirElegibilidadeDaConversa } from "@/lib/ai/elegibilidade/consulta-pg";
import { ttlDaAutorizacaoMs, type MotivoDeElegibilidade } from "@/lib/ai/elegibilidade/gate";
import { contaEmModoLeituraPeloPool } from "@/lib/billing/assinatura/modo-leitura";
import { CHANNEL_PROVIDER_META } from "@/lib/channels/capabilities";
import { canalAceitaTextoLivreAgora } from "@/lib/channels/janela";
import { isStatusSendable } from "@/lib/channels/meta/template-binding";
import type { RetornoAgendado } from "@/lib/followup/retorno";
import { criaRetornoDbSupabase } from "@/lib/followup/retorno-crm";
import { criaRetornoDbPg } from "@/lib/followup/retorno-pg";

export type MotivoSemEnvio =
  | "sem_contato"
  | "sem_conversa"
  | "grupo"
  | "contato_bloqueado"
  | "contato_anonimizado"
  | "conta_parada"
  | "canal_indisponivel"
  | "conversa_com_a_equipe"
  | "ia_nao_atende_o_contato"
  | "sem_agente"
  | "agente_pausado"
  | "janela_fechada"
  | "retorno_ja_agendado"
  | "falha";

export type VerificacaoDaRetomada =
  /** `rascunho` = agente assistido: a mensagem espera a aprovação na conversa. */
  | { envia: true; modo: "mensagem" | "rascunho"; conversationId: string }
  | { envia: false; motivo: MotivoSemEnvio; conversationId: string | null };

/** O veto da régua de elegibilidade, na pergunta que a tela responde. */
function motivoDaElegibilidade(motivo: MotivoDeElegibilidade): MotivoSemEnvio {
  switch (motivo) {
    case "org_nao_operante":
      return "conta_parada";
    case "canal_desativado":
      return "canal_indisponivel";
    case "conversa_de_humano":
    case "conversa_silenciada":
    case "force_human":
      return "conversa_com_a_equipe";
    default:
      return "ia_nao_atende_o_contato";
  }
}

interface Alvo {
  is_blocked: boolean;
  is_anonymized: boolean;
  is_personal: boolean;
  kind: string;
  conversation_id: string | null;
  is_group: boolean | null;
  status: string | null;
  last_inbound_at: Date | null;
  channel_session_id: string | null;
  provider: string | null;
  canal_arquivado: boolean;
}

export async function verificarEnvioDaRetomada(
  deps: { pool: pg.Pool; llmCfg: LlmEdgeConfig; log: Logger; agora?: Date },
  alvo: { organizationId: string; contactId: string | null },
): Promise<VerificacaoDaRetomada> {
  const { pool } = deps;
  const { organizationId, contactId } = alvo;
  if (!contactId) return { envia: false, motivo: "sem_contato", conversationId: null };

  // A MESMA conversa que `fn_service_begin` escolhe (a mais recente que não é
  // grupo): a verificação e a fronteira falam do mesmo atendimento. A de grupo
  // só aparece quando é a única, para o aviso ter para onde levar.
  const { rows } = await pool.query<Alvo>(
    `select ct.is_blocked, ct.is_anonymized, ct.is_personal, ct.kind,
            v.id as conversation_id, v.is_group, v.status, v.last_inbound_at, v.channel_session_id,
            cs.provider, (cs.id is null or cs.archived_at is not null) as canal_arquivado
       from contacts ct
       left join lateral (
         select c.* from conversations c
          where c.organization_id = ct.organization_id and c.contact_id = ct.id
          order by c.is_group asc, c.last_message_at desc nulls last, c.created_at desc
          limit 1
       ) v on true
       left join channel_sessions cs
         on cs.id = v.channel_session_id and cs.organization_id = ct.organization_id
      where ct.organization_id = $1 and ct.id = $2`,
    [organizationId, contactId],
  );
  const linha = rows[0];
  if (!linha) return { envia: false, motivo: "sem_contato", conversationId: null };
  const conversationId = linha.conversation_id;
  const nao = (motivo: MotivoSemEnvio): VerificacaoDaRetomada => ({ envia: false, motivo, conversationId });

  if (linha.is_anonymized) return { envia: false, motivo: "contato_anonimizado", conversationId: null };
  if (linha.is_blocked) return nao("contato_bloqueado");
  if (linha.kind === "whatsapp_group" || linha.is_group === true) return nao("grupo");
  if (linha.is_personal) return nao("ia_nao_atende_o_contato");
  if (await contaEmModoLeituraPeloPool(pool, organizationId)) return nao("conta_parada");
  if (conversationId === null || linha.channel_session_id === null) return nao("sem_conversa");
  if (linha.canal_arquivado) return nao("canal_indisponivel");

  const agora = deps.agora ?? new Date();
  const elegibilidade = await decidirElegibilidadeDaConversa(pool, {
    organizationId,
    conversationId,
    agora,
    ttlMs: ttlDaAutorizacaoMs(process.env),
  });
  if (elegibilidade === null) return nao("sem_conversa");
  // Atendimento encerrado: agendar o reabre, e reabrir solta o responsável
  // (`fn_service_stamp_status`). O dono antigo não segura a retomada.
  const encerrada = ["closed", "resolved", "archived"].includes(linha.status ?? "");
  if (!elegibilidade.permite && !(encerrada && elegibilidade.motivo === "conversa_de_humano")) {
    return nao(motivoDaElegibilidade(elegibilidade.motivo));
  }
  // Enxerga o silêncio de OUTRA conversa do mesmo contato, que o turno também lê.
  if (await isLeadInHandoff(pool, organizationId, contactId)) return nao("conversa_com_a_equipe");

  // O resolvedor do turno, na forma do follow-up (`inbound: false`): só lê, sem
  // chamar modelo. Sem agente publicado o turno cairia no genérico — que não é o
  // que a pessoa aprovou.
  let agente: PublishedAgentConfig | null;
  try {
    const resolvido = await resolveConversationTurn(
      pool,
      deps.llmCfg,
      {
        tenantId: organizationId,
        leadId: contactId,
        jobId: "",
        conversationId,
        channelSessionId: linha.channel_session_id,
        inbound: false,
      },
      { log: deps.log },
    );
    if (resolvido.silencioPeloPublico === true) return nao("ia_nao_atende_o_contato");
    agente = resolvido.config;
  } catch (err) {
    // Roteador por remetente sem agente publicado: o turno falharia do mesmo jeito.
    if (!(err instanceof Error) || !err.message.startsWith("sender_route_")) throw err;
    agente = null;
  }
  if (agente === null) return nao("sem_agente");
  if (agente.pausedAt) return nao("agente_pausado");

  if (!canalAceitaTextoLivreAgora(linha.provider, linha.last_inbound_at?.toISOString() ?? null, agora)) {
    // Fora das 24 h só sai modelo aprovado. Mesmo escopo de `definicaoNaConexao`:
    // o modelo é da conexão, ou da conta oficial dela.
    const { rows: modelos } = await pool.query<{ status: string }>(
      `select distinct t.status from meta_templates t
        where t.organization_id = $1
          and (t.channel_session_id = $2
            or (t.channel_session_id is null and exists (
              select 1 from channel_sessions s
               where s.organization_id = $1 and s.id = $2
                 and s.provider = $3 and s.meta_waba_id = t.waba_id)))`,
      [organizationId, linha.channel_session_id, CHANNEL_PROVIDER_META],
    );
    if (!modelos.some((m) => isStatusSendable(m.status))) return nao("janela_fechada");
  }

  // Um retorno vivo por contato: a guarda do agendador do agente vale aqui.
  if (await criaRetornoDbPg(pool).buscaRetornoVivo(organizationId, contactId)) return nao("retorno_ja_agendado");

  return {
    envia: true,
    modo: agente.operationMode === "assisted" ? "rascunho" : "mensagem",
    conversationId,
  };
}

/**
 * Agenda o turno com a fronteira do atendimento capturada AGORA, pelo mesmo
 * adaptador dos outros retornos (`beginServiceAtOrigin`). A hora é a da
 * aprovação: adiar transformaria uma decisão em promessa.
 */
export async function agendarRetomada(
  admin: SupabaseClient,
  alvo: { organizationId: string; contactId: string; proposalId: string },
): Promise<RetornoAgendado> {
  return criaRetornoDbSupabase(admin).insere(alvo.organizationId, {
    contactId: alvo.contactId,
    quando: new Date(),
    payload: {
      reason: "Retomada de contato autorizada por um humano",
      promise: null,
      promised_at: null,
      // Quem avisa que a mensagem não saiu (`aviso-retomada-sem-envio.ts`) a reconhece por aqui.
      source: "reactivation",
      proposal_id: alvo.proposalId,
    },
  });
}

/** O que a tela diz a quem acabou de aprovar. */
export function mensagemDaRetomada(
  t: (texto: string) => string,
  r: { envia: true; modo: "mensagem" | "rascunho" } | { envia: false; motivo: MotivoSemEnvio },
): string {
  if (r.envia) {
    return r.modo === "rascunho"
      ? t("Aprovada. A IA vai preparar uma sugestão de mensagem para a equipe revisar na conversa.")
      : t("Aprovada. A IA vai escrever ao cliente no próximo horário de envio permitido.");
  }
  switch (r.motivo) {
    case "sem_contato":
      return t("Aprovada, mas nenhuma mensagem vai sair: este negócio não tem contato.");
    case "sem_conversa":
      return t("Aprovada. Ainda não há conversa com este cliente, então comece você a conversa.");
    case "grupo":
      return t("Aprovada. A IA não escreve em grupos, então escreva você no grupo.");
    case "contato_bloqueado":
      return t("Aprovada, mas nenhuma mensagem vai sair: este contato está bloqueado.");
    case "contato_anonimizado":
      return t("Aprovada, mas nenhuma mensagem vai sair: os dados deste contato foram apagados.");
    case "conta_parada":
      return t("Aprovada, mas nenhuma mensagem vai sair: a conta da empresa está parada.");
    case "canal_indisponivel":
      return t("Aprovada, mas nenhuma mensagem vai sair: a conexão desta conversa está pausada ou foi excluída.");
    case "conversa_com_a_equipe":
      return t("Aprovada. A conversa está com a equipe e a IA não escreve nela, então escreva você ao cliente.");
    case "ia_nao_atende_o_contato":
      return t("Aprovada. A IA não está liberada para atender este cliente, então escreva você.");
    case "sem_agente":
      return t("Aprovada. Nenhum agente de IA atende este número, então escreva você ao cliente.");
    case "agente_pausado":
      return t("Aprovada. O agente de IA deste número está pausado, então escreva você ao cliente.");
    case "janela_fechada":
      return t(
        "Aprovada, mas a IA não pode escrever: o cliente não responde há mais de 24 horas e este número não tem modelo de mensagem aprovado.",
      );
    case "retorno_ja_agendado":
      return t("Aprovada. Este cliente já tem um retorno agendado, então nenhuma outra mensagem foi criada.");
    case "falha":
      return t("Aprovada, mas não foi possível agendar a mensagem. Escreva você ao cliente.");
  }
}
