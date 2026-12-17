/**
 * O LAÇO DO COMPROMISSO — o que acontece no sistema depois que um compromisso
 * nasce, muda ou é desmarcado: gatilho de automação, vínculo com o negócio,
 * atividade na timeline e espelho da etapa.
 *
 * Morava dentro de `app/api/v1/agenda/agendamentos/_handler.ts` e saiu de lá
 * SEM mudar de comportamento para ter um segundo chamador: a reunião que chega
 * do Calendly (`lib/calendly/processar.ts`) precisa do MESMO laço, senão as
 * automações da Agenda, o dossiê do negócio e a timeline não a enxergariam. Os
 * parâmetros novos (`autor`, `etapaId`, `emitirGatilho`) são opcionais e, quando
 * ausentes, reproduzem exatamente o que o handler fazia.
 */
import { payloadDoAviso, type RecorteDoCompromisso, type TipoDoAtendimento } from "@/lib/agenda/aviso-do-compromisso";
import { autorParaTimeline, type Transicao } from "@/lib/agenda/laco";
import {
  ALVO_DE_VINCULO_DO_AGENDAMENTO,
  ENTIDADE_DO_AGENDAMENTO,
  VINCULO_DE_AGENDAMENTO,
  type AutorDoAgendamento,
} from "@/lib/agenda/tipos";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import { moverLeadParaEtapaDeAgendamento } from "@/lib/leads/appointment-stage-move";
import { logger } from "@/lib/logger";
import type { SupabaseClient } from "@supabase/supabase-js";

type SB = SupabaseClient;

/**
 * `Actor` → o vocabulário de `calendar_appointments.created_by_kind`.
 *
 * ⚠️ O TOKEN DE SERVIDOR NÃO É A IA. Este ternário dizia `ai` para TUDO que não
 * fosse pessoa, e a MESMA ação saía com duas autorias no MESMO request: a
 * timeline, logo abaixo, grava `autorParaTimeline(ctx.actor.type)` — que manda
 * `api_token` para `system` —, e a coluna do compromisso dizia `ai`. A tela
 * (`ROTULO_DO_AUTOR`) anunciava "Marcado pelo atendente de IA" para compromisso
 * que algoritmo nenhum escreveu (issue #866). Fora daqui, `actorParaAtividade`
 * (lib/leads/activity-emitter.ts) e `especieDe` (lib/operacao/autoria.ts) já
 * diziam o mesmo: quem age por token é o PRODUTO, não a IA.
 *
 * `webhook_source` continua `ai` — e isso é divergência CONHECIDA, não
 * esquecimento: a automação do motor se apresenta como IA no balão da conversa
 * (`components/inbox/MessageBubble.tsx`), e mover as duas colunas juntas é
 * decisão de produto com efeito de leitura (as telas que contam "o que a IA
 * marcou/falou" passam a excluir automação). Fica para issue própria, com o
 * mesmo argumento escrito no mapeamento de `messages.sent_via`.
 */
export function autorParaCriacao(actor: Actor): string {
  if (actor.type === "user") return "user";
  if (actor.type === "api_token") return "system";
  return "ai";
}

/**
 * Vínculo e atividade no mesmo fluxo da mutação.
 *
 * `crm_lead_links` faz o compromisso PERTENCER ao negócio (é por ele que o
 * dossiê o lista); `crm_lead_activities` aparece na timeline. A pendência Google
 * vem da revisão publicável persistida. Só o vínculo e nada aparece na tela; só
 * a atividade e o dossiê não acha o compromisso.
 *
 * ⚠️ `crm_lead_activities.lead_id` é NOT NULL: agendamento de contato que ainda
 * não virou lead não tem onde ancorar, e o rastro vira `event_log` por
 * `registraFalhaDeAtividade` em vez de sumir. Não se inventa um terceiro caminho.
 */
export async function fecharOLaco(
  supabase: SB,
  ctx: HandlerCtx,
  args: {
    appointmentId: string;
    contactId: string | null;
    atividade: string | null;
    /** Gatilho de automação, ou `null` quando a transição não é notícia para uma regra. */
    gatilho: string | null;
    transicao: Transicao;
    fusoDoCompromisso: string;
    nomeDoTipo: string;
    outcome?: Record<string,unknown>;
    /**
     * Quem fez a mudança, quando NÃO é o ator do contexto. O Calendly entra como
     * `webhook_source` (o produto recebeu um aviso), e `autorParaCriacao` o
     * leria como `ai`: a timeline e o aviso diriam que a IA marcou o que o
     * próprio cliente marcou. Ausente, vale o ator — o comportamento de sempre.
     */
    autor?: AutorDoAgendamento;
    /**
     * A etapa para onde o negócio vai, quando a integração escolheu uma. Ausente,
     * vale o espelho padrão por slug (`moverLeadParaEtapaDeAgendamento`).
     */
    etapaId?: string | null;
    /**
     * `false` não emite o gatilho de automação. Só a importação inicial do
     * Calendly usa: trazer 300 reuniões de uma vez não pode disparar 300
     * mensagens das regras da empresa no clique de Conectar.
     */
    emitirGatilho?: boolean;
    /**
     * O negócio a usar, quando quem chama já sabe qual é (o Calendly usa o
     * negócio VINCULADO à reunião). Ausente ou `null`, vale o negócio ativo do
     * contato — o comportamento de sempre.
     */
    leadId?: string | null;
    /** `false` não move o negócio de etapa (a timeline e o gatilho seguem). Ausente = move. */
    moverEtapa?: boolean;
  },
): Promise<void> {
  // Pendência Google é derivada da revisão publicável; não emite evento sem consumer.

  // O gatilho de automação, ANTES de qualquer early-return. Ele não depende de
  // haver negócio aberto: uma regra de "avise a cliente que confirmou" vale
  // igual para quem não tem lead nenhum — e todo o resto desta função é sobre a
  // timeline do lead, que é outra pergunta.
  //
  // Fire-and-forget, como a atividade: falhar em emitir NÃO pode desfazer um
  // compromisso que já está gravado. O consumidor é o motor de regras
  // (`lib/automation/engine.ts`), que casa por `trigger_event`.
  //
  // POR `emit_event`, E NUNCA POR INSERT EM `event_log` (issue #877). O
  // `event_log` não tem policy PERMISSIVA de INSERT para `authenticated` — a
  // `support_write_insert` é RESTRITIVA, só estreita. Pela tela o `supabase`
  // daqui é o cliente da SESSÃO, então o INSERT direto voltava `new row
  // violates row-level security policy` em TODA marcação e confirmação, o
  // compromisso era gravado e nenhuma automação da Agenda rodava. A tool MCP
  // não via o defeito porque chega com service role.
  //
  // `emit_event` é o caminho de evento de domínio do produto: security definer,
  // executável por `authenticated`, e confere que quem chama é membro da
  // organização (`fn_role_at_least`, que também cobre a sessão de suporte).
  // Serve igual aos dois chamadores — o mesmo `registraFalhaDeAtividade` logo
  // abaixo já emite assim. A organização vem do contexto autenticado.
  // O NEGÓCIO do contato LIDO ANTES do emit — é o mesmo que a timeline vai
  // ancorar logo abaixo, e `lead_ids` no corpo do aviso quer exatamente ele.
  // Ler a mesma pergunta duas vezes seria uma pergunta a mais por evento.
  const leadId = args.leadId
    ? args.leadId
    : args.contactId
      ? await leadAtivoDoContato(supabase, ctx, args.contactId)
      : null;

  if (args.gatilho && args.emitirGatilho !== false) {
    // As linhas que o corpo do aviso carrega (#1612): o horário, a situação, o
    // local e o tipo. A linha é LIDA AQUI, depois de gravada, e não repassada
    // pelo chamador — `marcarAgendamento` devolve um recorte de colunas para a
    // resposta HTTP, e confiar nele daria um payload que muda de forma conforme
    // quem chamou. O banco é a fonte, depois da escrita.
    const compromisso = await compromissoParaOAviso(supabase, ctx, args.appointmentId);
    const tipo = compromisso?.event_type_id
      ? await tipoDoCompromisso(supabase, ctx, compromisso.event_type_id)
      : null;
    const leadIds = await leadIdsDoCompromisso(supabase, ctx, args.appointmentId, leadId);

    const { error } = await supabase.rpc("emit_event", {
      p_organization_id: ctx.organization_id,
      p_event_type: args.gatilho,
      p_entity_kind: ENTIDADE_DO_AGENDAMENTO,
      p_entity_id: args.appointmentId,
      p_payload: payloadDoAviso({
        appointmentId: args.appointmentId,
        contactId: args.contactId,
        transicao: args.transicao,
        fuso: args.fusoDoCompromisso,
        nomeDoTipo: args.nomeDoTipo,
        compromisso,
        tipo,
        leadIds,
        // Quem fez ESTA mudança — a mesma régua da coluna `created_by_kind`.
        autor: args.autor ?? autorParaCriacao(ctx.actor),
      }),
      // `request_id` sem o prefixo `rule:` de propósito: ele correlaciona com o
      // audit log e NÃO aciona o anti-loop do motor, que só barra o que uma
      // regra causou.
      p_metadata: { request_id: ctx.requestId },
    });
    if (error) {
      logger.error("[agenda] gatilho de automação não foi emitido", {
        appointment_id: args.appointmentId,
        organization_id: ctx.organization_id,
        gatilho: args.gatilho,
        error: error.message,
      });
    }
  }

  // ⚠️ ANTES do early-return de `!args.atividade`. Confirmar um agendamento
  // pendente é `atividade: null` (nada novo pra timeline — `atividadeDaTransicao`
  // já contou "foi marcado" quando ele nasceu), mas é EXATAMENTE a transição que
  // move o card de "Agendamento solicitado" pra "Agendado". Um early-return
  // antes disto pularia o mirror no caso que mais importa para ele.
  if (leadId && args.moverEtapa !== false) {
    await moverLeadParaEtapaDeAgendamento(supabase, {
      organizationId: ctx.organization_id,
      leadId,
      transicao: args.transicao,
      ...(args.etapaId ? { etapaId: args.etapaId } : {}),
    }).catch((err) => {
      logger.error("[agenda] mirror de estágio falhou", {
        lead_id: leadId,
        organization_id: ctx.organization_id,
        transicao: args.transicao,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  if (!args.atividade) return;

  if (!leadId) {
    if (args.contactId) {
      await registraFalhaDeAtividade(supabase, {
        organizationId: ctx.organization_id,
        // Sem negócio não há âncora; o contato é o que se sabe, e vai no lugar
        // do id para o alerta não sair mudo sobre QUEM ficou sem rastro.
        leadId: args.contactId,
        tipo: args.atividade,
        origem: "agenda (sem negócio aberto para ancorar)",
        erro: undefined,
      });
    }
    return;
  }

  await supabase.from("crm_lead_links").insert({
    organization_id: ctx.organization_id,
    lead_id: leadId,
    target_kind: ALVO_DE_VINCULO_DO_AGENDAMENTO,
    target_id: args.appointmentId,
    link_kind: VINCULO_DE_AGENDAMENTO,
    created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
  });

  await emitLeadActivity(supabase, {
    organizationId: ctx.organization_id,
    leadId,
    contactId: args.contactId,
    type: args.atividade as never,
    sourceModule: "agenda",
    sourceId: args.appointmentId,
    actor: ctx.actor,
    reason: `${args.nomeDoTipo} — ${args.atividade}`,
    payload: args.outcome ? {outcome:args.outcome} : {},
    // ⚠️ `sync` não existe no CHECK de `actor_kind`; `autorParaTimeline` mapeia.
    actorKind: autorParaTimeline(args.autor ?? ctx.actor.type),
  } as never);
}

/**
 * O recorte da linha que o corpo do aviso carrega (#1612) — lido DEPOIS da
  * gravação, com o filtro de organização do resto do handler.
  *
  * Falha não é erro: devolver `null` deixa os campos novos do payload em `null`
  * e o evento SAI MESMO ASSIM. O aviso já existia antes destes campos; perder a
  * emissão inteira por causa de uma coluna seria trocar um payload pobre por
  * nenhum payload.
  */
 async function compromissoParaOAviso(
   supabase: SB,
   ctx: HandlerCtx,
   appointmentId: string,
 ): Promise<RecorteDoCompromisso | null> {
   const { data } = await supabase
     .from("calendar_appointments")
     .select("starts_at, ends_at, status, location_kind, event_type_id")
     .eq("organization_id", ctx.organization_id)
     .eq("id", appointmentId)
     .maybeSingle();
   return (data as RecorteDoCompromisso | null) ?? null;
 }

 /**
  * O TIPO de atendimento — `slug` e `name` de `calendar_event_types`.
  *
  * O `slug` entra agora no payload (#1612): é o identificador estável que
  * renomear não muda (migration do `calendar_event_types`), e é o que um
  * sistema do lado de fora usa para casar "Manutenção" sem depender do nome
  * que alguém digitou. O `event_type_name` continua saindo — é o que as
  * condições de regra existentes leem.
  */
 async function tipoDoCompromisso(
   supabase: SB,
   ctx: HandlerCtx,
   eventTypeId: unknown,
 ): Promise<TipoDoAtendimento | null> {
   if (typeof eventTypeId !== "string" || !eventTypeId) return null;
   const { data } = await supabase
     .from("calendar_event_types")
     .select("slug, name")
     .eq("organization_id", ctx.organization_id)
     .eq("id", eventTypeId)
     .maybeSingle();
   return (data as TipoDoAtendimento | null) ?? null;
 }

 /**
  * Os negócios do compromisso, em `lead_ids` (#1612).
  *
  * Duas fontes, e as duas existem de verdade: os VÍNCULOS já gravados (um
  * compromisso pode estar ligado a mais de um negócio) e o negócio ATIVO do
  * contato, que no nascer do compromisso ainda não tem vínculo — o `crm_lead_links`
  * é escrito logo abaixo, DEPOIS do emit. Sem a segunda fonte,
  * `appointment.created` sairia sempre com a lista vazia, que é o campo mais
  * útil de todos justamente no gatilho mais usado.
  */
 async function leadIdsDoCompromisso(
   supabase: SB,
   ctx: HandlerCtx,
   appointmentId: string,
   leadAtivo: string | null,
 ): Promise<string[]> {
   const { data } = await supabase
     .from("crm_lead_links")
     .select("lead_id")
     .eq("organization_id", ctx.organization_id)
     .eq("target_kind", ALVO_DE_VINCULO_DO_AGENDAMENTO)
     .eq("target_id", appointmentId);

   const vinculados = (Array.isArray(data) ? data : [])
     .map((linha) => (linha as { lead_id?: unknown }).lead_id)
     .filter((id): id is string => typeof id === "string" && !!id);
   const todos = leadAtivo ? [...vinculados, leadAtivo] : vinculados;
   // Sem duplicata: o vínculo e o ativo costumam ser o MESMO negócio, e uma
   // lista com o id duas vezes faz o receptor somar dois sistemas do mesmo lead.
   return todos.filter((id, i) => todos.indexOf(id) === i);
 }

 /** O negócio ativo do contato — pela MESMA régua do resto do produto.
 *
 * `resolveActiveLeadForContact` distingue três desfechos que um `limit(2)` não
 * distingue: roteou, `no_open_lead` e `ambiguous_open_leads`. Os dois últimos
 * NÃO são erro: o agendamento existe e a atividade não nasce, porque não há
 * negócio a que ancorar.
 */
export async function leadAtivoDoContato(
  supabase: SB,
  ctx: HandlerCtx,
  contactId: string,
): Promise<string | null> {
  const [{ data: candidatos }, { data: padrao }] = await Promise.all([
    supabase
      .from("crm_leads")
      .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
      .eq("organization_id", ctx.organization_id)
      .eq("contact_id", contactId),
    supabase
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", ctx.organization_id)
      .eq("is_default", true)
      .eq("is_archived", false)
      .maybeSingle(),
  ]);

  const rota = resolveActiveLeadForContact((candidatos ?? []) as LeadCandidate[], {
    defaultPipelineId: (padrao as { id: string } | null)?.id ?? null,
  });
  return rota.routed ? rota.leadId : null;
}

