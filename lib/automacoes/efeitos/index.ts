/**
 * Os EFEITOS dos blocos de automação (lote 1): ações de CRM e operação de campo.
 *
 * Cada ação passa pelos MESMOS handlers que a API REST e o MCP usam
 * (`createLeadHandler`, `moveLeadHandler`, `updateLeadHandler`,
 * `patchContactHandler`, `encerraDemanda`): validação, auditoria e eventos
 * saem iguais, e nada aqui reimplementa regra de negócio.
 *
 * Ator: `webhook_source` com o id da AUTOMAÇÃO (o mesmo desenho das regras,
 * `lib/automation/actions/create-or-move-lead.ts`). `requestId` começa com
 * `automacao:<pointer>:` — é por esse prefixo que o gatilho das automações
 * (`gatilhos.ts`) não reage ao que a própria automação fez, e que as regras
 * antigas (`lib/automation/engine.ts`) também não.
 *
 * ⚠️ Service role ignora RLS: toda leitura e escrita aqui filtra
 * `organization_id` pela INSCRIÇÃO (que veio do banco), nunca por payload.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createLeadHandler, moveLeadHandler, moverParaOutroFunilHandler, updateLeadHandler } from "@/app/api/v1/leads/_handler";
import { patchContactHandler } from "@/app/api/v1/contacts/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { organizacaoPodeProduzir } from "@/lib/billing/assinatura/pode-produzir";
import { STATUS_RECUSA_DO_PLANO } from "@/lib/billing/planos/recusa-do-plano";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import type { ExecutorDeEfeitos, PedidoDeEfeito, ResultadoDoEfeito } from "@/lib/followup/engine";
import type { FlowNode } from "@/lib/followup/graph-schema";
import { buildLeadActivityRow, emitLeadActivity } from "@/lib/leads/activity-emitter";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { avisarLimiteDeLeadsAtingido } from "@/lib/leads/aviso-limite-de-leads";
import { selectRoundRobin } from "@/lib/routing/decide";
import { customFieldSchema, type CustomFieldDef } from "@/lib/schemas/settings";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import {
  alterarEtiquetasDoContato,
  alterarEtiquetasPeloNegocio,
  ContatoDaEtiquetaNaoEncontrado,
  lerEtiquetasDoContato,
} from "@/lib/tags/etiquetas-do-contato";

import { PRAZO_DOS_AVISOS_MS } from "../aviso-ao-atendente";
import { aplicarOperacao, campoSoLeitura } from "../campos";
import { carregarFatosDaAutomacao } from "../carregar-fatos";
import { lerCampo } from "../condicoes";
import type { FatosDaAutomacao } from "../fatos";
import type { CrmAction, FieldOp } from "../schemas";
import { renderizar } from "../template-vars";
import { CAMPOS_PADRAO_DO_CONTATO, CAMPOS_PADRAO_DO_NEGOCIO } from "../vocabulario";
import { executarAtribuirConversa } from "./atribuir-conversa";
import { executarAvisarAtendente } from "./avisar-atendente";
import { executarConversa } from "./conversa";
import { executarDefinirCarteira } from "./definir-carteira";
import { executarIniciarAutomacao } from "./iniciar-automacao";
import { escolherNegocioParaMover } from "./mover-negocio";
import { executarHttp } from "./http";
import { ehNoDoInstagram, executarInstagram } from "./instagram";
import { naoRecebeAtendimento } from "@/lib/team/recebe-atendimento";

/** Evento que avisa a equipe (push) — consumido por `lib/notifications/push.handler.ts`. */
export const EVENTO_DE_AVISO_DA_AUTOMACAO = "automacao.aviso";

export type Passo = { ok: boolean; erro?: string; vars?: Record<string, unknown>; detalhe: Record<string, unknown> };

export interface Contexto {
  admin: SupabaseClient;
  org: string;
  pointerId: string;
  /** Versão da automação da inscrição (só ids na auditoria). */
  versionId?: string;
  enrollmentId: string;
  /** `${node}:${passo}` do efeito — base das chaves idempotentes. */
  chave: string;
  contatoId: string;
  fatos: FatosDaAutomacao | null;
  /** `followup_enrollments.vars` da execução (o gatilho mora aqui). */
  vars?: Record<string, unknown>;
  handler: HandlerCtx;
  agora: Date;
  /** Instante (ms) até o qual os avisos no WhatsApp deste bloco podem sair (`PRAZO_DOS_AVISOS_MS`). */
  avisosAte?: number;
}

function codigoDoErro(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === STATUS_RECUSA_DO_PLANO) return "plano_limite_atingido";
    return err.code;
  }
  return "efeito_falhou";
}

async function membroAtivo(c: Contexto, userId: string): Promise<boolean> {
  const { data, error } = await c.admin
    .from("user_organizations")
    .select("user_id, role")
    .eq("organization_id", c.org)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw new Error("membro_indeterminado");
  return Boolean(data) && (data as { role: string }).role !== "viewer";
}

/**
 * Pode virar RESPONSÁVEL: membro ativo que recebe atendimento (migration 1322). Separada de `membroAtivo`, que
 * também decide quem recebe AVISO: quem administra a conta continua podendo ser avisado.
 */
async function podeSerResponsavel(c: Contexto, userId: string): Promise<boolean> {
  if (!(await membroAtivo(c, userId))) return false;
  try {
    return !(await naoRecebeAtendimento(c.admin, c.org, userId));
  } catch {
    throw new Error("membro_indeterminado");
  }
}

/** O negócio que as ações de negócio usam: o da execução, ou o aberto mais recente do contato. */
function negocioAlvo(c: Contexto): string | null {
  return c.fatos?.negocio?.id ?? null;
}

async function rodizio(c: Contexto, ids: string[] | undefined): Promise<string | null> {
  let candidatos = ids ?? [];
  if (candidatos.length === 0) {
    const { data, error } = await c.admin
      .from("user_organizations")
      .select("user_id, role, recebe_atendimento")
      .eq("organization_id", c.org)
      .is("revoked_at", null);
    if (error) throw new Error("membro_indeterminado");
    candidatos = ((data ?? []) as Array<{ user_id: string; role: string; recebe_atendimento?: boolean }>)
      .filter((m) => m.role !== "viewer" && m.recebe_atendimento !== false)
      .map((m) => m.user_id);
  } else {
    const validos: string[] = [];
    for (const id of candidatos) if (await podeSerResponsavel(c, id)) validos.push(id);
    candidatos = validos;
  }
  if (candidatos.length === 0) return null;
  // "Último atribuído" derivado dos negócios (DIRC: calcular, sem coluna de estado).
  const { data } = await c.admin
    .from("crm_leads")
    .select("owner_user_id, assigned_at")
    .eq("organization_id", c.org)
    .in("owner_user_id", candidatos)
    .not("assigned_at", "is", null)
    .order("assigned_at", { ascending: false })
    .limit(500);
  const ultimo = new Map<string, number>();
  for (const r of (data ?? []) as Array<{ owner_user_id: string; assigned_at: string }>) {
    if (!ultimo.has(r.owner_user_id)) ultimo.set(r.owner_user_id, Date.parse(r.assigned_at));
  }
  return selectRoundRobin(candidatos.map((userId) => ({ userId, currentLoad: 0, lastAssignedAt: ultimo.get(userId) ?? null })));
}

/**
 * O rastro de uma etiqueta que a automação pôs (ou tirou) no CONTATO a partir
 * do negócio: o que o `updateLeadHandler` deixava — a linha `lead_edited` na
 * linha do tempo do negócio e o audit —, agora que a escrita não passa por ele.
 * Fire-and-forget: o rastro não desfaz a escrita.
 */
async function registrarEtiquetasDaAutomacaoNoNegocio(
  c: Contexto,
  leadId: string,
  contactId: string,
  adicionadas: string[],
  removidas: string[],
): Promise<void> {
  await emitLeadActivity(c.admin, {
    organizationId: c.org,
    leadId,
    contactId,
    type: "lead_edited",
    sourceModule: "automacao",
    sourceId: c.pointerId,
    actor: c.handler.actor,
    reason: "Alterou as tags",
    payload: { fields: ["tags"], adicionadas, removidas, no_contato: true },
  });
  void audit({
    organizationId: c.org,
    actorUserId: null,
    action: "contact.tags_changed",
    resourceType: "contacts",
    resourceId: contactId,
    requestId: c.handler.requestId,
    metadata: {
      actor_type: "webhook_source",
      actor_id: c.pointerId,
      origem: "automacao",
      lead_id: leadId,
      adicionadas,
      removidas,
    },
  });
}

/** O metadata de toda escrita de etiqueta da automação: é por ele que o anti-laço reconhece a causa. */
function metadataDaEscritaDeEtiqueta(c: Contexto): Record<string, unknown> {
  return {
    request_id: c.handler.requestId,
    actor_type: c.handler.actor.type,
    actor_id: c.handler.actor.id,
    caused_by_automation: { pointer_id: c.pointerId, enrollment_id: c.enrollmentId },
  };
}

/** O audit de uma etiqueta que a automação pôs (ou tirou) DIRETO no contato. */
function auditarEtiquetasDoContato(c: Contexto, contactId: string, adicionadas: string[], removidas: string[]): void {
  void audit({
    organizationId: c.org,
    actorUserId: null,
    action: "contact.tags_changed",
    resourceType: "contacts",
    resourceId: contactId,
    requestId: c.handler.requestId,
    metadata: { actor_type: "webhook_source", actor_id: c.pointerId, origem: "automacao", adicionadas, removidas },
  });
}

/**
 * A escrita de etiquetas DIRETO no contato (bloco de tags com alvo contato,
 * "Alterar campo" em Contato › Tags): só o DELTA, pelo módulo do contato —
 * nunca uma lista inteira montada da foto dos fatos, que perderia a etiqueta
 * que um bloco anterior da MESMA execução acabou de pôr (o negócio grava no
 * contato). A foto dos fatos é atualizada com o que o banco devolveu.
 */
async function escreverEtiquetasNoContato(
  c: Contexto,
  contactId: string,
  adicionar: readonly string[],
  remover: readonly string[],
): Promise<{ adicionadas: string[]; removidas: string[]; recusadas_por_teto: string[] }> {
  const r = await alterarEtiquetasDoContato({
    supabase: c.admin,
    organizationId: c.org,
    contactId,
    adicionar,
    remover,
    contexto: { metadata: metadataDaEscritaDeEtiqueta(c) },
  });
  if (c.fatos?.contato && c.fatos.contato.id === contactId) c.fatos.contato.tags = r.tags;
  if (r.adicionadas.length > 0 || r.removidas.length > 0) auditarEtiquetasDoContato(c, contactId, r.adicionadas, r.removidas);
  return r;
}

async function executarAcao(c: Contexto, acao: CrmAction, indice: number): Promise<Passo> {
  const base = { tipo: acao.type };
  switch (acao.type) {
    case "create_deal": {
      const existente = c.fatos?.negocios.find((n) => n.pipeline_id === acao.pipeline_id && n.status === "open");
      if (existente && acao.if_open_exists === "skip") {
        return { ok: true, vars: { _lead_id: existente.id }, detalhe: { ...base, resultado: "ja_existia", lead_id: existente.id } };
      }
      if (existente && acao.if_open_exists === "move") {
        if (existente.stage_id !== acao.stage_id) {
          await moveLeadHandler(c.admin, c.handler, existente.id, { to_stage_id: acao.stage_id });
        }
        return { ok: true, vars: { _lead_id: existente.id }, detalhe: { ...base, resultado: "movido", lead_id: existente.id } };
      }
      const titulo =
        (acao.title ? renderizar(acao.title, c.fatos, c.agora).trim() : "") ||
        nomeDoContato(c.fatos?.contato ?? null) ||
        c.fatos?.contato?.phone_number ||
        "Negócio da automação";
      const criado = await createLeadHandler(c.admin, c.handler, {
        pipeline_id: acao.pipeline_id,
        stage_id: acao.stage_id,
        title: titulo.slice(0, 200).padEnd(2, "."),
        contact_id: c.contatoId,
        source: "automation",
        tags: [],
        ...(acao.value_cents !== undefined ? { value_cents: acao.value_cents } : {}),
      } as Parameters<typeof createLeadHandler>[2]);
      const id = String((criado as { id: unknown }).id);
      return { ok: true, vars: { _lead_id: id }, detalhe: { ...base, resultado: "criado", lead_id: id } };
    }
    case "move_deal": {
      const escolha = escolherNegocioParaMover(c, acao.pipeline_id, acao.trocar_funil === true);
      if (!escolha) return { ok: false, erro: "sem_negocio", detalhe: base };
      if (escolha.entreFunis) {
        await moverParaOutroFunilHandler(c.admin, c.handler, escolha.id, { to_stage_id: acao.stage_id });
        return { ok: true, vars: { _lead_id: escolha.id }, detalhe: { ...base, lead_id: escolha.id, resultado: "trocou_de_funil" } };
      }
      await moveLeadHandler(c.admin, c.handler, escolha.id, { to_stage_id: acao.stage_id });
      return { ok: true, vars: { _lead_id: escolha.id }, detalhe: { ...base, lead_id: escolha.id } };
    }
    case "win_deal":
    case "lose_deal": {
      const alvo = negocioAlvo(c);
      if (!alvo) return { ok: false, erro: "sem_negocio", detalhe: base };
      const motivo = acao.reason ? renderizar(acao.reason, c.fatos, c.agora) : null;
      await encerraDemanda(c.admin, c.handler, {
        leadId: alvo,
        desfecho: acao.type === "win_deal" ? "won" : "lost",
        motivo,
      });
      return { ok: true, detalhe: { ...base, lead_id: alvo } };
    }
    case "add_tags":
    case "remove_tags": {
      const dono = acao.target === "lead" ? c.fatos?.negocio : c.fatos?.contato;
      if (!dono) return { ok: false, erro: acao.target === "lead" ? "sem_negocio" : "sem_contato", detalhe: base };
      let atuais = dono.tags ?? [];
      const igual = (a: string, b: string) => a.toLocaleLowerCase("pt-BR") === b.toLocaleLowerCase("pt-BR");
      // A tag é template como os outros blocos (`{{param.origem}}`): renderiza,
      // apara e descarta a que ficou vazia. Todas vazias = erro legível.
      const escolhidas: string[] = [];
      for (const bruta of acao.tags) {
        const t = renderizar(bruta, c.fatos, c.agora).trim().slice(0, 60).trim();
        if (t && !escolhidas.some((e) => igual(e, t))) escolhidas.push(t);
      }
      if (escolhidas.length === 0) return { ok: false, erro: "tag_vazia", detalhe: base };
      if (acao.target === "lead") {
        // ── A ETIQUETA MORA NO CONTATO (parte 2b da unificação) ─────────────
        // Negócio com contato: só as etiquetas DA REGRA entram (ou saem) do
        // contato. Mandar a lista montada de `fatos.negocio.tags` pelo PATCH
        // compararia com a lista efetiva e APAGARIA do contato as que a regra
        // nunca citou. O par `contact.tag_added` + `lead.tag_added` leva o
        // `request_id` da execução: é por ele que o anti-laço das automações
        // (`automacaoQueCausou` / `execucaoQueCausou`) reconhece a causa.
        // Negócio sem contato: o caminho de sempre, logo abaixo.
        const escrita = await alterarEtiquetasPeloNegocio({
          supabase: c.admin,
          organizationId: c.org,
          leadId: dono.id,
          adicionar: acao.type === "add_tags" ? escolhidas : [],
          remover: acao.type === "remove_tags" ? escolhidas : [],
          contexto: { metadata: metadataDaEscritaDeEtiqueta(c) },
        });
        if (escrita.caminho === "sem_negocio") return { ok: false, erro: "sem_negocio", detalhe: base };
        if (escrita.caminho === "contato") {
          // A foto dos fatos enxerga a escrita: o bloco seguinte (de contato
          // inclusive) parte das etiquetas que o contato tem agora.
          if (c.fatos?.contato && c.fatos.contato.id === escrita.contactId) c.fatos.contato.tags = escrita.tags;
          const recusadas =
            escrita.recusadas_por_teto.length > 0 ? { recusadas_por_teto: escrita.recusadas_por_teto } : {};
          if (escrita.adicionadas.length === 0 && escrita.removidas.length === 0) {
            return { ok: true, detalhe: { ...base, resultado: "sem_mudanca", ...recusadas } };
          }
          await registrarEtiquetasDaAutomacaoNoNegocio(c, dono.id, escrita.contactId, escrita.adicionadas, escrita.removidas);
          return { ok: true, detalhe: { ...base, alvo: acao.target, no_contato: true, ...recusadas } };
        }
        atuais = escrita.tagsDoNegocio;
      } else {
        // Alvo CONTATO: o delta, nunca a lista da foto (M-a da auditoria da 2b).
        // A foto (atualizada a cada escrita desta execução) só serve para
        // poupar a ida ao banco quando não há nada a fazer.
        const nadaAFazer =
          acao.type === "add_tags"
            ? escolhidas.every((t) => atuais.some((a) => igual(a, t)))
            : !escolhidas.some((t) => atuais.some((a) => igual(a, t)));
        if (nadaAFazer) return { ok: true, detalhe: { ...base, resultado: "sem_mudanca" } };
        try {
          const r = await escreverEtiquetasNoContato(
            c,
            dono.id,
            acao.type === "add_tags" ? escolhidas : [],
            acao.type === "remove_tags" ? escolhidas : [],
          );
          const recusadas = r.recusadas_por_teto.length > 0 ? { recusadas_por_teto: r.recusadas_por_teto } : {};
          if (r.adicionadas.length === 0 && r.removidas.length === 0) {
            return { ok: true, detalhe: { ...base, resultado: "sem_mudanca", ...recusadas } };
          }
          return { ok: true, detalhe: { ...base, alvo: acao.target, ...recusadas } };
        } catch (erro) {
          if (erro instanceof ContatoDaEtiquetaNaoEncontrado) return { ok: false, erro: "sem_contato", detalhe: base };
          throw erro;
        }
      }
      const novas =
        acao.type === "add_tags"
          ? [...atuais, ...escolhidas.filter((t) => !atuais.some((a) => igual(a, t)))]
          : atuais.filter((a) => !escolhidas.some((t) => igual(a, t)));
      if (novas.length === atuais.length && novas.every((t, i) => t === atuais[i])) {
        return { ok: true, detalhe: { ...base, resultado: "sem_mudanca" } };
      }
      // Negócio SEM contato: a DIFERENÇA, nunca a lista montada — se um contato
      // for ligado no meio, o handler grava no contato sem tirar nada dele.
      const gravado = await updateLeadHandler(
        c.admin,
        c.handler,
        dono.id,
        acao.type === "add_tags" ? { tags_adicionar: escolhidas } : { tags_remover: escolhidas },
      );
      const tagsGravadas = (gravado as { tags?: unknown } | null)?.tags;
      if (c.fatos?.negocio && c.fatos.negocio.id === dono.id) {
        c.fatos.negocio.tags = Array.isArray(tagsGravadas) ? tagsGravadas.map(String) : novas;
      }
      return { ok: true, detalhe: { ...base, alvo: acao.target } };
    }
    case "set_owner": {
      const alvo = negocioAlvo(c);
      if (!alvo) return { ok: false, erro: "sem_negocio", detalhe: base };
      const userId =
        acao.mode.m === "user"
          ? (await podeSerResponsavel(c, acao.mode.user_id))
            ? acao.mode.user_id
            : null
          : await rodizio(c, acao.mode.user_ids);
      if (!userId) return { ok: false, erro: "sem_responsavel", detalhe: base };
      await updateLeadHandler(c.admin, c.handler, alvo, { owner_user_id: userId });
      return { ok: true, detalhe: { ...base, user_id: userId, lead_id: alvo } };
    }
    case "assign_conversation":
      return executarAtribuirConversa(c, acao, podeSerResponsavel);
    case "set_carteira":
      return executarDefinirCarteira(c, acao);
    case "notify": {
      const dono = c.fatos?.negocio?.owner_user_id ?? null;
      const para = acao.to === "owner" ? (dono ? [dono] : []) : acao.to;
      if (para.length === 0) return { ok: false, erro: "sem_responsavel", detalhe: base };
      const texto = renderizar(acao.message, c.fatos, c.agora).slice(0, 500);
      for (const userId of para) {
        if (!(await membroAtivo(c, userId))) continue;
        const { error } = await c.admin.rpc("emit_event", {
          p_event_type: EVENTO_DE_AVISO_DA_AUTOMACAO,
          p_entity_kind: "contact",
          p_entity_id: c.contatoId,
          p_payload: { to_user_id: userId, body: texto, lead_id: c.fatos?.negocio?.id ?? null, pointer_id: c.pointerId },
          p_metadata: { request_id: c.handler.requestId, caused_by_automation: { pointer_id: c.pointerId, enrollment_id: c.enrollmentId } },
          p_organization_id: c.org,
        });
        if (error) return { ok: false, erro: "efeito_falhou", detalhe: base };
      }
      return { ok: true, detalhe: { ...base, destinatarios: para.length } };
    }
    case "notify_whatsapp":
      return executarAvisarAtendente(c, acao, { membroAtivo, ate: c.avisosAte ?? Date.now() + PRAZO_DOS_AVISOS_MS });
    case "create_task": {
      const dono = c.fatos?.negocio?.owner_user_id ?? null;
      const responsavel = acao.assignee === "owner" ? dono : (await membroAtivo(c, acao.assignee)) ? acao.assignee : null;
      const titulo = renderizar(acao.title, c.fatos, c.agora).trim().slice(0, 255) || "Tarefa da automação";
      const due = new Date(c.agora.getTime() + acao.due_in_minutes * 60_000).toISOString();
      const { data, error } = await c.admin
        .from("crm_tasks")
        .insert({
          organization_id: c.org,
          title: titulo,
          due_date: due,
          priority: "medium",
          status: "pending",
          lead_id: c.fatos?.negocio?.id ?? null,
          contact_id: c.contatoId,
          assigned_to: responsavel,
          created_by: null,
        })
        .select("id")
        .single();
      if (error || !data) return { ok: false, erro: "efeito_falhou", detalhe: base };
      void audit({
        organizationId: c.org,
        actorUserId: null,
        action: "crm_task.created",
        resourceType: "crm_tasks",
        resourceId: (data as { id: string }).id,
        requestId: c.handler.requestId,
        metadata: { actor_type: "webhook_source", actor_id: c.pointerId, origem: "automacao", due_date: due },
      });
      return { ok: true, detalhe: { ...base, task_id: (data as { id: string }).id } };
    }
    case "add_note": {
      const lead = c.fatos?.negocio;
      // A nota mora na linha do tempo do negócio (`crm_lead_activities.lead_id` é not null).
      if (!lead) return { ok: false, erro: "sem_negocio", detalhe: base };
      const texto = renderizar(acao.body, c.fatos, c.agora).slice(0, 2000);
      const row = buildLeadActivityRow({
        organizationId: c.org,
        leadId: lead.id,
        contactId: c.contatoId,
        type: "note",
        sourceModule: "automacao",
        sourceId: c.pointerId,
        actor: c.handler.actor,
        reason: "Nota da automação",
        payload: { subtype: "nota", text: texto, alvo: acao.target },
      });
      const { error } = await c.admin.from("crm_lead_activities").insert(row);
      if (error) return { ok: false, erro: "efeito_falhou", detalhe: base };
      return { ok: true, detalhe: { ...base, lead_id: lead.id } };
    }
    case "start_automation":
      return executarIniciarAutomacao(c, acao, indice);
  }
}

async function camposDoFunil(c: Contexto, pipelineId: string): Promise<Map<string, CustomFieldDef>> {
  const { data } = await c.admin
    .from("crm_pipelines")
    .select("settings")
    .eq("organization_id", c.org)
    .eq("id", pipelineId)
    .maybeSingle();
  const lista = ((data as { settings?: { fields?: unknown[] } } | null)?.settings?.fields ?? []) as unknown[];
  const mapa = new Map<string, CustomFieldDef>();
  for (const bruto of lista) {
    const p = customFieldSchema.safeParse(bruto);
    if (p.success) mapa.set(p.data.key, p.data);
  }
  return mapa;
}

const TIPO_PADRAO: Partial<Record<string, Pick<CustomFieldDef, "type">>> = {
  email: { type: "email" },
  phone_number: { type: "phone" },
  birthdate: { type: "date" },
  value_cents: { type: "number" },
  expected_close_date: { type: "date" },
};

/** Campos padrão que a operação de campo NÃO escreve: têm bloco próprio (etapa, dono) ou são do sistema. */

/** Nome do campo como a tela mostra: o `label` do campo personalizado do
 *  funil, o nome do campo padrão, ou a chave quando não há definição (campo
 *  personalizado do contato, campo removido do funil). */
export function rotuloDoCampo(alvo: FieldOp["target"], defs: ReadonlyMap<string, Pick<CustomFieldDef, "label">>): string {
  if (alvo.scope === "lead_custom") return defs.get(alvo.key)?.label ?? alvo.key;
  if (alvo.scope === "lead") return CAMPOS_PADRAO_DO_NEGOCIO[alvo.key] ?? alvo.key;
  if (alvo.scope === "contact") return CAMPOS_PADRAO_DO_CONTATO[alvo.key] ?? alvo.key;
  return alvo.scope === "var" ? alvo.path : alvo.key;
}

type OperacaoDeEtiqueta = { escopo: "lead" | "contact"; op: FieldOp["op"]; lista: string[] };

/**
 * "Alterar campo" em Tags (Negócio › Tags ou Contato › Tags), também usado pelo
 * bloco HTTP (`gravarCampos`). Devolve o código do erro, ou `null`.
 *
 * Negócio COM contato — a etiqueta mora no CONTATO, e a operação NUNCA tira
 * etiqueta do contato (H1 da auditoria da 2b):
 * - `append` e `set` ACRESCENTAM ao contato as etiquetas listadas (o `set` não
 *   substitui: a lista efetiva tem etiquetas que a automação nunca viu);
 * - `clear` limpa só a coluna própria do negócio (`crm_leads.tags`, legado) e
 *   deixa as do contato onde estão.
 * Negócio SEM contato: pelo PATCH, com a diferença (`tags_adicionar` / `tags_remover`).
 *
 * Contato › Tags: substituir e limpar continuam valendo, mas como DELTA contra a
 * leitura do banco, nunca contra a foto dos fatos.
 */
async function gravarOperacaoDeEtiqueta(
  c: Contexto,
  e: OperacaoDeEtiqueta,
  colunaDoNegocio: { base?: string[]; final?: string[] },
  lead: FatosDaAutomacao["negocio"],
  contato: FatosDaAutomacao["contato"],
): Promise<string | null> {
  if (e.escopo === "contact") {
    if (!contato) return "sem_contato";
    try {
      const atuais = normalizarTags(await lerEtiquetasDoContato(c.admin, c.org, contato.id));
      const pedidas = normalizarTags(e.lista);
      const adicionar = e.op === "clear" ? [] : pedidas.filter((t) => !atuais.includes(t));
      const remover = e.op === "clear" ? atuais : e.op === "set" ? atuais.filter((t) => !pedidas.includes(t)) : [];
      if (adicionar.length > 0 || remover.length > 0) await escreverEtiquetasNoContato(c, contato.id, adicionar, remover);
      return null;
    } catch (erro) {
      if (erro instanceof ContatoDaEtiquetaNaoEncontrado) return "sem_contato";
      throw erro;
    }
  }

  if (!lead) return "sem_negocio";
  const escrita = await alterarEtiquetasPeloNegocio({
    supabase: c.admin,
    organizationId: c.org,
    leadId: lead.id,
    adicionar: e.op === "clear" ? [] : e.lista,
    remover: [],
    contexto: { metadata: metadataDaEscritaDeEtiqueta(c) },
  });
  if (escrita.caminho === "sem_negocio") return "sem_negocio";
  if (escrita.caminho === "sem_contato") {
    // Simula sobre a lista do negócio; quem grava é `executarOperacoes`, com a
    // DIFERENÇA contra a base (nunca a lista montada).
    colunaDoNegocio.base ??= escrita.tagsDoNegocio;
    const anteriores = colunaDoNegocio.final ?? colunaDoNegocio.base;
    colunaDoNegocio.final =
      e.op === "clear"
        ? []
        : e.op === "append"
          ? [...anteriores, ...e.lista.filter((t) => !anteriores.includes(t))]
          : e.lista;
    return null;
  }
  if (c.fatos?.contato && c.fatos.contato.id === escrita.contactId) c.fatos.contato.tags = escrita.tags;
  if (e.op === "clear") {
    if (escrita.tagsDoNegocio.length === 0) return null;
    const { error } = await c.admin
      .from("crm_leads")
      .update({ tags: [] })
      .eq("organization_id", c.org)
      .eq("id", lead.id);
    if (error) return "efeito_falhou";
    if (c.fatos?.negocio && c.fatos.negocio.id === lead.id) c.fatos.negocio.tags = [];
    await emitLeadActivity(c.admin, {
      organizationId: c.org,
      leadId: lead.id,
      contactId: escrita.contactId,
      type: "lead_edited",
      sourceModule: "automacao",
      sourceId: c.pointerId,
      actor: c.handler.actor,
      reason: "Alterou as tags",
      payload: { fields: ["tags"], adicionadas: [], removidas: escrita.tagsDoNegocio, so_do_negocio: true },
    });
    void audit({
      organizationId: c.org,
      actorUserId: null,
      action: "lead.tags_changed",
      resourceType: "crm_leads",
      resourceId: lead.id,
      requestId: c.handler.requestId,
      metadata: {
        actor_type: "webhook_source",
        actor_id: c.pointerId,
        origem: "automacao",
        removidas: escrita.tagsDoNegocio,
        so_do_negocio: true,
      },
    });
    return null;
  }
  if (escrita.adicionadas.length > 0) {
    await registrarEtiquetasDaAutomacaoNoNegocio(c, lead.id, escrita.contactId, escrita.adicionadas, []);
  }
  return null;
}

/**
 * `literal`: o valor é a RESPOSTA do contato, gravada como veio — nunca
 * renderizada como template (um `{{...}}` digitado pelo contato não lê campo
 * nenhum).
 */
export async function executarOperacoes(c: Contexto, ops: FieldOp[], literal = false): Promise<Passo> {
  const patchLead: Record<string, unknown> = {};
  const customLead: Record<string, unknown> = {};
  const patchContato: Record<string, unknown> = {};
  const customContato: Record<string, unknown> = {};
  const lead = c.fatos?.negocio ?? null;
  const contato = c.fatos?.contato ?? null;
  const defs = lead ? await camposDoFunil(c, lead.pipeline_id) : new Map<string, CustomFieldDef>();
  const feitos: string[] = [];
  const pulados: string[] = [];
  // O rótulo do campo vai no evento (é configuração do funil, não dado do
  // contato): o histórico mostra "Origem do contato", não `origem_do_contato`.
  const rotulos: string[] = [];
  const rotuloDe = (alvo: FieldOp["target"]) => rotuloDoCampo(alvo, defs);
  const etiquetas: OperacaoDeEtiqueta[] = [];

  for (const op of ops) {
    const alvo = op.target;
    if (alvo.scope === "var") return { ok: false, erro: "valor_invalido:variavel", detalhe: { tipo: "field_op" } };
    if ((alvo.scope === "lead" || alvo.scope === "lead_custom") && !lead) {
      return { ok: false, erro: "sem_negocio", detalhe: { tipo: "field_op" } };
    }
    if ((alvo.scope === "contact" || alvo.scope === "contact_custom") && !contato) {
      return { ok: false, erro: "sem_contato", detalhe: { tipo: "field_op" } };
    }
    if (campoSoLeitura(alvo)) {
      return { ok: false, erro: `valor_invalido:${alvo.key}`, detalhe: { tipo: "field_op", campo: alvo.key } };
    }
    const texto = op.value ? (literal ? op.value : renderizar(op.value, c.fatos, c.agora)) : "";
    const atual =
      alvo.scope === "lead_custom" && alvo.key in customLead
        ? customLead[alvo.key]
        : alvo.scope === "contact_custom" && alvo.key in customContato
          ? customContato[alvo.key]
          : c.fatos
            ? lerCampo(alvo, c.fatos)
            : undefined;
    const def =
      alvo.scope === "lead_custom"
        ? (defs.get(alvo.key) ?? null)
        : alvo.scope === "lead" || alvo.scope === "contact"
          ? ((TIPO_PADRAO[alvo.key] as Pick<CustomFieldDef, "type"> | undefined) ?? null)
          : null;
    if (alvo.key === "tags") {
      // Gravadas DEPOIS da validação de todas as operações (uma operação
      // inválida mais adiante não deixa etiqueta gravada pela metade).
      const lista = texto.split(",").map((t) => t.trim()).filter(Boolean);
      etiquetas.push({ escopo: alvo.scope === "lead" ? "lead" : "contact", op: op.op, lista });
      feitos.push(alvo.key);
      rotulos.push(rotuloDe(alvo));
      continue;
    }
    const r = aplicarOperacao(op.op, atual, texto, def as Pick<CustomFieldDef, "type" | "options"> | null);
    if (!r.ok) {
      return { ok: false, erro: `${r.erro}:${alvo.key}`, detalhe: { tipo: "field_op", campo: alvo.key } };
    }
    let valor = r.valor;
    if (alvo.scope === "lead" && alvo.key === "value_cents" && typeof valor === "number") valor = Math.round(valor);
    if (alvo.scope === "lead") patchLead[alvo.key] = valor;
    else if (alvo.scope === "lead_custom") customLead[alvo.key] = valor;
    else if (alvo.scope === "contact") patchContato[alvo.key] = valor;
    else customContato[alvo.key] = valor;
    feitos.push(alvo.key);
    rotulos.push(rotuloDe(alvo));
  }

  const colunaDoNegocio: { base?: string[]; final?: string[] } = {};
  for (const e of etiquetas) {
    const falha = await gravarOperacaoDeEtiqueta(c, e, colunaDoNegocio, lead, contato);
    if (falha) return { ok: false, erro: falha, detalhe: { tipo: "field_op", campo: "tags" } };
  }
  // Negócio SEM contato: a DIFERENÇA entre a lista simulada e a que ele tinha
  // (`tags_adicionar` / `tags_remover`). Se um contato for ligado entre a
  // leitura e a escrita, o handler grava no contato sem tirar nada dele.
  if (colunaDoNegocio.final && colunaDoNegocio.base) {
    const base = normalizarTags(colunaDoNegocio.base);
    const final = normalizarTags(colunaDoNegocio.final);
    const adicionar = final.filter((t) => !base.includes(t));
    const remover = base.filter((t) => !final.includes(t));
    if (adicionar.length > 0) patchLead.tags_adicionar = adicionar;
    if (remover.length > 0) patchLead.tags_remover = remover;
  }

  if (lead && (Object.keys(patchLead).length > 0 || Object.keys(customLead).length > 0)) {
    const gravado = await updateLeadHandler(
      c.admin,
      c.handler,
      lead.id,
      {
        ...patchLead,
        ...(Object.keys(customLead).length > 0 ? { custom_fields: customLead } : {}),
      } as Parameters<typeof updateLeadHandler>[3],
      { pularValorComVendas: true },
    );
    // Negócio com vendas registradas: o valor é a soma delas, e o histórico diz que esse campo não mudou.
    if ("value_cents" in patchLead && (gravado as { valor_pelas_vendas?: boolean } | null)?.valor_pelas_vendas) {
      pulados.push("value_cents");
    }
  }
  if (contato && (Object.keys(patchContato).length > 0 || Object.keys(customContato).length > 0)) {
    await patchContactHandler(c.admin, c.handler, contato.id, {
      ...patchContato,
      // O PATCH do contato SUBSTITUI custom_fields: mescla com o que já existe.
      ...(Object.keys(customContato).length > 0 ? { custom_fields: { ...contato.custom_fields, ...customContato } } : {}),
    } as Parameters<typeof patchContactHandler>[3]);
  }
  return {
    ok: true,
    detalhe: { tipo: "field_op", campos: feitos, rotulos, ...(pulados.length > 0 ? { pulados } : {}) },
  };
}

function contextoDe(admin: SupabaseClient, pedido: PedidoDeEfeito, agora: Date): Contexto {
  const { enrollment } = pedido;
  return {
    admin,
    org: enrollment.organization_id,
    pointerId: enrollment.pointer_id,
    versionId: enrollment.version_id,
    enrollmentId: enrollment.id,
    chave: pedido.chave,
    contatoId: enrollment.contact_id,
    fatos: pedido.fatos,
    vars: enrollment.vars ?? pedido.fatos?.vars,
    agora,
    avisosAte: Date.now() + PRAZO_DOS_AVISOS_MS,
    handler: {
      organization_id: enrollment.organization_id,
      actor: { type: "webhook_source", id: enrollment.pointer_id },
      requestId: `automacao:${enrollment.pointer_id}:${enrollment.id}:${pedido.chave}`,
    },
  };
}

export function criarExecutorDeEfeitos(
  admin: SupabaseClient,
  opts: {
    clock?: () => Date;
    /** Recarrega os fatos depois de uma ação que criou/moveu negócio (o passo seguinte do MESMO bloco vê o negócio novo). */
    recarregarFatos?: (pedido: PedidoDeEfeito, vars: Record<string, unknown>) => Promise<FatosDaAutomacao | null>;
    /** Organização suspensa (plataforma ou cobrança) não muda o CRM sozinha. Padrão: `organizacaoPodeProduzir`. */
    podeProduzir?: (organizationId: string) => Promise<boolean>;
    /** Teste: a rede do bloco "Requisição HTTP" (padrão: o fetch seguro de produção). */
    fetchHttp?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  } = {},
): ExecutorDeEfeitos {
  const clock = opts.clock ?? (() => new Date());
  const podeProduzir = opts.podeProduzir ?? ((org: string) => organizacaoPodeProduzir(admin, org));
  return {
    async executar(pedido): Promise<ResultadoDoEfeito> {
      const node: FlowNode = pedido.node;
      // Antes de qualquer leitura ou escrita: a execução que já estava na fila
      // quando a conta foi suspensa não age por ela.
      if (!(await podeProduzir(pedido.enrollment.organization_id))) {
        return { desfecho: { ok: false, erro: "organizacao_bloqueada" }, detalhes: [{ tipo: node.type }] };
      }
      const c = contextoDe(admin, pedido, clock());
      if (pedido.acao && (node.type === "message" || node.type === "question" || node.type === "wait")) {
        return executarConversa(c, node, pedido.acao, pedido.chave, (ops) => executarOperacoes(c, ops, true));
      }
      if (node.type === "field_op") {
        try {
          const r = await executarOperacoes(c, node.config.ops);
          return { desfecho: r.ok ? { ok: true } : { ok: false, erro: r.erro ?? "efeito_falhou" }, detalhes: [r.detalhe] };
        } catch (err) {
          return { desfecho: { ok: false, erro: codigoDoErro(err) }, detalhes: [{ tipo: "field_op" }] };
        }
      }
      if (ehNoDoInstagram(node)) return executarInstagram(c, node);
      if (node.type === "http_request") {
        return executarHttp(c, node, {
          ...(opts.fetchHttp ? { fetch: opts.fetchHttp } : {}),
          gravarCampos: (ops) => executarOperacoes(c, ops, true),
        });
      }
      if (node.type !== "crm_action") return { desfecho: { ok: false, erro: "efeito_falhou" } };

      const detalhes: Array<Record<string, unknown>> = [];
      let vars: Record<string, unknown> = {};
      let primeiroErro: string | undefined;
      for (const [indice, acao] of node.config.actions.entries()) {
        let passo: Passo;
        try {
          passo = await executarAcao(c, acao, indice);
        } catch (err) {
          const codigo = codigoDoErro(err);
          if (codigo === "plano_limite_atingido") await avisarLimiteDeLeadsAtingido(admin, c.org);
          passo = { ok: false, erro: codigo, detalhe: { tipo: acao.type } };
        }
        detalhes.push({ ...passo.detalhe, ok: passo.ok, ...(passo.erro ? { erro: passo.erro } : {}) });
        if (passo.vars) {
          vars = { ...vars, ...passo.vars };
          const todas = { ...(pedido.fatos?.vars ?? {}), ...vars };
          c.fatos = opts.recarregarFatos
            ? await opts.recarregarFatos(pedido, todas)
            : await carregarFatosDaAutomacao(admin, c.org, c.contatoId, todas);
        }
        if (!passo.ok) {
          primeiroErro ??= passo.erro ?? "efeito_falhou";
          if (node.config.on_error === "route") break;
        }
      }
      return {
        desfecho: primeiroErro ? { ok: false, erro: primeiroErro } : { ok: true },
        ...(Object.keys(vars).length > 0 ? { vars } : {}),
        detalhes,
      };
    },
  };
}
