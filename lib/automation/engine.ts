import { COLUNAS_DO_CONTATO_SEM_CPF } from "@/lib/contacts/colunas";
import { ORIGEM_DA_PLANILHA } from "@/lib/leads/planilha";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
/**
 * Motor de regras: consome eventos-gatilho do event_log e executa as
 * automation_rules ativas do tenant. Registrado no registry via engine.handler.
 *
 * Anti-loop: eventos com metadata.caused_by_rule OU metadata.request_id
 * prefixado "rule:" não reprocessam (profundidade 1 no v1 — cadeia
 * regra→regra fica pra v2/Task 9, que estampa esse metadata nos eventos que
 * uma ação do motor emite).
 *
 * entity_kind guard: o trigger legado `fn_emit_event_on_lead_change` emite
 * lead.created/lead.stage_changed com entity_kind='lead' (derivado por
 * split_part do event_type), enquanto os handlers desta feature emitem com
 * entity_kind='crm_lead'. Sem este filtro o motor rodaria a regra 2x por
 * mudança de lead (uma vez por linha de event_log duplicada).
 *
 * A exceção de #1528: os quatro gatilhos de encerramento/reabertura/atribuição
 * SÓ existem como linha do trigger, portanto SÓ existem com entity_kind='lead'.
 * Para eles `'lead'` vale como `'crm_lead'` (`entidadeDoEvento`) — sem isso a
 * regra nunca roda, ou roda sem o objeto `lead` no contexto. O `lead.stage_changed`
 * legado continua recusado: é o mesmo fato que o moveLeadHandler já emite com
 * `crm_lead`, e aceitá-lo entregaria o webhook duas vezes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { evaluateConditions, usaFatosDoContato, type Conditions } from "@/lib/automation/conditions";
import { carregarFatosDoContato } from "@/lib/automation/fatos-do-contato";
import { hidratarCamposDoFunil, recortarCamposRestritosDoContexto } from "@/lib/automation/campos-do-render";
import { getAction } from "@/lib/automation/actions";
import { falhaDeExecucaoParaRecibo, resultadosParaRecibo } from "@/lib/automation/resultado-para-recibo";
import { horasDoIntervaloNaConfig } from "@/lib/automation/limite-por-contato";
import type { ActionResultDetail } from "@/lib/automation/types";
import { audit } from "@/lib/audit";
import { regraDoEvento } from "@/lib/automation/gatilho-de-data-do-funil";
import {
  acoesQueFechamLaco,
  ENTIDADE_ESPERADA_POR_GATILHO,
  GATILHOS_DO_TRIGGER_DE_LEAD,
} from "@/lib/schemas/webhooks";
import { logger } from "@/lib/logger";
import { contaEmModoLeitura } from "@/lib/billing/assinatura/modo-leitura";
import {
  limparCacheDoStatusDaOrganizacao,
  statusDaOrganizacaoCacheado,
} from "@/lib/billing/assinatura/status-da-organizacao";
import {
  eventoVelhoDemais,
  falhaDeMensagemDaAutomacao,
  TETO_FALHAS_POR_CONTATO_POR_HORA,
} from "@/lib/automation/protecao-de-laco";
import { lerEscolhaNoEnvio } from "@/lib/agenda/escolha-no-envio";
import { ocultarProvaMetaNaResposta } from "@/lib/leads/prova-meta-lead-submitted";

export const AUTOMATION_CONSUMER_KEY = "automation-rules";

/** A espera de quem não declara motivo próprio (`ActionExecutor.espera`). */
const ESPERA_DA_JANELA = {
  reason: "fora_da_janela_de_envio",
  explicacao:
    "A regra casou e está esperando a janela de envio do número reabrir — nada foi tentado ainda.",
} as const;

const EXPECTED_ENTITY_KIND: Record<string, string> = ENTIDADE_ESPERADA_POR_GATILHO;

/** Os gatilhos que o trigger do banco grava com `entity_kind='lead'` (#1528). */
const GATILHOS_DO_TRIGGER = new Set<string>(GATILHOS_DO_TRIGGER_DE_LEAD);

/**
 * A entidade que a REGRA enxerga — nem sempre a que está gravada na linha.
 *
 * Para os quatro gatilhos do trigger do banco, `'lead'` (o que o `fn_log_event`
 * deriva do `split_part` do event_type) é o MESMO fato que `'crm_lead'`
 * (o que os handlers da feature emitem, e o que `buildContext` sabe hidratar).
 * Só para eles: em qualquer outro evento, o `entity_kind` gravado segue
 * mandando, que é a anti-duplicação de sempre.
 */
function entidadeDoEvento(row: Pick<EventRow, "event_type" | "entity_kind">): string {
  if (row.entity_kind === "lead" && GATILHOS_DO_TRIGGER.has(row.event_type)) return "crm_lead";
  return row.entity_kind;
}

interface RuleRow {
  id: string;
  name: string;
  conditions: Conditions;
  actions: Array<{ type: string; config?: Record<string, unknown> }>;
  trigger_config?: Record<string, unknown> | null;
}

/**
 * QUAL DAS DUAS RÉGUAS DE CONTATO BARROU a regra neste evento (#2974).
 *
 * É o código que vai nas ações `skipped` e no `detail` do evento consumido —
 * dois nomes, um por régua, porque a tela precisa dizer à pessoa qual opção
 * dela está agindo (e qual N ajustar). Um código único para as duas seria mais
 * curto e inútil.
 */
type MotivoDoBloqueio = "uma_vez_por_contato" | "intervalo_por_contato";

/** Hidrata o contexto avaliado pelas condições/ações a partir do entity do evento. */
export async function buildContext(admin: SupabaseClient, row: EventRow): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = { event: row.payload };
  // Admin client bypassa RLS — todo lookup filtra organization_id do evento
  // (doutrina multi-tenant; um FK cross-org corrompido nunca vaza pro contexto).
  const org = row.organization_id;
  // `lead` ≡ `crm_lead` para os gatilhos do trigger do banco (#1528): sem
  // isto, `lead.won`/`lead.lost`/`lead.reopened`/`lead.assigned` chegavam com a
  // entidade que o `fn_log_event` deriva e a regra rodava SEM o objeto `lead`
  // — um webhook de ganho sem o negócio dentro, que é pior que webhook nenhum.
  const entidade = entidadeDoEvento(row);
  if (entidade === "crm_lead") {
    // O id vem da linha (o `fn_log_event` grava `entity_id` = payload.lead_id);
    // o payload é o fallback para fixtures e para o Reenviar.
    const payloadLeadId = typeof row.payload?.lead_id === "string" ? row.payload.lead_id : null;
    const leadId = row.entity_id ?? payloadLeadId;
    const { data: lead } = leadId
      ? await admin
          .from("crm_leads")
          .select("*")
          .eq("id", leadId)
          .eq("organization_id", org)
          .maybeSingle()
      : { data: null };
    if (lead) {
      context.lead = ocultarProvaMetaNaResposta(lead as Record<string, unknown>);
      let tagsDoContato: unknown = null;
      if (lead.contact_id) {
        const { data: contact } = await admin
          .from("contacts")
          .select(COLUNAS_DO_CONTATO_SEM_CPF)
          .eq("id", lead.contact_id)
          .eq("organization_id", org)
          .maybeSingle();
        if (contact) {
          context.contact = contact;
          tagsDoContato = (contact as { tags?: unknown }).tags;
        }
      }
      // Etiquetas EFETIVAS (migration 1180, parte 1 da unificação no contato):
      // `lead.tags` do contexto é a soma das do contato e das do negócio,
      // normalizada — condição e template enxergam as duas caixas. Só leitura:
      // a ação add_tag grava pela função do banco, nunca a partir desta lista.
      // `tags_do_negocio` guarda a coluna crua: é dela que a transferência de
      // funil (`create_or_move_lead`) copia, para não gravar as do contato no
      // card novo. Fora da projeção do webhook (LEAD_PUBLIC_FIELDS).
      const tagsCruas = Array.isArray((lead as { tags?: unknown }).tags) ? ((lead as { tags: string[] }).tags) : [];
      (context.lead as Record<string, unknown>).tags_do_negocio = tagsCruas;
      (context.lead as Record<string, unknown>).tags = etiquetasEfetivas(
        Array.isArray(tagsDoContato) ? (tagsDoContato as string[]) : null,
        tagsCruas,
      );
      // O rótulo das opções (#3605): o card guarda `paris-franca`, e é a
      // DEFINIÇÃO do funil que diz o que o cliente deve ler. Vai no contexto
      // porque quem renderiza (`lib/automation/template.ts`) é função pura — e
      // porque o mesmo contexto serve às condições e às ações.
      await hidratarCamposDoFunil(context, admin, org);
    }
  } else if (row.entity_kind === "contact" && row.entity_id) {
    const { data: contact } = await admin
      .from("contacts")
      .select(COLUNAS_DO_CONTATO_SEM_CPF)
      .eq("id", row.entity_id)
      .eq("organization_id", org)
      .maybeSingle();
    if (contact) context.contact = contact;
  } else if (row.entity_kind === "calendar_appointment" && row.entity_id) {
    const { data: appointment } = await admin
      .from("calendar_appointments")
      .select("*")
      .eq("id", row.entity_id)
      .eq("organization_id", org)
      .maybeSingle();
    if (appointment) {
      context.appointment = appointment;
      // O contato sai do COMPROMISSO, não do payload: quem escreve a regra vai
      // querer `contact.name` no texto da mensagem, e a linha do banco é a
      // versão de agora — o payload é a de quando o evento nasceu.
      if (appointment.contact_id) {
        const { data: contact } = await admin
          .from("contacts")
          .select(COLUNAS_DO_CONTATO_SEM_CPF)
          .eq("id", appointment.contact_id)
          .eq("organization_id", org)
          .maybeSingle();
        if (contact) context.contact = contact;
      }
    }
  } else if (row.entity_kind === "message" && row.entity_id) {
    const contactId = row.payload.contact_id as string | undefined;
    if (contactId) {
      const { data: contact } = await admin
        .from("contacts")
        .select(COLUNAS_DO_CONTATO_SEM_CPF)
        .eq("id", contactId)
        .eq("organization_id", org)
        .maybeSingle();
      if (contact) context.contact = contact;
    }
  }
  // 1015: campo não público nunca vira variável de automação (o caminho do negócio já passou por
  // aqui em `hidratarCamposDoFunil`; o recorte é idempotente).
  await recortarCamposRestritosDoContexto(context, admin, org);
  return context;
}

/**
 * A linha é uma ESPERA (nada tentado, o evento volta na hora marcada)?
 *
 * `adiado` tem dois sentidos na tabela: a espera, que `registrarAdiamento` grava
 * com `retry_at`, e o desfecho de quem deixou mensagem na FILA do canal, que tem
 * `message_id` e é definitivo. Só a primeira pode ser atualizada ou convertida:
 * reescrever a segunda apagaria a prova de envio que o intervalo por contato lê
 * (`adiadoComMensagemNaFila`).
 */
function ehLinhaDeEspera(acoes: unknown): boolean {
  if (!Array.isArray(acoes) || adiadoComMensagemNaFila(acoes)) return false;
  const primeira = acoes[0] as { status?: unknown; detail?: { retry_at?: unknown } | null } | undefined;
  return primeira?.status === "postponed" && typeof primeira.detail?.retry_at === "string";
}

/**
 * Registra UMA espera por regra, evento e motivo — a única evidência de que a
 * regra casou e está esperando (oficial #5099).
 *
 * O `created_at` da primeira linha mostra desde quando a regra espera; `retry_at`
 * e `last_seen_at` acompanham cada volta. O claim do event_log serializa as
 * passagens do motor pelo mesmo evento. Esperas repetidas gravadas por versão
 * anterior: vale a mais antiga (as outras saem em `gravarDesfechoNoEvento`).
 *
 * O motivo vem de quem adiou (`ActionExecutor.espera`), não do motor.
 *
 * Fire-and-forget quanto a erro: perder o registro não pode impedir o
 * adiamento, que é o que protege o número.
 */
async function registrarAdiamento(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  actionType: string,
  retryAt: string,
  puladasPelaAgenda: Map<string, string | null>,
  motivoDaEspera: { reason: string; explicacao: string },
): Promise<void> {
  let busca = admin
    .from("automation_rule_runs")
    .select("id, actions_result")
    .eq("organization_id", row.organization_id)
    .eq("rule_id", rule.id)
    .eq("event_id", row.id)
    .eq("status", "adiado")
    .eq("actions_result->0->detail->>reason", motivoDaEspera.reason);
  if (row.created_at) busca = busca.gte("created_at", row.created_at);
  const { data: linhas, error: erroDaBusca } = await busca.order("created_at", { ascending: true });
  const espera = (
    (linhas ?? []) as Array<{
      id: string;
      actions_result: Array<{ detail?: { pular_por_agenda?: Record<string, string | null> } }>;
    }>
  ).find((linha) => ehLinhaDeEspera(linha.actions_result));
  // Uma volta pode não ver mais o compromisso que decidiu um pulo. A primeira
  // decisão de cada regra segue valendo, junto com os pulos recém-observados.
  const pulos = {
    ...Object.fromEntries(puladasPelaAgenda),
    ...espera?.actions_result[0]?.detail?.pular_por_agenda,
  };
  const campos = {
    // #5278: o batimento — a lista ordena por `last_seen_at`.
    last_seen_at: new Date().toISOString(),
    actions_result: [
      {
        type: actionType,
        status: "postponed",
        detail: {
          reason: motivoDaEspera.reason,
          retry_at: retryAt,
          explicacao: motivoDaEspera.explicacao,
          ...(Object.keys(pulos).length ? { pular_por_agenda: pulos } : {}),
        },
      },
    ],
  };
  const error =
    erroDaBusca ??
    (espera
      ? await admin
          .from("automation_rule_runs")
          .update(campos)
          .eq("organization_id", row.organization_id)
          .eq("id", espera.id)
      : await admin.from("automation_rule_runs").insert({
          organization_id: row.organization_id,
          rule_id: rule.id,
          event_id: row.id,
          status: "adiado",
          ...campos,
        })
    ).error;
  if (error) {
    logger.error("[automation.engine] não foi possível registrar o adiamento", {
      rule_id: rule.id,
      organization_id: row.organization_id,
      error: error.message,
    });
  }
}

/**
 * O DESFECHO SUBSTITUI A ESPERA NA MESMA LINHA (oficial #6184).
 *
 * Converte a espera mais antiga do par (regra, evento) no desfecho: `created_at`
 * fica (desde quando a regra espera) e o `retry_at` sai junto com o recibo dela.
 * A busca não exige o motivo: janela de envio e turno em curso são, aqui, a
 * mesma espera; as linhas de espera que sobrarem do par são descartadas. Sem
 * espera pendente, INSERT simples.
 *
 * O desfecho nunca se cala: se a busca ou a conversão falhar, ele entra em linha
 * nova — é ela que barra a segunda passagem do contato (#2974).
 */
async function gravarDesfechoNoEvento(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  desfecho: {
    status: ReturnType<typeof statusDoRun>;
    actions_result: ActionResultDetail[];
    contact_id: string | null;
  },
): Promise<{ id: string | null; error: string | null }> {
  let busca = admin
    .from("automation_rule_runs")
    .select("id, actions_result")
    .eq("organization_id", row.organization_id)
    .eq("rule_id", rule.id)
    .eq("event_id", row.id)
    .eq("status", "adiado");
  if (row.created_at) busca = busca.gte("created_at", row.created_at);
  const { data: linhas, error: erroDaBusca } = await busca.order("created_at", { ascending: true });
  if (erroDaBusca) {
    logger.warn(
      "[automation.engine] não foi possível procurar a espera pendente — o desfecho é gravado em linha nova",
      { rule_id: rule.id, organization_id: row.organization_id, error: erroDaBusca.message },
    );
  }
  const [espera, ...sobras] = ((linhas ?? []) as Array<{ id: string; actions_result: unknown }>).filter((linha) =>
    ehLinhaDeEspera(linha.actions_result),
  );
  // `last_seen_at` é QUANDO o desfecho aconteceu: na linha convertida, só ele
  // sabe disso, e é por ele que o intervalo por contato mede a janela.
  const campos = {
    status: desfecho.status,
    actions_result: desfecho.actions_result,
    contact_id: desfecho.contact_id,
    last_seen_at: new Date().toISOString(),
  };

  if (espera) {
    const { error } = await admin
      .from("automation_rule_runs")
      .update(campos)
      .eq("organization_id", row.organization_id)
      .eq("id", espera.id);
    if (!error) {
      if (sobras.length) {
        const { error: erroDasSobras } = await admin
          .from("automation_rule_runs")
          .delete()
          .eq("organization_id", row.organization_id)
          .in("id", sobras.map((linha) => linha.id));
        if (erroDasSobras) {
          logger.error("[automation.engine] não foi possível descartar a espera duplicada", {
            rule_id: rule.id,
            organization_id: row.organization_id,
            error: erroDasSobras.message,
          });
        }
      }
      return { id: espera.id, error: null };
    }
    logger.error("[automation.engine] não foi possível converter a espera no desfecho — vai em linha nova", {
      rule_id: rule.id,
      organization_id: row.organization_id,
      error: error.message,
    });
  }

  const { data, error } = await admin
    .from("automation_rule_runs")
    .insert({ organization_id: row.organization_id, rule_id: rule.id, event_id: row.id, ...campos })
    .select("id")
    .maybeSingle();
  return { id: (data as { id?: string } | null)?.id ?? null, error: error?.message ?? null };
}

// O cache do status da organização (30s) mora em status-da-organizacao.ts, compartilhado com o follow-up (M1).
export { statusDaOrganizacaoCacheado, limparCacheDoStatusDaOrganizacao };
/**
 * AS DECISÕES DE PULAR CONGELADAS NAS ESPERAS DESTE EVENTO.
 *
 * Quando uma regra adia o evento, a vizinha `nao_enviar` só executa na volta —
 * e aí o compromisso pode ter passado (ou sido concluído), a agenda diz "sem
 * compromisso" e ela ENVIARIA. Por isso a decisão de pular é tomada na
 * pré-checagem e gravada na linha de espera (`pular_por_agenda`); na volta ela
 * vale sem reler a agenda. Regra → `appointment_id` do compromisso que decidiu.
 *
 * Se uma gravação falhou (`registrarAdiamento` não lança), as decisões já
 * registradas ainda valem; para a regra sem marca, a agenda é reavaliada na volta.
 */
async function pulosCongeladosNoEvento(
  admin: SupabaseClient,
  row: EventRow,
): Promise<{ pulos: Map<string, string | null> } | { error: string }> {
  let query = admin
    .from("automation_rule_runs")
    .select("actions_result")
    .eq("organization_id", row.organization_id)
    .eq("event_id", row.id)
    .eq("status", "adiado");
  // Nenhum run é mais velho que o evento; o limite deixa o índice por (org, created_at) trabalhar.
  if (row.created_at) query = query.gte("created_at", row.created_at);
  const { data, error } = await query;
  if (error) return { error: error.message };
  const pulos = new Map<string, string | null>();
  for (const run of (data ?? []) as Array<{ actions_result: Array<{ detail?: { pular_por_agenda?: unknown } }> | null }>) {
    const marca = run.actions_result?.[0]?.detail?.pular_por_agenda;
    if (!marca || typeof marca !== "object") continue;
    for (const [regra, compromisso] of Object.entries(marca)) {
      pulos.set(regra, typeof compromisso === "string" ? compromisso : null);
    }
  }
  return { pulos };
}

/** A regra tem um passo que escolheu "não enviar" quando há compromisso (#3813). */
function regraPulaPelaAgenda(rule: RuleRow): boolean {
  return (rule.actions ?? []).some((action) => lerEscolhaNoEnvio(action.config) === "nao_enviar");
}

/** O contato do evento, quando ele existe — direto ou via conversa. */
async function contatoDoEvento(
  admin: SupabaseClient,
  row: EventRow,
): Promise<string | null> {
  const direto = typeof row.payload.contact_id === "string" ? row.payload.contact_id : null;
  if (direto) return direto;
  const conversa =
    typeof row.payload.conversation_id === "string" ? row.payload.conversation_id : null;
  if (!conversa) return null;
  const { data } = await admin
    .from("conversations")
    .select("contact_id")
    .eq("id", conversa)
    .eq("organization_id", row.organization_id)
    .maybeSingle();
  return (data as { contact_id?: string } | null)?.contact_id ?? null;
}

/**
 * A REGRA PEDIU "NO MÁXIMO UMA VEZ POR CONTATO"? (#2974)
 *
 * Chave do `trigger_config`, booleana (o schema da API recusa o resto). Ausente
 * ou `false` = o comportamento de sempre — a regra roda em todo evento que casa
 * —, e é isso que faz esta entrega não mexer com quem não ligou a opção.
 */
export function regraRodaUmaVezPorContato(rule: Pick<RuleRow, "trigger_config">): boolean {
  return rule.trigger_config?.uma_vez_por_contato === true;
}

/**
 * O INTERVALO MÍNIMO POR CONTATO (#2974, fatia 2).
 *
 * `repetir_apos_horas` — inteiro de 1 a 720 (30 dias). Ausente, `null` ou valor
 * torto = SEM intervalo, e aí vale o que já existia (a regra roda em todo evento
 * que casa, ou uma vez por contato se aquele booleano estiver ligado).
 *
 * A leitura mora em `lib/automation/limite-por-contato.ts` porque a TELA lê a
 * mesma chave: duas leituras divergem no primeiro conserto que só um lado
 * recebe.
 *
 * ⚠️ QUANDO AS DUAS VIÊM, O INTERVALO VENCE (ver `barreiraPorContato`). A tela
 * não deixa configurar as duas — o campo do intervalo desabilita com "uma vez
 * por contato" ligado —, mas a API aceita `trigger_config` cru, e uma regra que
 * diga as duas coisas precisa de UMA resposta. A do intervalo é a mais
 * específica ("não repetir por N horas") e é a que continua fazendo sentido
 * depois da janela; o desfecho registra `intervalo_por_contato`, que é como a
 * aba Atividade mostra qual régua barrou.
 */
export function intervaloPorContatoHoras(
  rule: Pick<RuleRow, "trigger_config">,
): number | null {
  return horasDoIntervaloNaConfig(rule.trigger_config);
}

/**
 * O contato hidratado no CONTEXTO — o do lead do evento, do compromisso, do
 * aniversário.
 *
 * É o segundo caminho, e existe porque `contatoDoEvento` só olha o payload
 * (`contact_id`/`conversation_id`): um `lead.created` traz o contato PELO LEAD,
 * e sem este fallback a opção seria silenciosamente inútil justamente no
 * gatilho de contato novo, que é o caso da issue.
 */
function contatoDoContexto(context: Record<string, unknown>): string | null {
  const id = (context.contact as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : null;
}

/**
 * O ESTADO PERSISTIDO: esta regra já tem execução registrada para este contato?
 *
 * A pergunta vai ao BANCO, nunca a uma memória do processo — é o que faz a
 * decisão sobreviver a reinício do worker (e a decisão de um evento alcançar o
 * próximo, que chega numa execução nova). Qualquer linha da regra com este
 * `contact_id` conta: a opção é "no máximo UMA VEZ", não "até conseguir".
 * Quem quer "de novo depois de um tempo" usa o INTERVALO
 * (`repetir_apos_horas`), que é a segunda fatia da issue e tem régua própria
 * (`regraRodouNasUltimasHoras`).
 *
 * FAIL-OPEN na leitura: se a consulta falhar, a regra roda como sempre rodou.
 * Negar por erro de leitura esconderia automação legítima sem deixar rastro do
 * porquê; o erro sai no log.
 *
 * Ela é o CAMINHO RÁPIDO, não o árbitro da corrida: o caso comum é o contato que
 * JÁ executou, e aí a regra morre aqui, sem tocar no banco de novo. Quem decide a
 * corrida entre dois drenos simultâneos é a RESERVA
 * (`reservarExecucaoPorContato`), tomada depois das condições e antes de
 * executar — consultar e depois executar são dois passos, e entre eles cabia
 * outro dreno.
 */
async function regraJaRodouParaOCntato(
  admin: SupabaseClient,
  organizationId: string,
  ruleId: string,
  contactId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("automation_rule_runs")
    // `limit(1)` + lista, NUNCA `maybeSingle()`: um contato pode ter VÁRIAS
    // linhas desta regra (cada mensagem dele que casou deixa uma, inclusive a
    // da própria decisão de bloqueio), e o `maybeSingle` do PostgREST responde
    // ERRO quando há mais de uma — erro que, no fail-open, voltaria a rodar a
    // regra que deveria estar bloqueada.
    .select("id")
    .eq("organization_id", organizationId)
    .eq("rule_id", ruleId)
    .eq("contact_id", contactId)
    .limit(1);
  if (error) {
    logger.warn(
      "[automation.engine] não foi possível conferir o limite por contato — a regra segue (fail-open)",
      { rule_id: ruleId, organization_id: organizationId, error: error.message },
    );
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

/**
 * O INTERVALO MÍNIMO: esta regra já rodou para este contato nas últimas N horas?
 *
 * Mesma doutrina da pergunta de uma-vez — o BANCO é a memória, nunca o processo
 * —, com uma diferença que decide a fatia inteira: a janela é MÓVEL, e a linha
 * que a move é só a de uma execução que DE FATO aconteceu.
 *
 * ═══ Por que `status in (success, partial)` e não "qualquer linha" ═══
 *
 * O bloqueio por limite também grava linha (`failed`, todas as ações `skipped`).
 * Se ela contasse, cada tentativa barrada ROLARIA a janela para frente: o
 * contato que volta ao anúncio toda hora — exatamente o caso da issue — nunca
 * mais receberia nada, e "não repetir por 24 h" viraria "uma vez para sempre"
 * por um caminho que ninguém vê na tela. É a mesma armadilha que faz um
 * `while` com `continue` não terminar.
 *
 * `adiado` conta SÓ quando é mensagem ENFILEIRADA: a ação saiu como `postponed` com
 * `detail.message_id` (`desfecho-do-envio.ts`) — a mensagem existe e vai sair quando o canal
 * aceitar, então o contato JÁ foi alcançado. O adiamento da janela de envio/agenda
 * (`registrarAdiamento`) NÃO conta: nada foi tentado e o PRÓPRIO evento volta (`retry_at`) —
 * contá-lo barraria a retomada dele mesmo. Esse adiamento não leva `message_id`, e é por aí que
 * os dois se separam.
 *
 * `failed` de verdade (todas as ações tentaram e falharam) não conta pelo mesmo
 * espírito: nada saiu, e a próxima entrada do contato pode tentar de novo.
 *
 * FAIL-OPEN na leitura, como a de uma-vez: erro de consulta não cala automação,
 * e o log diz que foi isso.
 */
/** A execução `adiado` deixou mensagem na FILA (ação `postponed` com `detail.message_id`)? */
export function adiadoComMensagemNaFila(acoes: unknown): boolean {
  if (!Array.isArray(acoes)) return false;
  return acoes.some((a) => {
    const acao = a as { status?: unknown; detail?: { message_id?: unknown } | null } | null;
    return acao?.status === "postponed" && typeof acao.detail?.message_id === "string" && acao.detail.message_id !== "";
  });
}

async function regraRodouNasUltimasHoras(
  admin: SupabaseClient,
  organizationId: string,
  ruleId: string,
  contactId: string,
  horas: number,
): Promise<boolean> {
  const desde = new Date(Date.now() - horas * 60 * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from("automation_rule_runs")
    // `limit(1)` + lista pelo mesmo motivo da consulta de uma-vez: o
    // `maybeSingle` do PostgREST responde ERRO quando há mais de uma linha, e
    // no fail-open isso devolveria "não rodou" para o caso que ele existe para
    // barrar.
    .select("id")
    .eq("organization_id", organizationId)
    .eq("rule_id", ruleId)
    .eq("contact_id", contactId)
    .in("status", ["success", "partial"])
    // `last_seen_at`, e não `created_at`: na linha convertida de uma espera, o
    // `created_at` é o começo da espera, e a janela terminaria antes da hora.
    .gte("last_seen_at", desde)
    .limit(1);
  if (!error && Array.isArray(data) && data.length > 0) return true;
  // A mensagem enfileirada (`adiado` com `message_id`) também alcançou o contato.
  const { data: adiados, error: erroAdiados } = error
    ? { data: null, error }
    : await admin
        .from("automation_rule_runs")
        .select("actions_result")
        .eq("organization_id", organizationId)
        .eq("rule_id", ruleId)
        .eq("contact_id", contactId)
        .eq("status", "adiado")
        .gte("last_seen_at", desde)
        .limit(50);
  if (!erroAdiados && Array.isArray(adiados) && adiados.some((r) => adiadoComMensagemNaFila(r.actions_result))) {
    return true;
  }
  if (erroAdiados && !error) {
    logger.warn(
      "[automation.engine] não foi possível conferir o intervalo por contato — a regra segue (fail-open)",
      { rule_id: ruleId, organization_id: organizationId, error: erroAdiados.message },
    );
    return false;
  }
  if (error) {
    logger.warn(
      "[automation.engine] não foi possível conferir o intervalo por contato — a regra segue (fail-open)",
      { rule_id: ruleId, organization_id: organizationId, error: error.message },
    );
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

/**
 * A RESERVA NO BANCO — a chave (regra, contato) tomada ANTES de executar (#2974).
 *
 * A leitura acima é o CAMINHO RÁPIDO, e não o árbitro: ela responde "esta regra
 * já rodou para este contato?" sobre o estado que EXISTE, e o caso comum (o
 * contato que já executou) morre ali, sem chegar aqui. O que ela não faz é
 * RESERVAR: consultar e depois executar são dois passos, e entre eles cabe
 * outro dreno. O laço do worker e o cron drenam o `event_log` em paralelo e,
 * numa instalação sem worker, o dreno roda dentro da própria requisição de
 * captação — dois `lead.created` do MESMO contato (o "reenviou porque demorou"
 * da issue) chegam aos dois drenos ao mesmo tempo, os dois leem "nunca rodou",
 * os dois executam, e a sequência sai duas vezes.
 *
 * Aqui a decisão é ATÔMICA: `insert ... on conflict do nothing` sobre a chave
 * única `(organization_id, rule_id, contact_id)` — que é o que
 * `.upsert(…, { ignoreDuplicates: true })` manda no fio (`on_conflict=` +
 * `resolution=ignore-duplicates`). Quem consegue o insert
 * executa; quem não consegue não executa e só registra o bloqueio. Não há
 * janela entre decidir e executar, porque a decisão É a escrita.
 *
 * FAIL-OPEN no erro que NÃO é a chave tomada (banco fora do ar, por exemplo):
 * negar por erro de escrita esconderia automação legítima sem deixar rastro do
 * porquê — a mesma doutrina da leitura acima, e o log diz que foi isso. A chave
 * já tomada NÃO é erro: com `ignoreDuplicates` o PostgREST responde 201 com
 * lista vazia, e é por aí que "não reservei" chega.
 */
async function reservarExecucaoPorContato(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  contactId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("automation_rule_contact_claims")
    .upsert(
      {
        organization_id: row.organization_id,
        rule_id: rule.id,
        contact_id: contactId,
        event_id: row.id,
      },
      { onConflict: "organization_id,rule_id,contact_id", ignoreDuplicates: true },
    )
    .select("id")
    .maybeSingle();
  if (error) {
    logger.warn(
      "[automation.engine] não foi possível reservar a execução única do contato — a regra segue (fail-open)",
      { rule_id: rule.id, organization_id: row.organization_id, error: error.message },
    );
    return true;
  }
  // Lista vazia = a chave já era de outro dreno (foi `on conflict do nothing`),
  // e o `maybeSingle` traduz isso em `data` nulo. Ninguém executa duas vezes.
  return data !== null;
}

/** A janela fixa do intervalo: `floor(epoch / N horas)` — a chave que a reserva toma. */
export function janelaDoIntervalo(agoraMs: number, horas: number): number {
  return Math.floor(agoraMs / (horas * 60 * 60 * 1000));
}

/**
 * A RESERVA DO INTERVALO (migration 1059): a chave (regra, contato, janela) tomada ANTES de executar.
 * Fecha a corrida que a leitura das últimas N horas deixa aberta — dois drenos do mesmo contato ao
 * mesmo tempo, os dois leem "não rodou". A leitura continua sendo a régua (janela MÓVEL); a reserva
 * é só a barreira atômica, na janela FIXA. Dois eventos na fronteira de duas janelas fixas ainda
 * podem passar pela reserva, mas o segundo esbarra na leitura se o primeiro já tiver gravado.
 * `on conflict do nothing` (23505 sem erro): lista vazia = outro dreno levou. FAIL-OPEN no erro.
 */
async function reservarJanelaDoIntervalo(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  contactId: string,
  horas: number,
): Promise<boolean> {
  const { data, error } = await admin
    .from("automation_rule_contact_window_claims")
    .upsert(
      {
        organization_id: row.organization_id,
        rule_id: rule.id,
        contact_id: contactId,
        janela: janelaDoIntervalo(Date.now(), horas),
        event_id: row.id,
      },
      { onConflict: "organization_id,rule_id,contact_id,janela", ignoreDuplicates: true },
    )
    .select("id")
    .maybeSingle();
  if (error) {
    logger.warn(
      "[automation.engine] não foi possível reservar a janela do intervalo do contato — a regra segue (fail-open)",
      { rule_id: rule.id, organization_id: row.organization_id, error: error.message },
    );
    return true;
  }
  if (data !== null) return true;
  // Conflito. Se a linha reservada é DESTE MESMO evento (a execução reservou e o evento voltou por
  // retry/erro), ele não é "outro dreno": barrá-lo faria a regra esperar a janela virar sem nunca ter
  // saído nada. `event_id` é `on delete set null`: linha de evento apagado nunca casa, e barra.
  const { data: dona, error: erroDaDona } = await admin
    .from("automation_rule_contact_window_claims")
    .select("event_id")
    .eq("organization_id", row.organization_id)
    .eq("rule_id", rule.id)
    .eq("contact_id", contactId)
    .eq("janela", janelaDoIntervalo(Date.now(), horas))
    .maybeSingle();
  if (erroDaDona) {
    logger.warn(
      "[automation.engine] não foi possível conferir de quem é a reserva da janela — a regra segue (fail-open)",
      { rule_id: rule.id, organization_id: row.organization_id, error: erroDaDona.message },
    );
    return true;
  }
  return (dona as { event_id?: string | null } | null)?.event_id === row.id;
}

/**
 * A DECISÃO DE NÃO RODAR, gravada com a razão (#2974).
 *
 * Duas réguas podem decidir isto — "no máximo uma vez por contato" e "não
 * repetir por N horas" —, e `motivo` é qual delas: vai nas ações (`skipped`) e
 * no agregador, que é o que a tela lê para dizer POR QUE a regra não rodou.
 * Inventar um código só para as duas ("limite_por_contato") perderia a única
 * informação de que quem montou a regra precisa para ajustar o N.
 *
 * Mesmo desenho de `registrarAdiamento`: um run que registra o que aconteceu em
 * vez de o evento sumir sem deixar linha. Aqui nada foi tentado e nada vai
 * chegar — por isso as ações saem como `skipped` com `error:
 * uma_vez_por_contato`, e o agregador (`statusDoRun`, o MESMO do run normal)
 * fecha o estado como `failed`: a doutrina do motor é que `skipped` conta junto
 * de `failed`, porque as duas significam "não saiu, e a fila não resolve
 * sozinha". Sem esta linha, "não apareceu nada na Atividade" e "a regra não
 * rodou" voltariam a ser a mesma tela — o defeito que originou o `adiado`
 * (migration 0175).
 *
 * Não mexe em `run_count`/`last_run_at`: a regra NÃO rodou, e o contador
 * informativo não pode dizer que sim.
 */
async function registrarBloqueioPorLimite(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  contactId: string,
  motivo: MotivoDoBloqueio,
): Promise<void> {
  const results: ActionResultDetail[] = (rule.actions ?? []).map((action) => ({
    type: action.type,
    status: "skipped" as const,
    error: motivo,
  }));
  // O bloqueio também FECHA a espera pendente do par (oficial #6184).
  const { error } = await gravarDesfechoNoEvento(admin, row, rule, {
    status: statusDoRun(results),
    actions_result: resultadosParaRecibo(results),
    contact_id: contactId,
  });
  if (error) {
    logger.error("[automation.engine] não foi possível registrar o bloqueio por contato", {
      rule_id: rule.id,
      organization_id: row.organization_id,
      error,
    });
  }
}

/**
 * O estado do run a partir do desfecho de cada ação.
 *
 * Esta função é a única fonte da regra: o run normal e o registro da decisão de
 * bloqueio por contato passam os dois por ela. A doutrina inteira está no
 * comentário do call site, em `runAutomationForEvent`.
 */
export function statusDoRun(
  results: readonly ActionResultDetail[],
): "success" | "partial" | "failed" | "adiado" {
  const naoEnviadas = results.filter((r) => r.status === "failed" || r.status === "skipped").length;
  const adiados = results.filter((r) => r.status === "postponed").length;
  return naoEnviadas > 0
    ? naoEnviadas === results.length
      ? "failed"
      : "partial"
    : adiados > 0
      ? "adiado"
      : "success";
}

/**
 * Verdadeiro quando o evento é de um contato pessoal (spec 21, caminho 8).
 *
 * Fail-open de propósito: sem conseguir resolver o contato, a regra segue o
 * caminho de sempre — calar por falta de leitura esconderia automação legítima
 * sem deixar rastro do porquê.
 */
async function eventoEhDeContatoPessoal(
  admin: SupabaseClient,
  row: EventRow,
): Promise<boolean> {
  try {
    const contatoId = await contatoDoEvento(admin, row);
    if (!contatoId) return false;
    const { data } = await admin
      .from("contacts")
      .select("is_personal")
      .eq("id", contatoId)
      .eq("organization_id", row.organization_id)
      .maybeSingle();
    return (data as { is_personal?: boolean } | null)?.is_personal === true;
  } catch {
    return false;
  }
}

/**
 * O desfecho gravado no evento consumido quando a LEITURA barrou por contato.
 *
 * Um evento pode casar várias regras, e cada uma pode ser barrada por uma régua
 * diferente. O `detail` é um só: quando o intervalo está entre os motivos, ele
 * é o que sai — é a régua mais estreita, e é a que diz quando a regra volta a
 * valer. As linhas de bloqueio (a aba Atividade) continuam dizendo, regra por
 * regra, qual foi a de cada uma.
 */
function detailDoBloqueio(motivos: readonly MotivoDoBloqueio[]): string {
  if (!motivos.length) return "no_match";
  return motivos.includes("intervalo_por_contato") ? "intervalo_por_contato" : "uma_vez_por_contato";
}

export async function runAutomationForEvent(
  admin: SupabaseClient,
  row: EventRow,
): Promise<HandlerResult> {
  const serviceBoundaries = new Map<string, Promise<ServiceBoundary>>();
  const requestId = row.metadata?.request_id;
  const causedByRule =
    Boolean(row.metadata?.caused_by_rule) || (typeof requestId === "string" && requestId.startsWith("rule:"));
  if (causedByRule) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "caused_by_rule" };
  }
  // O que uma AUTOMAÇÃO (0986, motor dos follow-ups) fez também não dispara
  // regra: as duas famílias convivem, e regra reagindo a automação reagindo a
  // regra é o laço que o anti-loop existe para impedir.
  if (
    Boolean(row.metadata?.caused_by_automation) ||
    (typeof requestId === "string" && requestId.startsWith("automacao:"))
  ) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "caused_by_automation" };
  }

  // Etiqueta que veio de PLANILHA importada não dispara regra. Desde a parte 2a
  // da unificação das etiquetas no contato, a etiqueta da planilha vai para o
  // contato e sai como `contact.tag_added` com `via` da planilha — um evento
  // que a importação nunca emitia. (O `lead.created` da planilha segue como
  // sempre foi neste motor.)
  if (
    (row.event_type === "contact.tag_added" || row.event_type === "lead.tag_added") &&
    row.metadata?.via === ORIGEM_DA_PLANILHA
  ) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "via_planilha" };
  }

  const expectedKind = EXPECTED_ENTITY_KIND[row.event_type];
  if (expectedKind && entidadeDoEvento(row) !== expectedKind) {

    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "entity_kind_mismatch" };
  }

  // D-114: evento velho (backlog reprocessado) e falha da mensagem da própria
  // automação não disparam regra. Antes de qualquer consulta: custo zero.
  if (eventoVelhoDemais(row.event_type, row.created_at)) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "evento_antigo" };
  }
  if (falhaDeMensagemDaAutomacao(row.event_type, row.payload)) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "falha_de_mensagem_da_automacao" };
  }
  // Disjuntor: o mesmo contato não passa de N falhas processadas por hora, de
  // onde quer que venham. Pega o laço que a checagem de origem não reconhece.
  if (row.event_type === "message.failed" && typeof row.payload?.contact_id === "string") {
    const { count } = await admin
      .from("event_log")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", row.organization_id)
      .eq("event_type", "message.failed")
      .eq("payload->>contact_id", row.payload.contact_id)
      .gte("created_at", new Date(Date.now() - 60 * 60 * 1000).toISOString());
    if ((count ?? 0) > TETO_FALHAS_POR_CONTATO_POR_HORA) {
      logger.warn("[automation.engine] teto de falhas por contato atingido, laço de message.failed?", {
        organization_id: row.organization_id,
        contact_id: row.payload.contact_id,
      });
      return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "teto_de_falhas_por_contato" };
    }
  }
  // Contato pessoal (spec 21, caminho 8): evento de pessoal não casa com regra
  // nenhuma — nem webhook externo sai por ele.
  if (await eventoEhDeContatoPessoal(admin, row)) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "contato_pessoal" };
  }

  const { data: rules, error } = await admin
    .from("automation_rules")
    .select("id, name, conditions, actions, trigger_config")
    .eq("organization_id", row.organization_id)
    .eq("trigger_event", row.event_type)
    .eq("is_active", true)
    .order("created_at", { ascending: true });
  if (error) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "error", detail: error.message };
  }
  const todas = (rules ?? []) as unknown as RuleRow[];
  if (!todas.length) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok", detail: "no_rules" };
  }

  // D-091: organização suspensa (ou arquivada) não dispara automação. Checado só DEPOIS do
  // "no_rules" (zero custo quando não há regra) e com cache curto por organização: uma leitura por
  // organização a cada 30s, não por evento. Falha de leitura NÃO para a automação (mesma doutrina de
  // `contaEmModoLeitura`), mas grita no log. Isso é ACEITO aqui (B3): automação não gasta IA do
  // motor, e o gasto de IA é quem falha fechado.
  const statusDaOrg = await statusDaOrganizacaoCacheado(admin, row.organization_id);
  if (statusDaOrg !== null && statusDaOrg !== "active") {
    logger.info("[automation.engine] organização não está ativa (D-091): evento consumido sem executar", {
      organization_id: row.organization_id,
      status: statusDaOrg,
    });
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok", detail: "organizacao_inativa" };
  }

  // ═══ EVENTO DIRIGIDO: A REGRA QUE O RELÓGIO APONTOU ═══
  //
  // O gatilho de data do funil (`lead.date_field_due`) não nasce de uma ação de
  // ninguém: quem o emite é a varredura `cron/lead-date-field-due`, e ela sabe
  // PARA QUAL REGRA — o payload traz `rule_id`. Sem este recorte, duas regras do
  // mesmo gatilho com `dias` diferentes (240 dias antes do casamento e 60
  // depois dele) rodariam as duas no mesmo evento, porque aqui só se casa
  // `event_type`: a confirmação de entrega sairia junto com o aviso de 240 dias.
  //
  // Todo outro gatilho emite payload sem `rule_id`, então `regraDoEvento`
  // devolve `null` e a seleção segue exatamente como sempre foi: todas as
  // regras ativas daquele tipo.
  const regraApontada = regraDoEvento(row.payload);
  const matched = regraApontada ? todas.filter((r) => r.id === regraApontada) : todas;
  if (!matched.length) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok", detail: "no_rules" };
  }

  // Tarefa 7, decisão 8 da fase F4: conta em modo leitura não dispara
  // automação nenhuma, checado só DEPOIS dos dois "no_rules" (zero custo
  // quando não há regra pra este evento, e zero consulta a mais no modo
  // avisar, o de produção: `contaEmModoLeitura` sai sem RPC se o modo em
  // cache não for 'bloquear'). O evento é CONSUMIDO aqui, antes de avaliar
  // condição: cada regra casada grava sua própria linha (rule_id é
  // obrigatório em automation_rule_runs) com status='failed', o vocabulário
  // do CHECK (migration 0175) não tem outro status para "não tentou e não
  // vai tentar", e NÃO volta para a fila (decisão 8/N26): reativar a conta
  // não pode disparar uma automação que ficou represada durante a
  // suspensão (perda declarada). O aniversário (`contact.birthday`, emitido
  // por `cron/contact-birthdays`) passa por aqui como qualquer outro
  // gatilho: quem emite é um cron à parte, mas quem executa a regra é este
  // motor.
  if (await contaEmModoLeitura(admin, row.organization_id)) {
    for (const rule of matched) {
      const { data: runRow, error: runErr } = await admin
        .from("automation_rule_runs")
        .insert({
          organization_id: row.organization_id,
          rule_id: rule.id,
          event_id: row.id,
          status: "failed",
          last_seen_at: new Date().toISOString(),
          actions_result: [
            {
              type: "assinatura_suspensa",
              status: "failed",
              detail: { reason: "assinatura_suspensa" },
            },
          ],
        })
        .select("id")
        .maybeSingle();
      if (runErr) {
        logger.error("[automation.engine] run insert failed", { error: runErr.message });
      }
      void audit({
        action: "automation.rule_executed",
        organizationId: row.organization_id,
        resourceType: "automation_rule_run",
        resourceId: runRow?.id ?? null,
        metadata: { rule_id: rule.id, status: "failed", event_type: row.event_type },
      });
    }
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok", detail: "assinatura_suspensa" };
  }

  const context = await buildContext(admin, row);
  // O pré-check acima só acha o contato pelo payload (`contact_id`/`conversation_id`).
  // O aniversário (`contact.birthday`) traz o contato em `entity_id`, e o evento de
  // negócio ou de compromisso traz o contato pelo lead/compromisso: o contexto
  // hidratado é quem os alcança.
  if ((context.contact as { is_personal?: boolean } | undefined)?.is_personal === true) {
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "contato_pessoal" };
  }
  const lead = context.lead as
    | { source_metadata?: Record<string, unknown> | null }
    | undefined;
  const webhookSourceId = lead?.source_metadata?.webhook_source_id;

  // ═══ "NO MÁXIMO UMA VEZ POR CONTATO" (#2974) ═══
  //
  // O contato do evento vem do PAYLOAD (`contatoDoEvento`) e, se o payload não
  // o traz, do contexto hidratado — o lead, o compromisso, o aniversário. Sem
  // contato resolvível não há o que contar, e aí a regra segue como sempre foi
  // (fail-open, declarado no gate abaixo): calar por falta de leitura
  // esconderia automação legítima, e é o mesmo desfecho do evento de contato
  // pessoal indisponível.
  const contatoIdDoEvento = (await contatoDoEvento(admin, row)) ?? contatoDoContexto(context);

  // ═══ OS FATOS DO CONTATO, UMA LEITURA POR AVALIAÇÃO (#3814) ═══
  //
  // As condições "contato tem follow-up vivo" e "contato tem horário marcado"
  // não moram no evento: são estado de `followup_enrollments` e de
  // `calendar_appointments`. A leitura é feita AQUI, uma vez, e entregue pronta
  // ao avaliador — que continua síncrono. Dentro do laço de regras seria uma
  // consulta por regra (o N+1 que a condição existe para evitar), e no laço de
  // condições uma por condição.
  //
  // Só se pergunta quando alguma regra casada USA estas condições: uma
  // instalação sem nenhuma regra assim não ganha duas idas ao banco por evento.
  // Sem contato resolvível não há o que perguntar — e o avaliador trata a
  // ausência como "não sei" (falso), nunca como "não tem".
  const fatosDoContato =
    contatoIdDoEvento && matched.some((rule) => usaFatosDoContato(rule.conditions ?? []))
      ? await carregarFatosDoContato(admin, row.organization_id, contatoIdDoEvento)
      : null;

  // A pergunta ao banco é feita UMA vez por regra, antes do filtro (o filtro é
  // síncrono e não pode esperar): quem já rodou para este contato está aqui.
  //
  // ═══ QUAL DAS DUAS RÉGUAS VALE, POR REGRA (#2974) ═══
  //
  // O INTERVALO tem precedência: regra que diga `repetir_apos_horas` E
  // `uma_vez_por_contato` é medida pela janela (a tela nem deixa configurar as
  // duas; a API aceita as duas). A pergunta muda com a régua — "já rodou alguma
  // vez?" versus "rodou nas últimas N horas?" —, e a resposta é gravada como
  // MOTIVO, para a tela poder dizer qual delas barrou.
  const motivoDoBloqueio = new Map<string, MotivoDoBloqueio>();
  for (const rule of matched) {
    if (!contatoIdDoEvento) continue;
    const horas = intervaloPorContatoHoras(rule);
    if (horas !== null) {
      if (await regraRodouNasUltimasHoras(admin, row.organization_id, rule.id, contatoIdDoEvento, horas)) {
        motivoDoBloqueio.set(rule.id, "intervalo_por_contato");
      }
      continue;
    }
    if (!regraRodaUmaVezPorContato(rule)) continue;
    if (await regraJaRodouParaOCntato(admin, row.organization_id, rule.id, contatoIdDoEvento)) {
      motivoDoBloqueio.set(rule.id, "uma_vez_por_contato");
    }
  }

  const barradasPeloLimite: Array<{ rule: RuleRow; motivo: MotivoDoBloqueio }> = [];
  const applicable = matched.filter((rule) => {
    const configuredSourceId = rule.trigger_config?.webhook_source_id;
    if (
      row.event_type === "lead.created" &&
      typeof configuredSourceId === "string" &&
      configuredSourceId !== webhookSourceId
    ) {
      return false;
    }
    if (!evaluateConditions(rule.conditions ?? [], context, fatosDoContato)) return false;
    const temLimite =
      regraRodaUmaVezPorContato(rule) || intervaloPorContatoHoras(rule) !== null;
    if (temLimite && !contatoIdDoEvento) {
      // FAIL-OPEN: sem contato resolvível a regra segue como hoje e o run
      // grava `contact_id` nulo — que é o rastro de que a conferência não
      // pôde ser feita.
      logger.warn(
        "[automation.engine] regra com limite por contato sem contato resolvível — segue como sempre (fail-open)",
        {
          rule_id: rule.id,
          organization_id: row.organization_id,
          event_id: row.id,
          event_type: row.event_type,
        },
      );
      return true;
    }
    const motivo = motivoDoBloqueio.get(rule.id);
    if (motivo) {
      barradasPeloLimite.push({ rule, motivo });
      return false;
    }
    return true;
  });

  // A decisão fica REGISTRADA, ainda que nada tenha rodado: quem montou a regra
  // precisa ver na aba Atividade que ela pulou este contato de propósito.
  //
  // Registrar o bloqueio FECHA a espera do par, e é na linha da espera que mora a
  // decisão `nao_enviar` congelada para a vizinha (`pulosCongeladosNoEvento`).
  // Por isso o registro espera a passagem chegar à execução: a passagem que volta
  // a esperar, ou que falha, não fecha nada — senão a seguinte perderia o pulo.
  const registrarBarradasPeloLimite = async () => {
    for (const { rule, motivo } of barradasPeloLimite) {
      if (contatoIdDoEvento) await registrarBloqueioPorLimite(admin, row, rule, contatoIdDoEvento, motivo);
    }
  };

  if (!applicable.length) {
    await registrarBarradasPeloLimite();
    return {
      consumer_key: AUTOMATION_CONSUMER_KEY,
      status: "ok",
      detail: detailDoBloqueio(barradasPeloLimite.map((b) => b.motivo)),
    };
  }

  // Pré-checagem de postpone (throttle etc.): all-or-nothing ANTES de executar
  // qualquer ação — reexecução parcial no retry seria pior que atraso.
  //
  // O tudo-ou-nada adia também a regra `nao_enviar` vizinha, e ela não pode
  // decidir só na volta (ver `pulosCongeladosNoEvento`): por isso, depois do
  // primeiro adiamento, só ela ainda é consultada — as demais seguem como
  // sempre, sem pergunta nenhuma. A regra adiada por conta própria não congela
  // nada: sozinha, ela também reavaliaria na volta.
  let adiamento: {
    rule: RuleRow;
    actionType: string;
    until: string;
    espera: { reason: string; explicacao: string };
  } | null = null;
  const puladasPelaAgenda = new Map<string, string | null>();
  for (const rule of applicable) {
    if (adiamento && !regraPulaPelaAgenda(rule)) continue;
    let adiouAPropria = false;
    for (const action of rule.actions ?? []) {
      const executor = getAction(action.type);
      if (!executor?.postponeUntil) continue;
      const until = await executor.postponeUntil(
        {
          admin, serviceBoundaries, organizationId: row.organization_id, ruleId: rule.id, ruleName: rule.name, event: row, context, requestId: row.id,
          anotarPuloPelaAgenda: (appointmentId) => puladasPelaAgenda.set(rule.id, appointmentId),
        },
        action.config ?? {},
      );
      if (until) {
        adiouAPropria = true;
        adiamento ??= { rule, actionType: action.type, until, espera: executor.espera ?? ESPERA_DA_JANELA };
        break;
      }
    }
    if (adiouAPropria) puladasPelaAgenda.delete(rule.id);
  }
  if (adiamento) {
    // A ESPERA É UM ESTADO, e um estado que ninguém vê é indistinguível de
    // morte. Sem esta linha o evento sumia até a janela reabrir e a aba
    // Atividade não mostrava NADA — para quem montou a regra, "não apareceu
    // nada" e "não rodou" são a mesma tela (migration 0175).
    await registrarAdiamento(
      admin,
      row,
      adiamento.rule,
      adiamento.actionType,
      adiamento.until,
      puladasPelaAgenda,
      adiamento.espera,
    );
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "retry", retry_at: adiamento.until };
  }

  // Só a regra `nao_enviar` pode ter decisão congelada; sem ela, nenhuma leitura
  // a mais. Falha de leitura é `error` — executar às cegas poderia enviar o que
  // a regra mandou não enviar. Vem ANTES da reserva: um `error` depois dela
  // deixaria a chave do contato tomada, e o retry se barraria sozinho.
  let pulosCongelados = new Map<string, string | null>();
  if (applicable.some(regraPulaPelaAgenda)) {
    const lidos = await pulosCongeladosNoEvento(admin, row);
    if ("error" in lidos) return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "error", detail: lidos.error };
    pulosCongelados = lidos.pulos;
  }

  // Só agora, com o adiamento descartado e os pulos já lidos, o bloqueio pode
  // fechar a espera do par.
  await registrarBarradasPeloLimite();

  // ═══ A RESERVA ANTES DE EXECUTAR (#2974) ═══
  //
  // A pré-checagem de adiamento acima vem ANTES de propósito: o adiamento devolve
  // o evento para a hora marcada (`retry_at`), e reservar antes disso consumiria
  // a única execução do contato sem nada ter saído — a regra esperaria a janela
  // e, quando ela reabrisse, encontraria a própria reserva e não rodaria nunca.
  //
  // Daqui para baixo a chave (regra, contato) está tomada, e o SEGUNDO dreno do
  // mesmo contato não executa: ele registra o bloqueio e o evento segue sem nada
  // sair. Sem contato resolvível não há chave a tomar, e aí não há o que reservar
  // (fail-open já declarado no filtro acima).
  const barradasPelaReserva: RuleRow[] = [];
  const motivoDaReserva = new Map<string, MotivoDoBloqueio>();
  if (contatoIdDoEvento) {
    for (const rule of applicable) {
      // O INTERVALO reserva numa tabela própria (1059), com a JANELA na chave: a de "uma vez"
      // (0740) não se solta, e a do intervalo precisa soltar quando a janela passa.
      const horas = intervaloPorContatoHoras(rule);
      if (horas !== null) {
        if (!(await reservarJanelaDoIntervalo(admin, row, rule, contatoIdDoEvento, horas))) {
          barradasPelaReserva.push(rule);
          motivoDaReserva.set(rule.id, "intervalo_por_contato");
        }
        continue;
      }
      if (!regraRodaUmaVezPorContato(rule)) continue;
      if (!(await reservarExecucaoPorContato(admin, row, rule, contatoIdDoEvento))) {
        barradasPelaReserva.push(rule);
        motivoDaReserva.set(rule.id, "uma_vez_por_contato");
      }
    }
    for (const rule of barradasPelaReserva) {
      await registrarBloqueioPorLimite(
        admin,
        row,
        rule,
        contatoIdDoEvento,
        motivoDaReserva.get(rule.id) ?? "uma_vez_por_contato",
      );
    }
  }

  const paraExecutar = applicable.filter((rule) => !barradasPelaReserva.includes(rule));
  if (!paraExecutar.length) {
    // Toda regra que casou perdeu a corrida pela chave do contato. O desfecho é o
    // MESMO do bloqueio decidido na leitura (`detail: uma_vez_por_contato`) — a
    // diferença é só onde a corrida foi decidida: lá, sobre o estado gravado;
    // aqui, no próprio insert. O que a Atividade mostra são as linhas de bloqueio
    // gravadas acima.
    return {
      consumer_key: AUTOMATION_CONSUMER_KEY,
      status: "ok",
      detail: detailDoBloqueio([...motivoDaReserva.values()]),
    };
  }

  for (const rule of paraExecutar) {
    const results: ActionResultDetail[] = [];
    // O índice é o da lista INTEIRA — a posição do resultado em
    // `actions_result` e parte do id da entrega do webhook (#1529).
    for (const [indiceDaAcao, action] of (rule.actions ?? []).entries()) {
      const executor = getAction(action.type);
      if (!executor) {
        results.push({ type: action.type, status: "failed", error: "unknown_action" });
        continue;
      }
      // Defesa em profundidade do veto de #1528: a regra pode ter chegado por
      // outra porta que não o schema (SQL, import). Regravar o lead aqui
      // reemitiria o próprio gatilho, sem marca de anti-laço.
      if (acoesQueFechamLaco(row.event_type, [action]).length) {
        results.push({ type: action.type, status: "skipped", error: "acao_fecharia_laco" });
        continue;
      }
      try {
        results.push(
          await executor.execute(
            {
              admin,
              serviceBoundaries,
              organizationId: row.organization_id,
              ruleId: rule.id,
              ruleName: rule.name,
              event: row,
              context,
              requestId: row.id,
              actionIndex: indiceDaAcao,
              ruleActions: rule.actions ?? [],
              puloCongeladoPelaAgenda: pulosCongelados.has(rule.id)
                ? { appointment_id: pulosCongelados.get(rule.id) ?? null }
                : undefined,
            },
            action.config ?? {},
          ),
        );
      } catch (err) {
        results.push(falhaDeExecucaoParaRecibo(action.type, err));
      }
    }

    // ═══ O AGREGADOR TAMBÉM PRECISA DIZER A VERDADE ═══
    //
    // `failed === 0 ? "success"` fazia uma ação `postponed` — mensagem que ficou
    // em `queued` e NÃO chegou ao cliente — virar "Sucesso" verde na tela. É o
    // MESMO defeito que `desfecho-do-envio.ts` existe para matar, ressurgindo
    // um nível acima: a ação passou a ser honesta e quem soma continuava
    // mentindo. Conserto por instância, não por classe.
    //
    // Achado por revisão adversarial, com o cenário alcançável: instalação sem
    // o transporte de WhatsApp configurado (o caso de TODA instalação nova), a
    // janela aberta, `postponeUntil` devolve null, a ação executa, e o envio
    // termina em `queued` com `queued_reason`. É exatamente o estado congelado
    // em `tests/invariants/automation-send-whatsapp.test.ts` caso 2.
    //
    // A MESMA mentira reapareceu de novo, um degrau abaixo: `status ===
    // "skipped"` (guarda-do-contato.ts — sem contato, bloqueado, sem telefone,
    // OU sem consentimento) também não era `failed` nem `postponed`, então caía
    // no `else` e virava "Sucesso" — pra uma mensagem que nunca foi NEM
    // TENTADA. Achado pelo e2e `tests/e2e/automacao-diz-a-verdade.spec.ts`: um
    // lead de webhook genérico (sem Respondi, sem pergunta de consentimento)
    // nunca tem `consent.marketing.granted_at`, então TODO envio automático
    // pra um lead assim batia no gate de consentimento — e a tela dizia
    // "Sucesso" pra um envio que nem chegou a discar o WhatsApp. Pior que o
    // defeito original: aquele pelo menos tinha TENTADO.
    //
    // `skipped` entra junto de `failed` na contagem: as duas significam "não
    // saiu, e não é a fila que vai resolver sozinha" — a diferença entre elas
    // (uma tentou e não conseguiu, a outra nem tentou) é o `reason`/`error` que
    // a ação já registra, não o status agregado.
    //
    // A ordem importa: falha (+ skip) vence adiamento. Uma regra em que uma
    // ação falhou/pulou e outra ficou esperando é `partial` — quem lê precisa
    // saber que algo quebrou, não que está tudo a caminho.
    // (A regra em si vive em `statusDoRun`, porque o registro da decisão de
    // bloqueio por contato — #2974 — também precisa dela: duas cópias da mesma
    // régua divergem no primeiro conserto que só um lado recebe.)
    const status = statusDoRun(results);
    const gravado = await gravarDesfechoNoEvento(admin, row, rule, {
      status,
      actions_result: resultadosParaRecibo(results),
      // O contato da execução (#2974): é esta linha que barra a segunda
      // passagem do MESMO contato por esta regra. Nulo quando o evento não
      // deixa resolvê-lo — e nulo não casa com nada, que é o fail-open.
      contact_id: contatoIdDoEvento,
    });
    if (gravado.error) logger.error("[automation.engine] run insert failed", { error: gravado.error });

    // Audit só em falha/partial (spec §9) — não inflar audit em toda run.
    if (status !== "success") {
      void audit({
        action: "automation.rule_executed",
        organizationId: row.organization_id,
        resourceType: "automation_rule_run",
        resourceId: gravado.id,
        metadata: { rule_id: rule.id, status, event_type: row.event_type },
      });
    }

    // run_count sem RPC de increment: read-modify-write é aceitável aqui
    // (contador informativo de UI, não invariante).
    const { data: cur } = await admin.from("automation_rules").select("run_count").eq("id", rule.id).maybeSingle();
    await admin
      .from("automation_rules")
      .update({ last_run_at: new Date().toISOString(), run_count: (cur?.run_count ?? 0) + 1 })
      .eq("id", rule.id);
  }

  return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok" };
}
