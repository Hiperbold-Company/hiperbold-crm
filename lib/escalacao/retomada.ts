/**
 * Devolver o atendimento ao agente — a regra, num lugar só.
 *
 * ## O defeito que este arquivo existe para consertar
 *
 * `POST /conversations/[id]/reactivate-bot` limpava `bot_silenced_until` e
 * declarava `{ reactivated: true }`. Só que a passagem para humano tem TRÊS
 * travas, não uma, e ela soltava a mais fraca:
 *
 *   1. `contacts.force_human = true`   → `workers/ai-response-worker.ts` pula com
 *      `skip("force_human")`, `isLeadInHandoff` (harness) devolve true antes de
 *      qualquer chamada de modelo, e `before-send.ts` veta TODO envio com
 *      `(is_blocked or force_human) as stopped`;
 *   2. `conversations.assignee_kind = 'user'` → `skip("assigned_to_human")`;
 *   3. `conversations.bot_silenced_until` → a única que era limpa.
 *
 * Ninguém, em lugar nenhum do repo, escrevia `force_human = false`. Ou seja: o
 * botão de devolver o atendimento não devolvia nada, e o modo de falha era o pior
 * possível — a rota respondia sucesso e o agente ficava mudo para sempre.
 *
 * ## Por que a função e não a rota
 *
 * A tool do agente e a rota da tela precisam operar pela MESMA regra. Se a IA
 * devolvesse o atendimento por um caminho e a pessoa por outro, o sistema mentiria
 * para um dos dois — e este arquivo é justamente a prova de que isso acontece
 * quando a regra mora dentro do `route.ts`.
 *
 * `force_human` continua **irrevogável pelo agente** (a regra dura do harness):
 * quem chama isto decide devolver, e a tool que expõe esta função ao modelo é
 * marcada como capacidade de risco crítico — não entra ligada por pacote.
 *
 * ─── A trava PERMANENTE (issue 2379) ────────────────────────────────────────
 *
 * Existe uma segunda marca no contato, `contacts.ai_opt_out` (migration 0624):
 * "sempre atendimento humano". Ela é separada de `force_human` de propósito —
 * `force_human` nasce da escalação e morre aqui, e misturar os dois faria toda
 * escalação automática virar permanente.
 *
 * `ai_opt_out` é o pred que este arquivo consulta PRIMEIRO, antes de qualquer
 * escrita. Com ela ligada, devolver o comando é exatamente o gesto que a
 * operação pediu para não acontecer: a conversa ficaria com a IA de novo sem
 * ninguém decidir. Então a função recusa (`erro: "contato_sempre_humano"`) e o
 * estado volta intacto — silêncio, dono, `force_human` e autorização.
 *
 * A leitura sozinha não basta: a marca pode ser ligada entre ela e a escrita.
 * Por isso a PRIMEIRA escrita é a que limpa `force_human`, e ela carrega a
 * condição `ai_opt_out = false` no próprio UPDATE. Zero linhas = a marca está
 * ligada agora, e a função recusa antes de tocar em dono, silêncio ou
 * autorização. Se um passo seguinte falhar, a trava é restaurada.
 *
 * Os dois caminhos passam por aqui: o botão da tela/tool e o cron
 * `handoff-devolucao` (chama esta MESMA função com `origem.automatica`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { logger } from "@/lib/logger";
import { autorizarContatoParaIA } from "@/lib/ai/elegibilidade/autorizacao";
import { CHAVE_DA_RETOMADA_DA_IA, marcaConfirmada, type QuemDevolveu } from "@/lib/routing/retomada-da-ia";

import { lerContinuidadeHumana, type ContinuidadeHumana } from "./continuidade";
import { responderAoDevolver } from "./responder-ao-devolver";

export interface RetomadaDeps {
  /**
   * Admin client (service role) OU client do request — os dois filtram org aqui.
   * Com o client do request, a leitura da conversa e o release passam pela RLS:
   * são eles que AUTORIZAM a devolução.
   */
  supabase: SupabaseClient;
  /**
   * Só para os chamadores de SESSÃO (rotas `reactivate-bot` e `close`): fábrica do
   * client de serviço usado nos passos que vêm DEPOIS de a sessão soltar o dono
   * com recibo — o UPDATE que devolve à IA, a autorização do contato,
   * `fn_passagem_devolvida`, `emit_event ai.handoff_resolved`, checkpoint e
   * atividade. Numa empresa "só os meus" (`visibility_mode = 'own'`) a conversa
   * sem dono sai da visão do atendente no instante do release, e esses passos
   * pela sessão voltavam 0 linhas (UPDATE) ou 42501 (1076/1078): o botão
   * "Devolver ao automático" respondia 409 e deixava a conversa sem dono e
   * invisível. A autorização já aconteceu (leitura + release pela sessão, com
   * recibo); daqui em diante o filtro é `organization_id` explícito e o id da
   * conversa autorizada. Sem release (conversa já sem dono) tudo segue
   * pela sessão, menos o checkpoint: `lead_checkpoints` é escrita só pelo servidor. Ausente = chamadores de servidor, que já usam serviço.
   */
  servico?: () => SupabaseClient;
  organizationId: string;
  actor: Actor;
  requestId: string;
  apiTokenId?: string | null;
}

export type RetomadaFalha =
  | "conversation_not_found"
  /** Alguém assumiu a conversa entre a leitura e a escrita. */
  | "assignment_conflict"
  /** O sinal de retomada do follow-up não foi emitido — ver comentário abaixo. */
  | "resume_signal_failed"
  /**
   * Contato marcado "sempre atendimento humano" (`contacts.ai_opt_out`,
   * migration 0624 / issue 2379). NÃO é falha técnica e NÃO é corrida: é o
   * estado que a operação pediu, então o chamador loga como recusa esperada
   * (cron `handoff-devolucao`) em vez de como erro.
   */
  | "contato_sempre_humano"
  /**
   * A leitura da marca permanente falhou. Fail-closed: sem ler `ai_opt_out` não
   * dá para provar que a devolução é segura, então nada é escrito — mesmo
   * custo de um defeito de banco, e nunca o de devolver um contato que pediu
   * para ficar com humano.
   */
  | "contact_state_unreadable";

/**
 * De onde veio a devolução. Ausente = alguém clicou (tela ou tool do agente).
 * `automatica` = o prazo de `settings.routing.handoff_return_after_minutes`
 * venceu sem sinal humano (cron `handoff-devolucao`) — o rastro tem de dizer
 * isso, senão a linha do tempo mostra "devolvido ao agente" sem ninguém ter
 * devolvido, e quem lê procura o colega que clicou.
 */
export type OrigemDaRetomada = { automatica: { minutos: number } };

export type RetomadaResultado =
  | {
      ok: true;
      conversationId: string;
      /** true = já estava com o agente; a operação é idempotente. */
      jaEstavaComOAgente: boolean;
      continuidade: ContinuidadeHumana;
    }
  | { ok: false; erro: RetomadaFalha; detalhe?: string };

/** Status em que faz sentido devolver o comando ao agente (encerrada, não). */
const STATUS_REATIVAVEIS = new Set(["open", "pending", "claimed", "ai_handling"]);
/** O status que a devolução ESCREVE. Ninguém decide quem manda por ele (cerca `fila-tem-uma-definicao-so`). */
const STATUS_DEVOLVIDA = "ai_handling";

interface ConversaRow {
  id: string;
  contact_id: string | null;
  status: string | null;
  assigned_to_user_id: string | null;
  assignee_kind: string | null;
  bot_silenced_until: string | null;
  metadata?: Record<string, unknown> | null;
}

/** Sem dono e sem silêncio valendo. O silêncio vencido fica gravado e não cala ninguém. */
function comAIa(conv: ConversaRow): boolean {
  const silencio = conv.bot_silenced_until;
  // `infinity` não é data: conta como silêncio.
  const silencioVencido = silencio === null || Date.parse(silencio) <= Date.now();
  return conv.assigned_to_user_id === null && conv.assignee_kind !== "user" && silencioVencido;
}

/**
 * A mesma escrita de `fn_conversa_devolvida_ao_agente`, sem a marca, para a conversa que já
 * está com a IA. `false` = ela mudou depois da leitura (ou a RLS nega a escrita): quem chama
 * segue pelo caminho de sempre, que confere tudo e marca.
 */
async function confirmarComAIa(supabase: SupabaseClient, organizationId: string, conv: ConversaRow): Promise<boolean> {
  const agora = new Date().toISOString();
  const { data, error } = await supabase
    .from("conversations")
    .update({
      bot_silenced_until: null,
      last_handoff_at: null,
      last_handoff_reason: null,
      assignee_kind: "ai",
      status: STATUS_DEVOLVIDA,
      status_changed_at: agora,
    })
    .eq("id", conv.id)
    .eq("organization_id", organizationId)
    .is("assigned_to_user_id", null)
    .in("status", [...STATUS_REATIVAVEIS])
    .or(`bot_silenced_until.is.null,bot_silenced_until.lte."${agora}"`)
    .select("id")
    .maybeSingle();
  return !error && data !== null;
}

/**
 * A conversa já estava com a IA: guarda QUANDO a pessoa confirmou, sem mexer em `em`. Os
 * leitores de `lerMarcaDeRetomada` e a pausa pela saída retomada passam a respeitar este
 * instante; `requireCurrentAutonomousTurn` lê só `em`, então a resposta em andamento segue.
 * Se outra devolução gravou no meio, vale a dela. Falha só loga: a conversa está com a IA.
 */
async function gravarConfirmacao(
  supabase: SupabaseClient,
  organizationId: string,
  conv: ConversaRow,
  por: QuemDevolveu,
): Promise<void> {
  const anterior = conv.metadata?.[CHAVE_DA_RETOMADA_DA_IA] ?? null;
  const { error } = await supabase.rpc("fn_conversa_gravar_chave_do_metadata", {
    p_organization_id: organizationId,
    p_conversation_id: conv.id,
    p_chave: CHAVE_DA_RETOMADA_DA_IA,
    p_valor: marcaConfirmada(anterior, por, new Date()),
    ...(anterior === null ? {} : { p_atual: anterior }),
  });
  if (error) {
    logger.warn("[escalacao.retomada] confirmação da devolução não foi gravada", {
      conversation_id: conv.id,
      error: error.message,
    });
  }
}

export async function devolverAtendimentoAoAgente(
  deps: RetomadaDeps,
  input: {
    conversationId: string;
    origem?: OrigemDaRetomada;
    /** Dono autorizado pela rota; ausente nos chamadores automáticos. null é uma precondição. */
    expectedAssignee?: string | null;
    /**
     * Cron de prazo vencido: o corte (ISO) depois do qual um sinal humano —
     * passagem, "assumir" ou mensagem que saiu — desfaz a devolução. Conferido
     * na MESMA escrita que solta o dono ou devolve o comando, porque o cron
     * decidiu sobre uma leitura antiga e a pessoa pode ter respondido no meio.
     * Inclui a resposta que ainda está saindo (`fn_conversa_devolver_se_parada`).
     */
    semSinalHumanoDesde?: string;
    /**
     * Uma PESSOA devolveu: a IA responde a última mensagem do cliente que ficou sem
     * resposta, se ela tem até 10 minutos (`./responder-ao-devolver.ts`). Ausente = só
     * devolve: o prazo vencido (cron), fechar a conversa e a passagem técnica, que já
     * pede o turno dela.
     */
    responderPendente?: { ignorarMensagemId?: string | null };
  },
): Promise<RetomadaResultado> {
  const { supabase, organizationId } = deps;

  const { data: convData, error: convErr } = await supabase
    .from("conversations")
    .select("id, contact_id, status, assigned_to_user_id, assignee_kind, bot_silenced_until, metadata")
    .eq("id", input.conversationId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (convErr) return { ok: false, erro: "conversation_not_found", detalhe: convErr.message };
  if (!convData) return { ok: false, erro: "conversation_not_found" };
  const conv = convData as unknown as ConversaRow;
  // A autorização da rota não se transfere para quem assumiu depois dela.
  // Recusa antes da primeira escrita no contato, inclusive quando estava vaga.
  if (input.expectedAssignee !== undefined && conv.assigned_to_user_id !== input.expectedAssignee) {
    return { ok: false, erro: "assignment_conflict" };
  }

  // (0) A TRAVA PERMANENTE (issue 2379) — ANTES de ler continuidade e, sobretudo,
  // antes de escrever qualquer coisa. `contacts.ai_opt_out` diz que este contato
  // é de atendimento humano para sempre, e a devolução é justamente o caminho
  // que antigamente desfazia a marca sem ninguém decidir (o cron automático
  // chama esta MESMA função). Nada aqui mexe em silêncio, dono, `force_human` nem
  // autorização: o estado volta intacto e quem chamou decide o que fazer com a
  // recusa. Fail-closed na leitura: erro de banco não pode virar devolução.
  let travaEstavaLigada = false;
  if (conv.contact_id !== null) {
    const { data: contatoData, error: contatoLeituraErr } = await supabase
      .from("contacts")
      .select("ai_opt_out, force_human")
      .eq("id", conv.contact_id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (contatoLeituraErr) {
      return { ok: false, erro: "contact_state_unreadable", detalhe: contatoLeituraErr.message };
    }
    const contato = contatoData as { ai_opt_out?: boolean; force_human?: boolean } | null;
    if (contato?.ai_opt_out === true) return recusarSempreHumano(input, conv.contact_id);
    travaEstavaLigada = contato?.force_human === true;
  }

  // (0a) A MARCA DA DEVOLUÇÃO VEM ANTES DE A TRAVA SAIR (`lib/routing/retomada-da-ia.ts`).
  // O turno que já rodava quando a pessoa assumiu é recusado por ela
  // (`requireCurrentAutonomousTurn`): com `force_human` solto e a marca ainda por gravar,
  // ele falava neste intervalo. Se a devolução não acontecer, a marca volta ao que era.
  //
  // Conversa que JÁ está com a IA não troca de mãos: não há turno de antes da pessoa para
  // recusar, e a marca derrubaria a resposta em andamento, sem outra no lugar. Ali o instante
  // vai em `confirmada_em` (passo 2), que a fronteira do turno não lê. A encerrada e a do
  // prazo vencido (cron) seguem com a marca.
  const jaSemTravas =
    input.semSinalHumanoDesde === undefined && !travaEstavaLigada && comAIa(conv) && STATUS_REATIVAVEIS.has(conv.status ?? "");
  const quemDevolveu = (deps.actor.type === "user" ? "pessoa" : "automatica") satisfies QuemDevolveu;
  let marca: MarcaGravada | null = null;
  if (!jaSemTravas) {
    const { data: marcaData, error: marcaErr } = await supabase.rpc("fn_conversa_marcar_retomada", {
      p_organization_id: organizationId,
      p_conversation_id: input.conversationId,
      p_por: quemDevolveu,
    });
    marca = marcaData as MarcaGravada | null;
    if (marcaErr || !marca) {
      return { ok: false, erro: "assignment_conflict", ...(marcaErr ? { detalhe: marcaErr.message } : {}) };
    }
  }

  if (conv.contact_id !== null) {
    // (0b) A trava que ninguém soltava, AGORA a primeira escrita — e condicionada
    // à marca no MESMO comando. Sem esta linha as outras não servem de nada: os
    // três guards (worker nativo, harness, before-send) leem `force_human`.
    // `ai_opt_out` é NOT NULL, então `= false` é o mesmo que `is not true`.
    const { data: liberado, error: contatoErr } = await supabase
      .from("contacts")
      .update({ force_human: false })
      .eq("id", conv.contact_id)
      .eq("organization_id", organizationId)
      .eq("ai_opt_out", false)
      .select("id")
      .maybeSingle();
    if (contatoErr) {
      logger.error("[escalacao.retomada] force_human não foi limpo", {
        conversation_id: input.conversationId,
        error: contatoErr.message,
      });
      await restaurarMarca(supabase, organizationId, input.conversationId, marca);
      return { ok: false, erro: "assignment_conflict", detalhe: contatoErr.message };
    }
    // Zero linhas: a marca foi ligada depois da leitura acima. Nada mais é escrito.
    if (!liberado) {
      await restaurarMarca(supabase, organizationId, input.conversationId, marca);
      return recusarSempreHumano(input, conv.contact_id);
    }
  }

  const jaEstavaComOAgente =
    conv.assigned_to_user_id === null &&
    conv.bot_silenced_until === null &&
    conv.assignee_kind !== "user";

  // A continuidade é lida ANTES de mexer em qualquer coisa: depois da devolução o
  // chamado pode ser fechado por outro caminho e o rastro do que a pessoa fez
  // ficaria mais pobre justamente no momento em que ele importa.
  const continuidade = await lerContinuidadeHumana(
    supabase,
    organizationId,
    input.conversationId,
  );

  // (1) Solta somente o dono que a rota autorizou. A RPC compara sob lock
  // da linha; perder a comparação retorna SETOF vazio, sem erro SQL. A ausência
  // desse recibo também recusa antes dos efeitos de retomada. Cron/tool sem
  // precondição explícita conservam o contrato de liberação anterior.
  const corte = input.semSinalHumanoDesde;
  /** Quem escreve depois do release: a sessão, salvo release com recibo e `deps.servico`. */
  let escritor: SupabaseClient = supabase;
  const desfazer = async () => {
    await restaurarTrava(deps, conv.contact_id, travaEstavaLigada);
    await restaurarMarca(escritor, organizationId, input.conversationId, marca);
  };
  if (corte !== undefined) {
    // PRAZO VENCIDO: dono, relógios e a resposta em voo conferidos sob o lock da linha, e
    // soltar o dono e devolver o comando na MESMA transação (migration 1274). `false` = a
    // conversa mudou depois da varredura.
    const { data: devolveu, error: devolucaoErr } = await supabase.rpc("fn_conversa_devolver_se_parada", {
      p_organization_id: organizationId,
      p_conversation_id: input.conversationId,
      // O tipo gerado não sabe que `null` (conversa sem dono) é um valor da precondição.
      p_expected_assignee: (input.expectedAssignee === undefined
        ? conv.assigned_to_user_id
        : input.expectedAssignee) as string,
      p_sem_sinal_humano_desde: corte,
    });
    if (devolucaoErr || devolveu !== true) {
      await desfazer();
      return { ok: false, erro: "assignment_conflict", ...(devolucaoErr ? { detalhe: devolucaoErr.message } : {}) };
    }
  } else if (conv.assigned_to_user_id !== null) {
    const exigeDono = input.expectedAssignee !== undefined;
    const { data: liberadas, error: releaseErr } = await supabase.rpc("fn_conversation_assign", {
      p_organization_id: organizationId,
      p_conversation_id: input.conversationId,
      p_to_user_id: null,
      p_reason: "release",
      p_expected_assignee: exigeDono ? input.expectedAssignee : null,
      p_enforce_expected: exigeDono,
    });
    const recibo = Array.isArray(liberadas) && liberadas.length === 1 &&
      (liberadas[0] as { id?: unknown } | null)?.id === input.conversationId;
    if (releaseErr || (exigeDono && !recibo)) {
      await desfazer();
      return { ok: false, erro: "assignment_conflict", ...(releaseErr ? { detalhe: releaseErr.message } : {}) };
    }
    // O release pela sessão voltou com recibo: a pessoa controlava a conversa.
    // Daqui em diante, o client de serviço (ver `RetomadaDeps.servico`).
    if (recibo && deps.servico) escritor = deps.servico();
  }

  // (2) Devolve o comando. `assignee_kind='ai'` exige `assigned_to_user_id is
  // null` (CHECK conversations_assignee_kind_coherence) — o filtro de dono nulo na
  // função é o guarda otimista: se alguém assumiu entre o release e aqui, 0 linhas e a gente
  // reporta o conflito em vez de estourar a constraint. A do prazo vencido já fez isto acima.
  const confirmada = corte === undefined && jaSemTravas && (await confirmarComAIa(supabase, organizationId, conv));
  if (confirmada) await gravarConfirmacao(supabase, organizationId, conv, quemDevolveu);
  if (corte === undefined && !confirmada) {
    const proximoStatus = STATUS_REATIVAVEIS.has(conv.status ?? "")
      ? STATUS_DEVOLVIDA
      : (conv.status ?? "open");
    // A escrita inteira é a função `fn_conversa_devolvida_ao_agente` (migration 1267),
    // que mescla no banco só a chave `ia_retomada`: o resto do `metadata` fica como está
    // na hora da escrita, inclusive o que uma passagem para humano gravou depois da
    // leitura acima (D-250). A marca vai de novo, com o instante em que a conversa voltou.
    const { data: atualizada, error: updErr } = await escritor.rpc("fn_conversa_devolvida_ao_agente", {
      p_organization_id: organizationId,
      p_conversation_id: input.conversationId,
      p_status: proximoStatus,
      p_por: quemDevolveu,
    });
    if (updErr || atualizada !== input.conversationId) {
      await desfazer();
      return updErr
        ? { ok: false, erro: "assignment_conflict", detalhe: updErr.message }
        : { ok: false, erro: "assignment_conflict" };
    }
  }

  // (3b) ELEGIBILIDADE: devolver o atendimento à IA é uma decisão humana
  // explícita — no gate `allowlist`, é ela que RE-AUTORIZA o contato. Sem isto,
  // o botão "devolver ao automático" apagaria as três travas de handoff e a IA
  // continuaria muda, porque `contacts.ai_authorized_at` seguiria nulo/expirado.
  if (conv.contact_id !== null) {
    await autorizarContatoParaIA(escritor, {
      organizationId,
      contactId: conv.contact_id,
      // A automática entra como regra de automação — é o que ela é — e não
      // como "manual": `ai_authorized_reason` é lido por quem investiga por
      // que a IA voltou a falar com um contato.
      reason: input.origem ? "automacao:devolucao_apos_prazo" : "retomada_manual",
    });
  }

  // (3c) A PASSAGEM SE FECHA. O episódio acabou sem ninguém assumir — e é isso
  // que `reconhecido_em` preenchido COM `reconhecido_por` nulo significa.
  //
  // Sem esta chamada o dedup do aviso impede a PRÓXIMA passagem de nascer: o
  // aviso daquela conversa continua `open`, o motor o trata como episódio vivo,
  // e o cliente que pedir um atendente de novo não gera aviso nenhum.
  //
  // `fn_passagem_devolvida` e não um `update` daqui: a policy da tabela é `for
  // select` apenas, então o client de sessão não tem `update` — de propósito,
  // para que ninguém reescreva um fato. Falha aqui NÃO derruba a devolução: o
  // comando já voltou para a IA, e um aviso que sobra é recuperável pela tela.
  const { error: passagemErr } = await escritor.rpc("fn_passagem_devolvida", {
    p_organization_id: organizationId,
    p_conversation_id: input.conversationId,
  });
  if (passagemErr) {
    logger.warn("[escalacao.retomada] passagem não foi fechada", {
      conversation_id: input.conversationId,
      error: passagemErr.message,
    });
  }

  // Conversa que já estava com a IA não voltou de ninguém: a segunda devolução seguida não
  // pede outra resposta. Silêncio vencido conta como volta: a mensagem dele não teve turno.
  const responder = async () => {
    if (!input.responderPendente || (jaEstavaComOAgente && !travaEstavaLigada)) return;
    await responderAoDevolver(deps.servico ?? (() => supabase), {
      organizationId,
      conversationId: input.conversationId,
      requestId: deps.requestId,
      ignorarMensagemId: input.responderPendente.ignorarMensagemId ?? null,
    });
  };

  // (4) Sinal durável de fim do episódio. AWAITED, não fire-and-forget, pela
  // mesma razão que a rota original documentava: é o ÚNICO produtor do sinal que
  // retoma um follow-up pausado por passagem a humano (lib/followup/reactivity.ts).
  // Perder aqui órfã o enrollment para sempre.
  const { error: emitErr } = await escritor.rpc("emit_event", {
    p_event_type: "ai.handoff_resolved",
    p_entity_kind: "conversation",
    p_entity_id: input.conversationId,
    p_payload: {
      conversation_id: input.conversationId,
      contact_id: conv.contact_id,
      organization_id: organizationId,
    },
    p_metadata: { source: "escalacao.retomada", request_id: deps.requestId },
    p_organization_id: organizationId,
  });
  if (emitErr) {
    // O cliente não espera por causa do acompanhamento: repetir a devolução não pediria de novo.
    await responder();
    return { ok: false, erro: "resume_signal_failed", detalhe: emitErr.message };
  }

  // (5) O input estruturado que a IA lê para retomar (invariante 2 da doutrina).
  if (conv.contact_id !== null && continuidade.houveAtendimentoHumano) {
    // A memória durável do lead é escrita só pelo servidor (migration 1314).
    await gravarCheckpointDeRetomada(deps.servico?.() ?? escritor, organizationId, conv.contact_id, continuidade);
  }

  // Depois do checkpoint: o turno pedido aqui já abre sabendo o que a pessoa combinou.
  await responder();

  // (6) Passagem de atendimento é evento de vida do negócio — a ida já emitia
  // `handoff_triggered` e a volta não emitia nada, então a linha do tempo mostrava
  // o cliente saindo para uma pessoa e nunca voltando.
  if (conv.contact_id !== null) {
    // Lê os negócios pela SESSÃO (o lead do colega, invisível em "só os meus",
    // não recebe a atividade) e só grava pelo escritor.
    await emitirAtividadeDeRetomada(
      { ...deps, supabase: escritor },
      deps.supabase,
      conv.contact_id,
      input.conversationId,
      continuidade,
      input.origem,
    );
  }

  await audit({
    action: "ai.reactivated_by_agent",
    actorUserId: deps.actor.type === "user" ? deps.actor.id : null,
    actorApiTokenId: deps.apiTokenId ?? null,
    organizationId,
    resourceType: "conversation",
    resourceId: input.conversationId,
    requestId: deps.requestId,
    metadata: {
      actor_type: deps.actor.type,
      houve_atendimento_humano: continuidade.houveAtendimentoHumano,
      decisoes: continuidade.decisoes.length,
      notas: continuidade.notas.length,
      ...(input.origem ? { automatica: true, apos_minutos: input.origem.automatica.minutos } : {}),
    },
  });

  return { ok: true, conversationId: input.conversationId, jaEstavaComOAgente, continuidade };
}

function recusarSempreHumano(
  input: { conversationId: string; origem?: OrigemDaRetomada },
  contactId: string,
): RetomadaResultado {
  logger.info("[escalacao.retomada] devolução recusada: contato é sempre atendimento humano", {
    conversation_id: input.conversationId,
    contact_id: contactId,
    origem: input.origem ? "automatica" : "manual",
  });
  return { ok: false, erro: "contato_sempre_humano" };
}

/** O retorno de `fn_conversa_marcar_retomada`: a marca gravada e a que estava lá. */
interface MarcaGravada {
  marca: unknown;
  anterior: unknown;
}

/**
 * A devolução não aconteceu: a marca volta à anterior, só se ainda é a que ESTA chamada
 * gravou. Marca que sobra recusaria um turno legítimo de quem continua com a conversa.
 */
async function restaurarMarca(
  supabase: SupabaseClient,
  organizationId: string,
  conversationId: string,
  gravada: MarcaGravada | null,
): Promise<void> {
  if (!gravada) return;
  const { error } = await supabase.rpc("fn_conversa_gravar_chave_do_metadata", {
    p_organization_id: organizationId,
    p_conversation_id: conversationId,
    p_chave: "ia_retomada",
    p_atual: gravada.marca,
    ...(gravada.anterior == null ? {} : { p_valor: gravada.anterior }),
  });
  if (error) {
    logger.warn("[escalacao.retomada] marca da devolução não foi restaurada após falha", {
      conversation_id: conversationId,
      error: error.message,
    });
  }
}

/**
 * A devolução falhou depois de limpar `force_human`: a trava volta ao que era.
 * Devolver metade (conversa com humano e contato destravado) é pior que não
 * devolver. Falha aqui só loga — o erro original é o que o chamador precisa ver.
 */
async function restaurarTrava(
  deps: RetomadaDeps,
  contactId: string | null,
  estavaLigada: boolean,
): Promise<void> {
  if (contactId === null || !estavaLigada) return;
  const { error } = await deps.supabase
    .from("contacts")
    .update({ force_human: true })
    .eq("id", contactId)
    .eq("organization_id", deps.organizationId);
  if (error) {
    logger.error("[escalacao.retomada] force_human não foi restaurado após falha", {
      contact_id: contactId,
      error: error.message,
    });
  }
}

/**
 * O texto do que a pessoa fez entra na memória durável do lead.
 *
 * Escolhido em vez de uma tabela nova porque `lead_checkpoints` já É o lugar onde
 * o agente busca contexto na abertura de TODO turno (`latestCheckpoint` →
 * `ritualBlocks` → bloco "Resumo acumulado da conversa"). Criar uma superfície
 * paralela exigiria um leitor novo no motor, e uma peça que só o autor sabe
 * consultar é ilha — a doutrina do sistema vivo é exatamente contra isso.
 *
 * O resumo é ACRESCENTADO ao anterior, nunca substituído: sobrescrever apagaria o
 * histórico da conversa justamente para contar um pedaço dela.
 */
async function gravarCheckpointDeRetomada(
  supabase: SupabaseClient,
  organizationId: string,
  contactId: string,
  continuidade: ContinuidadeHumana,
): Promise<void> {
  const { data: anteriorData } = await supabase
    .from("lead_checkpoints")
    .select("commitments, objections, next_action, rolling_summary")
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId)
    .order("seq", { ascending: false })
    .limit(1)
    .maybeSingle();
  const anterior = (anteriorData ?? null) as {
    commitments: unknown;
    objections: unknown;
    next_action: string | null;
    rolling_summary: string | null;
  } | null;

  const acumulado = (anterior?.rolling_summary ?? "").trim();
  const { error } = await supabase.from("lead_checkpoints").insert({
    organization_id: organizationId,
    contact_id: contactId,
    // Não nasceu de um run do agente — a pessoa é que devolveu o atendimento.
    job_id: null,
    commitments: anterior?.commitments ?? [],
    objections: anterior?.objections ?? [],
    next_action: continuidade.pendenciaComOCliente ?? anterior?.next_action ?? null,
    rolling_summary:
      acumulado === "" ? continuidade.resumo : `${acumulado}\n\n${continuidade.resumo}`,
  });
  if (error) {
    // Sem o checkpoint o agente volta CEGO — isso é degradação de verdade, e
    // silenciar aqui reproduziria o defeito que este arquivo conserta.
    logger.error("[escalacao.retomada] checkpoint de retomada não foi gravado", {
      contact_id: contactId,
      error: error.message,
    });
  }
}

/** A volta na linha do tempo do negócio. Fire-and-forget: timeline não derruba operação. */
async function emitirAtividadeDeRetomada(
  deps: RetomadaDeps,
  leitor: RetomadaDeps["supabase"],
  contactId: string,
  conversationId: string,
  continuidade: ContinuidadeHumana,
  origem?: OrigemDaRetomada,
): Promise<void> {
  const { data: leadsData } = await leitor
    .from("crm_leads")
    .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
    .eq("organization_id", deps.organizationId)
    .eq("contact_id", contactId);
  const { data: defaultPipeline } = await leitor
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", deps.organizationId)
    .eq("is_default", true)
    .eq("is_archived", false)
    .limit(1)
    .maybeSingle();

  const alvo = resolveActiveLeadForContact((leadsData ?? []) as LeadCandidate[], {
    defaultPipelineId: (defaultPipeline as { id: string } | null)?.id ?? null,
  });
  if (!alvo.routed) return;

  const resultado = await emitLeadActivity(deps.supabase, {
    organizationId: deps.organizationId,
    leadId: alvo.leadId,
    contactId,
    type: "handoff_resolved",
    sourceModule: "escalacao.retomada",
    sourceId: conversationId,
    actor: deps.actor,
    reason: origem
      ? `Atendimento devolvido ao agente automaticamente após ${origem.automatica.minutos} min sem resposta da equipe`
      : continuidade.houveAtendimentoHumano
        ? "Atendimento devolvido ao agente com o registro do que a equipe decidiu"
        : "Atendimento devolvido ao agente",
    payload: {
      conversation_id: conversationId,
      decisoes: continuidade.decisoes.length,
      notas: continuidade.notas.length,
      ...(origem ? { automatica: true, apos_minutos: origem.automatica.minutos } : {}),
    },
  });
  if (!resultado.ok) {
    logger.warn("[escalacao.retomada] atividade da volta não foi gravada", {
      conversation_id: conversationId,
      error: resultado.error,
    });
  }
}
