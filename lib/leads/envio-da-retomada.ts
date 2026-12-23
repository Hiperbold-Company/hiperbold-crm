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
 * `verificarEnvioDaRetomada` não muda o atendimento. A captura da fronteira o
 * abre ou reabre (`fn_service_begin`), então só acontece em `agendarRetomada`,
 * depois do sim.
 */
import type pg from "pg";

import type { PublishedAgentConfig } from "@/lib/agent-engine/agent/agent-config";
import { isLeadInHandoff } from "@/lib/agent-engine/agent/human-handoff";
import { resolveConversationTurn } from "@/lib/agent-engine/agent/resolve-turn-agent";
import { gastoDeIaBloqueado } from "@/lib/agent-engine/edge/llm/gasto-bloqueado";
import type { LlmEdgeConfig } from "@/lib/agent-engine/edge/llm/run-model-call";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { decidirElegibilidadeDaConversa } from "@/lib/ai/elegibilidade/consulta-pg";
import { ttlDaAutorizacaoMs, type MotivoDeElegibilidade } from "@/lib/ai/elegibilidade/gate";
import { TETO_DE_TURNOS_POR_CONTATO_POR_HORA_PADRAO } from "@/lib/ai/elegibilidade/laco-de-robos";
import { parseServiceBoundary } from "@/lib/atendimento/fronteira";
import { withServiceBoundary } from "@/lib/atendimento/fronteira-server";
import { contaEmModoLeituraPeloPool } from "@/lib/billing/assinatura/modo-leitura";
import { CHANNEL_PROVIDER_META } from "@/lib/channels/capabilities";
import { canalAceitaTextoLivreAgora } from "@/lib/channels/janela";
import { isStatusSendable } from "@/lib/channels/meta/template-binding";
import type { RetornoAgendado } from "@/lib/followup/retorno";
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
  | "sem_saldo_de_ia"
  | "ia_nao_atende_o_contato"
  | "sem_agente"
  | "agente_pausado"
  | "janela_fechada"
  | "retorno_ja_agendado"
  | "retomada_recente";

export type VerificacaoDaRetomada =
  /** `rascunho` = agente assistido: a mensagem espera a aprovação na conversa. */
  | { envia: true; modo: "mensagem" | "rascunho"; conversationId: string }
  | { envia: false; motivo: MotivoSemEnvio; conversationId: string | null; atendente?: string | null };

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

interface DonoDaConversa {
  status: string | null;
  assignee_kind: string | null;
  assigned_to_user_id: string | null;
  assigned_to_user_name: string | null;
}

const estaEncerrada = (status: string | null) => ["closed", "resolved", "archived"].includes(status ?? "");

/**
 * Aberta, vale a régua do turno (`assignee_kind`). Encerrada, basta haver uma
 * pessoa: reabrir apagaria o dono, e aprovar uma mensagem não tira o
 * atendimento de um colega.
 */
const temDonoHumano = (c: DonoDaConversa) =>
  c.assignee_kind === "user" || (estaEncerrada(c.status) && c.assigned_to_user_id !== null);

interface Alvo extends DonoDaConversa {
  is_blocked: boolean;
  is_anonymized: boolean;
  is_personal: boolean;
  kind: string;
  conversation_id: string | null;
  is_group: boolean | null;
  last_inbound_at: Date | null;
  channel_session_id: string | null;
  provider: string | null;
  canal_arquivado: boolean;
}

export async function verificarEnvioDaRetomada(
  deps: { pool: pg.Pool; llmCfg: LlmEdgeConfig; log: Logger; agora?: Date; tetoDeTurnosPorHora?: number },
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
            v.id as conversation_id, v.is_group, v.status, v.assignee_kind, v.assigned_to_user_id,
            v.assigned_to_user_name, v.last_inbound_at, v.channel_session_id,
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
  if (temDonoHumano(linha)) {
    return { envia: false, motivo: "conversa_com_a_equipe", conversationId, atendente: linha.assigned_to_user_name };
  }

  const agora = deps.agora ?? new Date();
  const elegibilidade = await decidirElegibilidadeDaConversa(pool, {
    organizationId,
    conversationId,
    agora,
    ttlMs: ttlDaAutorizacaoMs(process.env),
    tetoDeTurnosPorHora: deps.tetoDeTurnosPorHora ?? TETO_DE_TURNOS_POR_CONTATO_POR_HORA_PADRAO,
  });
  if (elegibilidade === null) return nao("sem_conversa");
  // Sem exceção: `permite` só vem depois de TODOS os vetos do gate (número da
  // instalação, contato interno, lista de teste, autorização).
  if (!elegibilidade.permite) return nao(motivoDaElegibilidade(elegibilidade.motivo));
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
  const { provider, credentialId, model } = agente;
  if (await gastoDeIaBloqueado(pool, deps.llmCfg, { organizationId, agente: { provider, credentialId, model }, agora }, deps.log)) {
    return nao("sem_saldo_de_ia");
  }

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

  return {
    envia: true,
    modo: agente.operationMode === "assisted" ? "rascunho" : "mensagem",
    conversationId,
  };
}

/**
 * O trabalho `j` é o envio de uma sugestão que nasceu de uma retomada (agente
 * assistido)? O vínculo é gravado por `anotarRascunhoDaRetomada`.
 */
const SQL_SUGESTAO_DE_RETOMADA = `(j.kind = 'approved_reply' and exists (
  select 1 from job_queue r
   where r.organization_id = j.organization_id and r.contact_id = j.contact_id and r.kind = 'followup_turn'
     and r.payload->>'source' = 'reactivation' and r.payload->>'reply_draft_id' = j.payload->>'draft_id'))`;

export type AgendamentoDaRetomada =
  | { agendada: true; retorno: RetornoAgendado }
  /** A proposta já não espera decisão: outra pessoa decidiu, ou o prazo acabou. */
  | { agendada: false; motivo: "proposta_decidida" }
  | { agendada: false; motivo: "retorno_ja_agendado" | "retomada_recente" }
  | { agendada: false; motivo: "conversa_com_a_equipe"; atendente: string | null };

/**
 * Aceita a proposta, reabre (se preciso), captura a fronteira e agenda, numa
 * transação só: não existe aceite sem mensagem agendada, nem se o processo morrer
 * no meio, e um veto não consome a proposta. Sob a
 * trava de atendimento do contato (`fn_service_lock`): duas aprovações do mesmo
 * contato, simultâneas ou de negócios diferentes, dão UMA mensagem.
 *
 * A hora é a da aprovação: adiar transformaria uma decisão em promessa.
 */
export async function agendarRetomada(
  pool: pg.Pool,
  alvo: {
    organizationId: string;
    leadId: string;
    contactId: string;
    conversationId: string;
    proposalId: string;
    userId: string;
  },
): Promise<AgendamentoDaRetomada> {
  const { organizationId, contactId, conversationId } = alvo;
  const tx = await pool.connect();
  let erro: Error | undefined;
  try {
    await tx.query("begin");
    await tx.query("select public.fn_service_lock($1, $2)", [organizationId, contactId]);

    const aceite = await tx.query(
      `update crm_lead_reactivations
          set status = 'accepted', decided_at = now(), decided_by_user_id = $4
        where organization_id = $1 and lead_id = $2 and id = $3
          and status = 'pending' and expires_at > now()`,
      [organizationId, alvo.leadId, alvo.proposalId, alvo.userId],
    );
    if (aceite.rowCount !== 1) {
      await tx.query("rollback");
      return { agendada: false, motivo: "proposta_decidida" };
    }

    const retornos = criaRetornoDbPg(tx);
    // O agendador ANTES da fila: ao disparar, um vira o outro na mesma
    // transação. Na ordem contrária, um disparo entre as leituras escaparia das duas.
    const jaAgendado =
      (await retornos.buscaRetornoVivo(organizationId, contactId)) !== null ||
      (
        await tx.query(
          `select 1 from job_queue j
            where j.organization_id = $1 and j.contact_id = $2 and j.status in ('pending', 'running')
              and ((j.kind = 'followup_turn' and j.payload->>'source' = 'reactivation') or ${SQL_SUGESTAO_DE_RETOMADA})
            limit 1`,
          [organizationId, contactId],
        )
      ).rows.length > 0;
    if (jaAgendado) {
      await tx.query("rollback");
      return { agendada: false, motivo: "retorno_ja_agendado" };
    }

    // DEPOIS da fila: um turno que terminou entre as duas leituras já deixou o recibo.
    // Conta também a retida (conexão fora do ar): ela ainda sai quando a conexão
    // volta. Vetada ou com falha não impede, nem no recibo nem na mensagem.
    // `coalesce`: a mensagem nasce com o id do recibo; o vínculo só vem depois.
    // `requested` sem mensagem nunca saiu (mesma regra da borda de envio).
    const { rows: recentes } = await tx.query(
      `select 1 from send_ledger l
         join job_queue j on j.id = l.job_id and j.organization_id = l.organization_id
         left join messages m on m.organization_id = l.organization_id and m.id = coalesce(l.crm_message_id, l.id)
        where l.organization_id = $1 and l.contact_id = $2
          and l.status in ('accepted', 'queued', 'requested') and m.status is distinct from 'failed'
          and (l.status <> 'requested' or m.id is not null)
          and l.updated_at > now() - interval '24 hours'
          and ((j.kind = 'followup_turn' and j.payload->>'source' = 'reactivation') or ${SQL_SUGESTAO_DE_RETOMADA})
        limit 1`,
      [organizationId, contactId],
    );
    if (recentes.length > 0) {
      await tx.query("rollback");
      return { agendada: false, motivo: "retomada_recente" };
    }

    // Relida sob a trava: alguém pode ter assumido depois da verificação.
    const { rows } = await tx.query<DonoDaConversa & { active_ai_agent_id: string | null }>(
      `select status, assignee_kind, assigned_to_user_id, assigned_to_user_name, active_ai_agent_id
         from conversations where organization_id = $1 and id = $2 and contact_id = $3 for no key update`,
      [organizationId, conversationId, contactId],
    );
    const conversa = rows[0];
    if (!conversa) throw new Error("retomada: a conversa verificada não existe mais");
    if (temDonoHumano(conversa)) {
      await tx.query("rollback");
      return { agendada: false, motivo: "conversa_com_a_equipe", atendente: conversa.assigned_to_user_name };
    }
    if (estaEncerrada(conversa.status)) {
      await reabrirSemDistribuir(tx, organizationId, conversationId, conversa.active_ai_agent_id);
    }

    const { rows: inicio } = await tx.query<{ fronteira: unknown }>(
      "select public.fn_service_begin($1, $2) as fronteira",
      [organizationId, contactId],
    );
    const fronteira = parseServiceBoundary(inicio[0]?.fronteira);
    if (!fronteira || fronteira.conversation_id !== conversationId) {
      throw new Error("retomada: a conversa do atendimento mudou durante a aprovação");
    }
    const retorno = await withServiceBoundary(tx, fronteira, () =>
      retornos.insere(organizationId, {
        contactId,
        quando: new Date(),
        payload: {
          reason: "Retomada de contato autorizada por um humano",
          promise: null,
          promised_at: null,
          // Quem avisa que a mensagem não saiu (`aviso-retomada-sem-envio.ts`) a reconhece por aqui.
          source: "reactivation",
          proposal_id: alvo.proposalId,
        },
      }),
    );
    await tx.query("commit");
    return { agendada: true, retorno };
  } catch (err) {
    erro = err instanceof Error ? err : new Error(String(err));
    await tx.query("rollback").catch(() => undefined);
    throw erro;
  } finally {
    tx.release(erro);
  }
}

/**
 * Reabre para a IA. Os gatilhos de reabertura (`trg_service_reopened_routing` e
 * `trg_routing_assignment_changed`) pedem distribuição para QUALQUER status
 * aberto: seria sortear um atendente porque a IA vai escrever. O pedido nasce
 * nesta transação e é encerrado nela, antes de o distribuidor poder vê-lo.
 *
 * O agente que atendia volta: a reabertura o apaga, e a verificação contou com ele.
 */
async function reabrirSemDistribuir(
  tx: pg.PoolClient,
  organizationId: string,
  conversationId: string,
  agenteAtivo: string | null,
): Promise<void> {
  await tx.query("select public.fn_service_status($1, $2, 'ai_handling')", [organizationId, conversationId]);
  await tx.query(
    `update event_log
        set status = 'done', metadata = coalesce(metadata, '{}'::jsonb) || '{"dispensado_por":"retomada_da_ia"}'::jsonb
      where organization_id = $1 and entity_id = $2
        and event_type = 'conversation.routing_requested' and status = 'pending'`,
    [organizationId, conversationId],
  );
  if (agenteAtivo !== null) {
    await tx.query("update conversations set active_ai_agent_id = $3 where organization_id = $1 and id = $2", [
      organizationId,
      conversationId,
      agenteAtivo,
    ]);
  }
}

/**
 * O registro da decisão falhou depois de agendada: a proposta volta a esperar, para
 * a pessoa tentar de novo. `false` = não voltou (já venceu, ou há outra viva no negócio).
 */
export async function desfazerAceite(
  pool: pg.Pool,
  alvo: { organizationId: string; leadId: string; proposalId: string; userId: string },
): Promise<boolean> {
  try {
    const { rowCount } = await pool.query(
      `update crm_lead_reactivations
          set status = 'pending', decided_at = null, decided_by_user_id = null
        where organization_id = $1 and lead_id = $2 and id = $3
          and status = 'accepted' and decided_by_user_id = $4 and expires_at > now()`,
      [alvo.organizationId, alvo.leadId, alvo.proposalId, alvo.userId],
    );
    return (rowCount ?? 0) > 0;
  } catch {
    return false;
  }
}

/** A mensagem ainda não saiu do agendador? Então não sai mais. */
export async function cancelarRetomada(pool: pg.Pool, organizationId: string, retornoId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update cron_jobs set enabled = false, cancelled_at = now(), cancel_reason = 'aprovacao_nao_registrada', updated_at = now()
      where organization_id = $1 and id = $2 and enabled = true`,
    [organizationId, retornoId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * O que a tela diz a quem clicou em aprovar. Só a primeira forma é aprovação: com
 * um veto nada é gravado, e a proposta segue esperando.
 */
export function mensagemDaRetomada(
  t: (texto: string) => string,
  r: { envia: true; modo: "mensagem" | "rascunho" } | { envia: false; motivo: MotivoSemEnvio; atendente?: string | null },
): string {
  if (r.envia) {
    return r.modo === "rascunho"
      ? t("Aprovada. A IA vai preparar uma sugestão de mensagem para a equipe revisar na conversa.")
      : t(
          "Aprovada. A IA vai tentar escrever ao cliente no próximo horário de envio permitido. Se não sair, avisamos na Central.",
        );
  }
  switch (r.motivo) {
    case "sem_contato":
      return t("Nenhuma mensagem vai sair: este negócio não tem contato.");
    case "sem_conversa":
      return t("Ainda não há conversa com este cliente, então comece você a conversa.");
    case "grupo":
      return t("A IA não escreve em grupos, então escreva você no grupo.");
    case "contato_bloqueado":
      return t("Nenhuma mensagem vai sair: este contato está bloqueado.");
    case "contato_anonimizado":
      return t("Nenhuma mensagem vai sair: os dados deste contato foram apagados.");
    case "conta_parada":
      return t("Nenhuma mensagem vai sair: a conta da empresa está parada.");
    case "canal_indisponivel":
      return t("Nenhuma mensagem vai sair: a conexão desta conversa está pausada ou foi excluída.");
    case "sem_saldo_de_ia":
      return t("A IA não pode escrever: o saldo ou o limite de gasto com IA da empresa acabou. Escreva você ao cliente ou aprove de novo depois.");
    case "conversa_com_a_equipe":
      if (r.atendente) {
        return t("A conversa está com {nome} e a IA não escreve nela. Combine com {nome} quem escreve ao cliente.").replaceAll(
          "{nome}",
          () => r.atendente ?? "",
        );
      }
      return t("A conversa está com a equipe e a IA não escreve nela, então escreva você ao cliente.");
    case "ia_nao_atende_o_contato":
      return t("A IA não está liberada para atender este cliente, então escreva você.");
    case "sem_agente":
      return t("Nenhum agente de IA atende este número, então escreva você ao cliente.");
    case "agente_pausado":
      return t("O agente de IA deste número está pausado. Escreva você ao cliente ou aprove de novo depois.");
    case "janela_fechada":
      return t(
        "A IA não pode escrever: o cliente não responde há mais de 24 horas e este número não tem modelo de mensagem aprovado.",
      );
    case "retorno_ja_agendado":
      return t("Este cliente já tem um retorno agendado, então nenhuma outra mensagem foi criada.");
    case "retomada_recente":
      return t("Este contato já recebeu uma mensagem de retomada nas últimas 24 horas.");
  }
}
