/**
 * Ação `add_tag` — a junção das etiquetas acontece DENTRO do banco (issue #2888).
 *
 * ─── Por que a escrita saiu do aplicativo ──────────────────────────────────
 *
 * O PR #2864 fez esta ação reler `tags` antes de mesclar, e isso consertou o caso
 * que a correção pública jmpo/DeskcommCRM#89 descreve: o motor monta o contexto
 * UMA vez por evento, todas as regras daquele evento recebem a mesma foto, e a
 * segunda gravação apagava o que a primeira tinha acabado de gravar.
 *
 * O que a releitura NÃO fecha é o caso de dois EVENTOS DIFERENTES ao mesmo tempo
 * sobre a mesma linha. Eles não são hipótese: o `event_log` tem dois drenos
 * concorrentes (o laço do agent-worker e o cron `event-log-drain`) e o claim é
 * exclusivo por LINHA, não por negócio — dois eventos distintos do mesmo negócio
 * rodam um em cada dreno, em paralelo:
 *
 *     dreno A: select tags --> (janela) --> update lista_lida + etiqueta_A
 *     dreno B:       select tags --> update lista_lida + etiqueta_B
 *
 * As duas leem a MESMA lista; a última sobrescreve a coluna com a foto que leu
 * mais as suas etiquetas, e a etiqueta da outra some sem erro e sem log. Ler
 * "mais fresquinho" só estreita a janela; não a fecha.
 *
 * ─── O que passou a acontecer ──────────────────────────────────────────────
 *
 * A junção vai para dentro da instrução `UPDATE`, numa função SQL por tabela
 * (`fn_lead_adicionar_etiquetas` / `fn_contato_adicionar_etiquetas`, migration
 * 0682): `tags = tags || array(select unnest(p_etiquetas) except select
 * unnest(tags))` com `RETURNING tags`. Em READ COMMITTED quem chega depois
 * ESPERA o commit da linha e RECALCULA sobre a linha vigente — soma sobre o que
 * a outra gravou em vez de sobre o que leu antes. Mesma saída da 0502
 * (`custom_fields`) e da 0673 (excluir uma etiqueta preserva as outras).
 *
 * Por isso esta ação NÃO lê mais `tags` para montar a lista: não há lista
 * montada aqui. O que ela usa é o que o `RETURNING` devolveu — `data.tags` é o
 * que ficou gravado (o `tag_added` anunciado) e `data.adicionadas` é o que ESTA
 * chamada acrescentou de fato, que é o que decide se há evento (evitar evento à
 * toa é o mesmo cuidado de antes) e o que alimenta `event.added_tags`.
 *
 * ─── Nada de mudar o dreno, o claim nem o agendamento ──────────────────────
 *
 * A corrida é da escrita e é ali que ela se resolve; serializar a automação por
 * negócio custaria a fila inteira de toda instalação para pagar por um defeito
 * que a linha resolve. O anti-laço (`caused_by_rule`) e o tipo do evento não
 * mudam.
 *
 * ─── #2498 — `config.destino` é OPCIONAL ───────────────────────────────────
 *
 * `card` é o PADRÃO e é o alvo de sempre: lead manda, e sem lead o contato do
 * contexto. `contato` é a escolha nova, para a regra que etiqueta no
 * `lead.created` e quer a marca na CAIXA que o Inbox consulta — ali as duas
 * fontes divergiam: a ação marcava o card, a tela lia o contato.
 *
 * Em `contato` a linha alvo é `lead.contact_id`, com o contato do contexto como
 * segunda opção — e quem decide se ela existe é a própria função, que devolve
 * nulo para linha de outra organização. Sem contato resolvível a ação é
 * IGNORADA (`skipped`/`no_contact`): trocar de destino em silêncio para o card
 * seria repetir o defeito pelo lado contrário.
 *
 * Inalterado de propósito: autorização da IA, mensagens, gatilhos e as consultas
 * do Inbox (nenhum join novo — a tela continua lendo o que sempre leu, e é o
 * destino da escrita que escolhe a caixa certa).
 */
import { originFromAutomationEvent } from "@/lib/atendimento/origem-automacao";
import { registerAction } from "@/lib/automation/actions";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import {
  adicionarEtiquetasAoContato,
  alterarEtiquetasPeloNegocio,
  ContatoDaEtiquetaNaoEncontrado,
} from "@/lib/tags/etiquetas-do-contato";

type Destino = "card" | "contato";

/** O que a função devolve: o que ficou GRAVADO e o que ESTA chamada acrescentou. */
type RetornoDaJuncao = { tags?: unknown; adicionadas?: unknown };

function lista(valor: unknown): string[] {
  return Array.isArray(valor) ? valor.map(String) : [];
}

/**
 * Destino `card` num negócio COM contato (parte 2b da unificação das etiquetas
 * no contato): a etiqueta vai para o CONTATO, pelo módulo do contato — junção
 * atômica no banco (`fn_contato_adicionar_etiquetas`), o par de eventos
 * `contact.tag_added` + `lead.tag_added` com o mesmo `tag_write_id`, e
 * `caused_by_rule` só quando há regra (o follow-up chama com `ruleId` vazio).
 * Negócio que perdeu o contato entre o contexto e aqui: o caminho antigo.
 */
async function etiquetarPeloNegocioNoContato(
  ctx: ActionCtx,
  tags: string[],
  lead: { id: string; contact_id?: string; tags?: string[] },
  contact: { id: string; tags?: string[] } | undefined,
): Promise<ActionResultDetail> {
  const contactId = lead.contact_id as string;
  try {
    const escrita = await alterarEtiquetasPeloNegocio({
      supabase: ctx.admin,
      organizationId: ctx.organizationId,
      leadId: lead.id,
      adicionar: tags,
      remover: [],
      contexto: {
        metadata: ctx.ruleId ? { caused_by_rule: ctx.ruleId } : {},
        serviceOrigin: await originFromAutomationEvent(ctx, contactId),
      },
    });
    if (escrita.caminho === "sem_negocio") {
      return { type: "add_tag", status: "skipped", detail: { reason: "no_target" } };
    }
    if (escrita.caminho === "sem_contato") {
      return executar(ctx, { tags, destino: "card" }, { semContato: true });
    }
    // A foto do contexto: as próximas regras do MESMO evento enxergam a etiqueta.
    lead.tags = escrita.efetivas;
    if (contact && contact.id === escrita.contactId) contact.tags = escrita.tags;
    return {
      type: "add_tag",
      status: "success",
      detail: {
        added: escrita.adicionadas,
        no_contato: true,
        ...(escrita.recusadas_por_teto.length > 0 ? { recusadas_por_teto: escrita.recusadas_por_teto } : {}),
      },
    };
  } catch (erro) {
    if (erro instanceof ContatoDaEtiquetaNaoEncontrado) {
      return { type: "add_tag", status: "skipped", detail: { reason: "no_contact" } };
    }
    return { type: "add_tag", status: "failed", error: (erro as Error).message };
  }
}

/**
 * Etiqueta no CONTATO (destino `contato`, ou o contato do contexto quando não há
 * negócio): pelo módulo do contato, que tem a guarda do contato ANONIMIZADO
 * (LGPD), o teto de 20 e a normalização — chamar `fn_contato_adicionar_etiquetas`
 * direto pulava as três. O evento `contact.tag_added` sai do módulo, com
 * `caused_by_rule` quando há regra.
 */
async function etiquetarNoContato(
  ctx: ActionCtx,
  tags: string[],
  contactId: string,
  lead: { id: string; contact_id?: string; tags?: string[] } | undefined,
  contact: { id: string; tags?: string[] } | undefined,
  semAlvo: "no_contact" | "no_target",
): Promise<ActionResultDetail> {
  try {
    const escrita = await adicionarEtiquetasAoContato({
      supabase: ctx.admin,
      organizationId: ctx.organizationId,
      contactId,
      tags,
      contexto: {
        metadata: ctx.ruleId ? { caused_by_rule: ctx.ruleId } : {},
        serviceOrigin: await originFromAutomationEvent(ctx, contactId),
      },
    });
    if (contact && contact.id === contactId) contact.tags = escrita.tags;
    if (lead && lead.contact_id === contactId) {
      const doNegocio = (lead as { tags_do_negocio?: string[] }).tags_do_negocio ?? lead.tags;
      lead.tags = etiquetasEfetivas(escrita.tags, doNegocio);
    }
    return {
      type: "add_tag",
      status: "success",
      detail: {
        added: escrita.adicionadas,
        ...(escrita.recusadas_por_teto.length > 0 ? { recusadas_por_teto: escrita.recusadas_por_teto } : {}),
      },
    };
  } catch (erro) {
    if (erro instanceof ContatoDaEtiquetaNaoEncontrado) {
      // Motivos LITERAIS (a guarda de frase dos motivos de parada lê o literal).
      if (semAlvo === "no_contact") return { type: "add_tag", status: "skipped", detail: { reason: "no_contact" } };
      return { type: "add_tag", status: "skipped", detail: { reason: "no_target" } };
    }
    return { type: "add_tag", status: "failed", error: (erro as Error).message };
  }
}

async function execute(ctx: ActionCtx, config: Record<string, unknown>): Promise<ActionResultDetail> {
  return executar(ctx, config, {});
}

/**
 * `semContato` é só INTERNO (o negócio perdeu o contato entre o contexto e a
 * escrita): nunca vem da configuração salva da regra — uma chave na config não
 * pode desviar a etiqueta do contato para a coluna do negócio.
 */
async function executar(
  ctx: ActionCtx,
  config: Record<string, unknown>,
  opcoes: { semContato?: boolean },
): Promise<ActionResultDetail> {
  const tags = Array.isArray(config.tags) ? config.tags.map(String) : [];
  if (!tags.length) return { type: "add_tag", status: "skipped", detail: { reason: "no_tags" } };

  const destino: Destino = config.destino === "contato" ? "contato" : "card";

  const lead = ctx.context.lead as { id: string; contact_id?: string; tags?: string[] } | undefined;
  const contact = ctx.context.contact as { id: string; tags?: string[] } | undefined;

  if (destino === "contato") {
    // O contato do LEAD primeiro (é o vínculo que a issue pede); o do contexto
    // cobre o evento que chega sem lead — aí "contato" já é o alvo natural.
    const contactId = lead?.contact_id ?? contact?.id;
    if (!contactId) return { type: "add_tag", status: "skipped", detail: { reason: "no_contact" } };
    return etiquetarNoContato(ctx, tags, contactId, lead, contact, "no_contact");
  }
  if (lead && lead.contact_id && opcoes.semContato !== true) {
    return etiquetarPeloNegocioNoContato(ctx, tags, lead, contact);
  }
  if (!lead) {
    if (contact) return etiquetarNoContato(ctx, tags, contact.id, lead, contact, "no_target");
    return { type: "add_tag", status: "skipped", detail: { reason: "no_target" } };
  }

  // ─── Negócio SEM contato: UMA chamada, e nada dela é calculado aqui ──────
  //
  // A junção acontece no `UPDATE` da função, sobre a linha vigente. Mandar a
  // lista pronta (como antes) é o que perdia a etiqueta do evento concorrente.
  const { data, error } = await ctx.admin.rpc("fn_lead_adicionar_etiquetas", {
    p_org: ctx.organizationId,
    p_lead: lead.id,
    p_etiquetas: tags,
  });
  if (error) return { type: "add_tag", status: "failed", error: error.message };

  // Nulo = linha inexistente OU de outra organização: nada foi lido, nada foi
  // gravado, e a ação não anuncia alteração que não houve.
  if (data === null || data === undefined) {
    return { type: "add_tag", status: "skipped", detail: { reason: "no_target" } };
  }

  const retorno = data as RetornoDaJuncao;
  const merged = lista(retorno.tags);
  const added = lista(retorno.adicionadas);

  // A foto do contexto carrega o que o banco devolveu como gravado.
  // No negócio, `lead.tags` do contexto é a lista EFETIVA (contato + negócio,
  // migration 1180): a foto soma as do contato ao que o banco gravou no negócio.
  (lead as { tags_do_negocio?: string[] }).tags_do_negocio = merged;
  lead.tags = etiquetasEfetivas(contact?.tags, merged);

  // Já tinha todas: não houve escrita (a função devolve `adicionadas` vazio sem
  // tocar na linha) e não há evento a anunciar.
  if (!added.length) return { type: "add_tag", status: "success", detail: { added: [] } };

  const contactId = lead.contact_id ?? contact?.id;
  const serviceOrigin = contactId ? await originFromAutomationEvent(ctx, contactId) : null;

  const metadata: Record<string, unknown> = {};
  if (ctx.ruleId) metadata.caused_by_rule = ctx.ruleId;
  await ctx.admin.rpc("emit_event", {
    p_event_type: "lead.tag_added",
    p_entity_kind: "crm_lead",
    p_entity_id: lead.id,
    p_payload: { added_tags: added, tags: merged, service_origin: serviceOrigin },
    p_metadata: metadata,
    p_organization_id: ctx.organizationId,
  });
  return { type: "add_tag", status: "success", detail: { added } };
}

registerAction({ type: "add_tag", execute });
