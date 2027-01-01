/**
 * MCP tools sobre /api/v1/leads (Spec 11 §3.1, §3.2).
 *
 *  Read:
 *   - crm_list_leads
 *   - crm_get_lead
 *  Write:
 *   - crm_create_lead
 *   - crm_update_lead
 *   - crm_move_lead_stage  (sem mirror REST direto; reusa moveLeadHandler)
 *
 * Write tools exigem role>=manager + scope mcp:write (gate no server core).
 */
import { FalhaInternaError } from "@/lib/mcp/falha-interna";
import { z } from "zod";

import {
  listLeadsHandler,
  countLeadsHandler,
  getLeadHandler,
  createLeadHandler,
  updateLeadHandler,
  moveLeadHandler,
  retomarLeadHandler,
  recusaPessoalNaEscrita,
} from "@/app/api/v1/leads/_handler";
import { createLeadSchema, updateLeadSchema } from "@/lib/schemas/leads";
import { objetoComTeto, tagsDeLeadComTeto } from "@/lib/schemas/tetos";
import { conferirCamposPersonalizados } from "../conferencia-de-campos";
import { proporCamposDoNegocio } from "@/lib/leads/proposta-de-campos-por-documento";
import { audit } from "@/lib/audit";
import {
  AVISO_DE_REMOCAO_RECUSADA,
  aplicarEtiquetas,
  avisosDaRegua,
  separarListaDaIa,
  separarRemocaoDaIa,
  sugerirEtiquetasDaIa,
} from "@/lib/tags/aplicar-etiquetas";
import { guardServiceEffect } from "@/lib/atendimento/fronteira-server";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import { normalizarTag, normalizarTags } from "@/lib/contacts/tag-normalizada";
import { donoEsperado } from "../dono-esperado";
import { resolveUserNames } from "./_users";
import type { McpContext, McpToolDefinition } from "../types";
import { ApiError } from "@/lib/api/types";
import { logger } from "@/lib/logger";
import { pessoasDoNegocioParaIa, type PessoaDoNegocioParaIa } from "@/lib/leads/contatos-relacionados";
import { chavesForaDaIaDaOrganizacao, chavesRestritasDaOrganizacao } from "@/lib/campos/chaves-restritas";
import { chaveEhRestrita, leitorVeCamposRestritos, recortarLinha, type LeitorDosCampos } from "@/lib/campos/recorte-por-papel";

/**
 * A recusa ÚNICA das leituras de negócio durante um turno: negócio de outro
 * cliente, inexistente, de outra organização ou sem contato ligado recebem
 * este MESMO objeto — um uuid não vira oráculo de existência.
 */
const NEGOCIO_FORA_DA_CONVERSA = {
  permitido: false,
  motivo: "fora_da_conversa",
  mensagem:
    "esta conversa é com outra pessoa — um negócio que não é deste cliente não é seu para ver; " +
    "siga a conversa com quem está falando.",
} as const;

/**
 * A recusa de pessoal na ficha de negócio (spec 21, etapa 12).
 *
 * `getLeadHandler` responde 404 tanto para "não existe" quanto para "é de
 * pessoal" (igual à conversa). Só no 404 esta leitura diagnóstica distingue —
 * e o motivo honesto passa na frente do genérico de fora-da-conversa.
 */
const NEGOCIO_CONTATO_PESSOAL = {
  permitido: false,
  motivo: "contato_pessoal",
  mensagem:
    "este negócio é de um contato marcado como pessoal — fora da operação: não leia " +
    "nem escreva aqui; siga a conversa com quem está falando.",
} as const;

async function recusaSeLeadDePessoal(
  ctx: McpContext,
  leadId: string,
): Promise<typeof NEGOCIO_CONTATO_PESSOAL | null> {
  const { data: lead } = await ctx.supabase
    .from("crm_leads")
    .select("contact_id")
    .eq("organization_id", ctx.organizationId)
    .eq("id", leadId)
    .maybeSingle();
  const contactId = (lead as { contact_id?: string | null } | null)?.contact_id;
  if (!contactId) return null;
  const { data: contato } = await ctx.supabase
    .from("contacts")
    .select("is_personal")
    .eq("organization_id", ctx.organizationId)
    .eq("id", contactId)
    .maybeSingle();
  return (contato as { is_personal?: boolean } | null)?.is_personal === true
    ? NEGOCIO_CONTATO_PESSOAL
    : null;
}

/**
 * A unidade de `value_cents` DITA AO MODELO. O negócio guarda o valor × 100 em
 * QUALQUER moeda — inclusive guarani, que não tem centavo (ver
 * `formatValorDoNegocio` em `lib/money.ts`) —, e o catálogo não: `preco_cents`
 * vem em unidades da moeda. Sem esta linha a conversão dependia só do prompt de
 * cada organização, e um prompt que esquecesse gravava o pedido cem vezes menor.
 */
const VALOR_DO_NEGOCIO =
  "valor do negócio × 100, em QUALQUER moeda (também guarani): R$ 249,90 → 24990; ₲125.000 → 12500000. " +
  "O preço do catálogo (preco_cents) NÃO segue esta régua em moeda sem centavos: multiplique por 100.";

/**
 * A MENSALIDADE, e por que ela NÃO é o `value_cents` (fatia 1 da #3602).
 *
 * Num negócio de setup + mensalidade o `value_cents` guarda SÓ o setup. Somar a
 * mensalidade nele (ou mandá-la no lugar dele) é o erro que a issue descreve: o
 * card passa a mostrar um número que ninguém sabe separar, e o painel não
 * consegue dizer quanto entra todo mês. A régua de centavos é a mesma do valor
 * único — é dinheiro de negócio, ×100 em qualquer moeda.
 */
const VALOR_RECORRENTE =
  "mensalidade × 100, separada do valor único (setup NUNCA entra aqui): R$ 500/mês → 50000.";

/** Os três campos que o agente pode escrever — e que a leitura devolve. */
const RECORRENCIA = {
  recurring_value_cents: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(VALOR_RECORRENTE),
  recurring_period: z
    .literal("monthly")
    .optional()
    .describe("Periodicidade da recorrência: hoje só 'monthly'. Omitida com mensalidade presente, nasce mensal."),
  recurring_months: z
    .number()
    .int()
    .min(1)
    .max(600)
    .optional()
    .describe("Duração do contrato em meses. Omitida = sem prazo (não é 12)."),
};

/**
 * Enriquece rows de lead com os campos de governança aditivos (G6-03):
 * `owner_user_name` (só o nome — LGPD) e `stage` ({ id, name }, o label legível
 * que o get_lead_context compõe). owner_user_id, stage_id, status e tags[] já
 * vêm na row (`select *`); nada existente muda. Dedupe de owners e stages —
 * sem N+1 numa listagem.
 */
/**
 * 1015: campo NÃO PÚBLICO não sai pelo MCP para o agente de IA (nunca: o que ele lê pode ir ao
 * cliente pelo WhatsApp) nem para token abaixo de admin. Sem conseguir ler quais chaves são
 * restritas, o `custom_fields` inteiro fica de fora (falha fechada).
 */
async function recortarLeadsDoMcp<T>(ctx: McpContext, leads: T[]): Promise<T[]> {
  const leitor: LeitorDosCampos = ctx.actor.type === "ai_agent" ? "ia" : ctx.role;
  if (leads.length === 0 || leitorVeCamposRestritos(leitor)) return leads;
  // 1053 ("A IA pode ler este campo"): para o agente de IA o corte soma, às restritas, os campos que
  // a organização deixou desmarcados — em TODA resposta de negócio do turno (lista, leitura e as
  // escritas, que devolvem a linha inteira). Token de pessoa segue só com o corte por papel.
  const lidas =
    leitor === "ia"
      ? await chavesForaDaIaDaOrganizacao(ctx.supabase, ctx.organizationId, ctx.requestId)
      : await chavesRestritasDaOrganizacao(ctx.supabase, ctx.organizationId, ctx.requestId);
  return leads.map((lead) => {
    if (lidas.ok) return recortarLinha(lead, lidas.chaves, leitor);
    if (!lead || typeof lead !== "object" || !("custom_fields" in lead)) return lead;
    const { custom_fields: _fora, ...resto } = lead as Record<string, unknown>;
    void _fora;
    return resto as T;
  });
}

async function recortarLeadDoMcp<T>(ctx: McpContext, lead: T): Promise<T> {
  const [recortado] = await recortarLeadsDoMcp(ctx, [lead]);
  return recortado as T;
}

async function enrichLeads(
  ctx: McpContext,
  leads: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  if (leads.length === 0) return leads;
  return recortarLeadsDoMcp(ctx, await enriquecerLeads(ctx, leads));
}

async function enriquecerLeads(
  ctx: McpContext,
  leads: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {

  const names = await resolveUserNames(
    ctx.supabase,
    leads.map((l) => l.owner_user_id as string | null),
  );

  const stageIds = [
    ...new Set(leads.map((l) => l.stage_id).filter((id): id is string => Boolean(id))),
  ];
  const stageById = new Map<string, { id: string; name: string }>();
  if (stageIds.length > 0) {
    const { data } = await ctx.supabase
      .from("crm_stages")
      .select("id, name")
      .eq("organization_id", ctx.organizationId)
      .in("id", stageIds);
    for (const s of (data ?? []) as Array<{ id: string; name: string }>) {
      stageById.set(s.id, { id: s.id, name: s.name });
    }
  }

  return leads.map((l) => ({
    ...l,
    owner_user_name: l.owner_user_id
      ? (names.get(l.owner_user_id as string) ?? null)
      : null,
    stage: l.stage_id ? (stageById.get(l.stage_id as string) ?? null) : null,
  }));
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

const listInputShape = {
  pipeline_id: z.string().uuid().optional(),
  stage_id: z.string().uuid().optional(),
  status: z.enum(["open", "won", "lost"]).optional(),
  owner_user_id: z.string().uuid().optional(),
  contact_id: z.string().uuid().optional().describe("Opcional. Só os negócios deste contato."),
  /** `lost_reason` exato do negócio perdido (issue #1537). */
  lost_reason: z.string().min(1).max(500).optional(),
  /**
   * Categoria do motivo de perda (issue #1537) — resolve pela mesma régua do
   * relatório "Perdas" (`motivosDaCategoria`). Recomendado junto com
   * `pipeline_id`: sem escopo de funil a lista é a união dos funis da org.
   */
  lost_reason_category: z.string().min(1).max(40).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
};

export const crmListLeads: McpToolDefinition<typeof listInputShape> = {
  name: "crm_list_leads",
  description:
    "Lista leads do CRM filtrando por pipeline, stage, status, owner e contato (contact_id). Cursor base64 para paginação. " +
    "Governança por lead: owner_user_id + owner_user_name (só o nome do dono, sem email/telefone), stage ({ id, name } legível além do stage_id) e tags[]." +
    " Em conversa de atendimento, lista apenas os negócios do contato desta conversa.",
  inputSchema: listInputShape,
  recusaAterroDeFora: ["contact_id"],
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const result = await listLeadsHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      {
        pipeline_id: input.pipeline_id,
        stage_id: input.stage_id,
        status: input.status,
        owner_user_id: input.owner_user_id,
        lost_reason: input.lost_reason,
        lost_reason_category: input.lost_reason_category,
        // Escopo do turno NA CONSULTA, antes do limite: filtrar a página depois
        // esconderia negócios do próprio cliente que caíssem fora dela. No turno
        // ele vence o `contact_id` do argumento: o modelo não escolhe o cliente.
        contact_id: ctx.contatoDoTurno ?? input.contact_id,
        limit: input.limit,
        cursor: input.cursor,
      },
    );
    return {
      leads: await enrichLeads(ctx, result.leads),
      cursor: result.cursor,
      has_more: result.has_more,
    };
  },
};

// ---------------------------------------------------------------------------
// count
// ---------------------------------------------------------------------------
const countInputShape = {
  pipeline_id: z.string().uuid().optional(),
  stage_id: z.string().uuid().optional(),
  status: z.enum(["open", "won", "lost"]).optional(),
  por_etapa: z.boolean().optional(),
};

export const crmCountLeads: McpToolDefinition<typeof countInputShape> = {
  name: "crm_count_leads",
  description:
    "Conta leads por pipeline, stage e status e devolve só números (total e, sem filtro de status, o total por status), nunca nomes de leads (por_etapa traz só stage_id). " +
    "Para 'quantos leads?', use esta em vez de paginar crm_list_leads. Com por_etapa=true (exige pipeline_id) devolve também o total de cada etapa do funil. Durante a conversa com um cliente, conta só os negócios desse cliente. " +
    "Acima de 10.000 negócios os números são estimativa (aproximado: true); por_etapa conta no máximo 50 etapas (por_etapa_cortado: true quando o funil tem mais).",
  inputSchema: countInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    return countLeadsHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      {
        pipeline_id: input.pipeline_id,
        stage_id: input.stage_id,
        status: input.status,
        por_etapa: input.por_etapa,
        // Mesmo escopo do turno da listagem, no WHERE.
        contact_id: ctx.contatoDoTurno,
      },
    );
  },
};

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

const getInputShape = {
  lead_id: z.string().uuid(),
};

export const crmGetLead: McpToolDefinition<typeof getInputShape> = {
  name: "crm_get_lead",
  description:
    "Retorna um lead pelo UUID. Inclui pipeline_id, stage_id, status, owner. " +
    "Governança: owner_user_id + owner_user_name (só o nome, sem email/telefone), stage ({ id, name } legível) e tags[]." +
    " Em conversa de atendimento, só abre negócio do contato desta conversa." +
    " contatos_relacionados: as outras pessoas ligadas ao negócio (nome e papel, ex.: cônjuge, quem paga); não são o cliente desta conversa." +
    " Servem só de contexto interno: NUNCA revele ao cliente o nome, o papel ou a existência dessas pessoas." +
    " Só reconheça alguém da lista quando o próprio cliente citar essa pessoa primeiro na conversa.",
  inputSchema: getInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const doTurno = ctx.contatoDoTurno;
    let lead: Record<string, unknown> | null = null;
    try {
      lead = await getLeadHandler(
        ctx.supabase,
        {
          organization_id: ctx.organizationId,
          actor: ctx.actor,
          requestId: ctx.requestId,
        },
        input.lead_id,
      );
    } catch (e: unknown) {
      // Com turno, o `404` vira a MESMA recusa do negócio de outro cliente.
      if (!(e instanceof ApiError) || e.status !== 404) throw e;
      // ...exceto quando o negócio EXISTE e é de pessoal: motivo honesto nos
      // dois ingressos. Diagnóstico só neste 404 — fora dele, nada muda.
      const recusa = await recusaSeLeadDePessoal(ctx, input.lead_id);
      if (recusa) return recusa;
      if (!doTurno) throw e;
      lead = null;
    }
    if (doTurno && (!lead || lead.contact_id !== doTurno)) return NEGOCIO_FORA_DA_CONVERSA;
    if (!lead) throw new Error("not_found");
    if ((lead as { organization_id?: string }).organization_id !== ctx.organizationId) {
      // Defesa em profundidade — service-role bypassa RLS.
      throw new Error("not_found");
    }
    const [enriched] = await enrichLeads(ctx, [lead]);
    return { lead: enriched, contatos_relacionados: await pessoasDoNegocio(ctx, input.lead_id, lead) };
  },
};

/**
 * AS OUTRAS PESSOAS DO NEGÓCIO (#1506) — o cônjuge, quem paga — para o agente.
 *
 * Só roda DEPOIS das guardas de `crm_get_lead`: a organização do negócio já foi
 * conferida (contra a do token/ator, nunca de argumento), o negócio de contato
 * pessoal já saiu e, em turno de atendimento, o negócio já provou ser do
 * contato da conversa. Nos caminhos de recusa a função nem é chamada.
 *
 * SEM CONTATO DO TURNO, SÓ PESSOA E CHAVE DE API RECEBEM A LISTA: dado de
 * terceiro só vai à IA amarrado à conversa que ela atende. Token de pessoa
 * (MCP externo) segue com as guardas da ferramenta (org, papel, "só os meus").
 *
 * A regra de leitura é a da rota da tela (`lib/leads/contatos-relacionados`),
 * recortada: só nome e papel, sem anonimizado nem pessoal. Falhar NÃO derruba o
 * negócio — as pessoas são complemento; o log guarda o motivo, sem nome nem papel.
 */
async function pessoasDoNegocio(
  ctx: McpContext,
  leadId: string,
  lead: Record<string, unknown>,
): Promise<PessoaDoNegocioParaIa[]> {
  // LISTA DE PERMISSÃO, não de recusa: um tipo de ator novo nasce sem a lista.
  // Com contato do turno, o negócio tem de ser dele (qualquer ator); sem turno,
  // só pessoa (`user`) e chave de API (`api_token`) recebem.
  const doTurno = ctx.contatoDoTurno;
  if (doTurno) {
    if (lead.contact_id !== doTurno) return [];
  } else if (ctx.actor.type !== "user" && ctx.actor.type !== "api_token") {
    return [];
  }
  let erro: string;
  try {
    const lidas = await pessoasDoNegocioParaIa(ctx.supabase, {
      organizationId: ctx.organizationId,
      leadId,
    });
    if (lidas.ok) return lidas.data;
    erro = lidas.error.message;
  } catch (e: unknown) {
    erro = e instanceof Error ? e.message : String(e);
  }
  logger.warn("crm_get_lead: contatos relacionados não lidos", { requestId: ctx.requestId, error: erro });
  return [];
}

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

const createInputShape = {
  pipeline_id: z.string().uuid(),
  stage_id: z.string().uuid(),
  title: z.string().min(2).max(200),
  description: z.string().max(2000).optional(),
  contact_id: z.string().uuid().optional(),
  value_cents: z.number().int().nonnegative().optional().describe(VALOR_DO_NEGOCIO),
  ...RECORRENCIA,
  currency: z.string().length(3).optional(),
  owner_user_id: z.string().uuid().optional(),
  /** 0070: o agente pode nascer dono do negócio que ele mesmo abriu. */
  owner_agent_id: z.string().uuid().optional(),
  expected_close_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  tags: tagsDeLeadComTeto.optional(),
  source: z.string().optional(),
  /**
   * Os campos que o DONO declarou em `pipeline.settings.fields` (#2297).
   *
   * Sem esta chave a ferramenta não tem como criar um negócio numa etapa
   * exigente nem quando o agente JÁ SABE o valor: `z.object` descarta a chave
   * que não declarou, o valor morria antes do `createLeadHandler` — quem
   * pergunta a régua —, e a recusa (422 `required_fields_missing`) acontecia
   * sem que houvesse como evitá-la. Mesmo desenho do `crm_update_lead`, que já
   * declarava a chave; o schema de criação do REST continua sem ela porque lá
   * ela é gerida pelo servidor (o valor entra por fora do `parse`, no handler).
   */
  custom_fields: z.record(z.string(), z.unknown()).optional(),
};

export const crmCreateLead: McpToolDefinition<typeof createInputShape> = {
  name: "crm_create_lead",
  description:
    "Cria um lead no pipeline informado. Use após qualificar um contato. Position é gerenciado pelo servidor. " +
    "Etiquetas (`tags`) de agente de IA seguem a régua do crm_manage_tags: as não marcadas ia_aplica viram sugestão.",
  inputSchema: createInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const parsed = createLeadSchema.parse({
      pipeline_id: input.pipeline_id,
      stage_id: input.stage_id,
      title: input.title,
      description: input.description ?? null,
      contact_id: input.contact_id ?? null,
      value_cents: input.value_cents ?? null,
      // A mensalidade viaja SEPARADA do valor único (fatia 1 da #3602). Sem
      // estas três linhas o `createLeadSchema.parse` abaixo descartaria as
      // chaves em silêncio — o agente criaria o negócio de setup + mensalidade
      // com metade do contrato, e nada falharia.
      recurring_value_cents: input.recurring_value_cents ?? null,
      recurring_period: input.recurring_period,
      recurring_months: input.recurring_months ?? null,
      // Ausente, a moeda é a da organização (`createLeadHandler` a lê): um
      // literal "BRL" aqui fazia o agente criar em real numa empresa em euro.
      currency: input.currency,
      owner_user_id: input.owner_user_id ?? null,
      owner_agent_id: input.owner_agent_id ?? null,
      expected_close_date: input.expected_close_date ?? null,
      tags: input.tags ?? [],
      source: input.source ?? "ai_agent",
    });
    // "IA aplica sozinha" (1046) também aqui: sem isto o agente punha pela
    // criação a etiqueta que o `crm_manage_tags` só sugeriria.
    const regua =
      ctx.actor.type === "ai_agent" && parsed.tags.length > 0
        ? await separarListaDaIa(ctx.supabase, ctx.organizationId, parsed.tags, [])
        : null;
    if (regua) parsed.tags = regua.lista;
    // #2234 na CRIAÇÃO (#2302): a mesma conferência do `crm_update_lead`. Sem
    // ela, a chave nova deixava a IA cumprir a régua da etapa com um valor que
    // o cliente não disse. O campo recusado sai do insert; se a etapa o exige,
    // a régua devolve o 422 — coerente: o cliente não disse.
    const conferencia = await conferirCamposPersonalizados(
      ctx,
      { pipelineId: input.pipeline_id },
      input.custom_fields,
    );
    const custom_fields = conferencia.custom_fields ?? input.custom_fields;
    const avisos: string[] = [];
    const lead = await createLeadHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
        avisos,
      },
      // `custom_fields` entra POR FORA do `createLeadSchema.parse`, de
      // propósito: o schema de criação aceita a chave desde #3038, mas o parse
      // acima não a repassa, porque o valor que vale é o que sai de
      // `conferirCamposPersonalizados` (sem os campos recusados). É a interseção
      // que o webhook de captação também monta. Sem isto o argumento do agente
      // morria aqui dentro, antes da régua que ele precisa satisfazer (#2297,
      // caminho 2).
      {
        ...parsed,
        ...(custom_fields === undefined ? {} : { custom_fields }),
      },
    );
    const etiquetas = await concluirReguaDoLead(ctx, (lead as { id: string }).id, regua);
    return {
      lead: await recortarLeadDoMcp(ctx, lead),
      ...(avisos.length > 0 ? { avisos } : {}),
      ...etiquetas,
      ...(conferencia.recusados.length > 0
        ? {
            campos_nao_gravados: conferencia.recusados,
            erro_de_ensino: conferencia.recusados.map((r) => r.mensagem).join(" "),
          }
        : {}),
    };
  },
};

/**
 * Depois que o handler aceitou a escrita: as etiquetas desmarcadas viram sugestão
 * no negócio, e o modelo recebe o que foi sugerido e o que foi recusado — nunca
 * pode dizer ao cliente que marcou o que só sugeriu.
 */
async function concluirReguaDoLead(
  ctx: McpContext,
  leadId: string,
  regua: { sugerir: string[]; recusar: string[] } | null,
): Promise<Record<string, unknown>> {
  if (!regua || (regua.sugerir.length === 0 && regua.recusar.length === 0)) return {};
  const s = await sugerirEtiquetasDaIa({
    supabase: ctx.supabase,
    organizationId: ctx.organizationId,
    requestId: ctx.requestId,
    actor: ctx.actor,
    apiTokenId: ctx.apiTokenId,
    alvo: "lead",
    alvoId: leadId,
    tags: regua.sugerir,
  });
  return {
    etiquetas_sugeridas: s.sugeridas,
    etiquetas_recusadas: regua.recusar,
    ...(s.recusadasPelaEquipe.length > 0 ? { etiquetas_recusadas_pela_equipe: s.recusadasPelaEquipe } : {}),
    ...(s.aplicadasSemFila.length > 0 ? { etiquetas_aplicadas: s.aplicadasSemFila } : {}),
    ...avisosDaRegua({ sugeridas: s.sugeridas, recusadas: regua.recusar, recusadasPelaEquipe: s.recusadasPelaEquipe }),
  };
}

// ---------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------

const updateInputShape = {
  lead_id: z.string().uuid(),
  title: z.string().min(2).max(200).optional(),
  description: z.string().max(2000).optional(),
  contact_id: z.string().uuid().optional(),
  value_cents: z.number().int().nonnegative().optional().describe(VALOR_DO_NEGOCIO),
  ...RECORRENCIA,
  currency: z.string().length(3).optional(),
  owner_user_id: z.string().uuid().optional(),
  /** 0070: transferir o negócio para (ou de) um agente — passa pelo mesmo helper. */
  owner_agent_id: z.string().uuid().optional(),
  /** O responsável que o chamador viu; conferido pelo handler no próprio UPDATE, nunca gravado. */
  expected_owner_user_id: donoEsperado("expected_owner_user_id", "owner_conflict"),
  expected_close_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  tags: tagsDeLeadComTeto.optional(),
  /**
   * Os campos que o DONO declarou em `pipeline.settings.fields`.
   *
   * Faltava aqui, e só aqui: `updateLeadSchema` já aceita a chave, o
   * `updateLeadHandler` já faz o merge com o que existe, e a mudança já vira
   * atividade na linha do tempo ("os campos personalizados"). Como o handler
   * monta `{...rest}` a partir DESTE shape, e `z.object` descarta chave que não
   * declarou, o valor morria antes de chegar ao schema que o aceitaria.
   *
   * Efeito da ausência: o produto deixa criar até 50 campos por funil, desenha
   * todos na ficha do lead — e nenhum agente conseguia preencher um. Quem
   * modelou o funil no vocabulário do próprio nicho recebia a IA como leitora,
   * nunca como escrivã.
   */
  custom_fields: objetoComTeto.optional(),
};

export const crmUpdateLead: McpToolDefinition<typeof updateInputShape> = {
  name: "crm_update_lead",
  description:
    "Atualiza campos editáveis de um lead. Stage transitions são via crm_move_lead_stage; status é gerenciado por triggers. " +
    "Etiquetas (`tags`, lista inteira) de agente de IA seguem a régua do crm_manage_tags: as acrescentadas não marcadas ia_aplica viram sugestão. " +
    "Em negócio com contato, a lista do agente de IA só acrescenta (as etiquetas moram no contato); para tirar uma etiqueta, use crm_manage_tags com remove " +
    "(o agente de IA só tira as marcadas ia_aplica).",
  inputSchema: updateInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { lead_id, ...rest } = input;
    const parsed = updateLeadSchema.parse(rest);
    // #2234 — a IA só grava o que o CLIENTE disse. A conferência vale só para a
    // origem do agente de IA (tela, API de terceiros e automação passam por
    // aqui sem nenhuma leitura): o degrau 1 confere número, data, e-mail e
    // dinheiro em código, o degrau 2 pergunta ao Jev o que sobrou, e o que o
    // cliente não disse volta como ERRO DE ENSINO para o modelo, com os outros
    // campos da mesma chamada seguindo gravando (`lib/mcp/conferencia-de-campos`).
    const conferencia = await conferirCamposPersonalizados(ctx, { leadId: lead_id }, parsed.custom_fields);
    // "IA aplica sozinha" (1046): `tags` aqui é a lista INTEIRA. O que ela
    // acrescenta passa pela mesma régua do `crm_manage_tags`; o que ela tira sai
    // direto. Negócio que não é desta organização: segue sem régua e o handler
    // devolve o 404 de sempre.
    //
    // Negócio COM contato (parte 2b — a etiqueta mora no contato): a base é a
    // lista EFETIVA (contato + negócio), e a lista da IA só ACRESCENTA. O PATCH
    // compara com a efetiva e tiraria do contato tudo o que a IA não repetiu —
    // inclusive o que ela nunca viu. Para tirar, `crm_manage_tags` com `remove`.
    //
    // Escrita (B3): a lista NÃO passa pelo handler, que a compararia com a
    // efetiva. Sai de `parsed` e vai, depois do handler, por `aplicarEtiquetas`
    // como `adicionar` — o módulo do contato acrescenta só o que falta, com o
    // teto, o audit e a timeline da IA. Contato trocado nesta chamada: o
    // handler já só acrescenta, e a lista segue por ele.
    let regua: Awaited<ReturnType<typeof separarListaDaIa>> | null = null;
    let acrescentarNoContato: string[] | null = null;
    let contatoDoNegocio: string | null = null;
    let remocoesRecusadas: string[] = [];
    if (ctx.actor.type === "ai_agent" && parsed.tags !== undefined) {
      const { data: atual, error: atualErr } = await ctx.supabase
        .from("crm_leads")
        .select("tags, contact_id")
        .eq("id", lead_id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();
      if (atualErr) throw new FalhaInternaError(atualErr.message);
      if (atual) {
        const linha = atual as { tags?: string[] | null; contact_id?: string | null };
        contatoDoNegocio = linha.contact_id ?? null;
        let efetivas: string[] | null = null;
        if (linha.contact_id) {
          const { data: contato, error: contatoErr } = await ctx.supabase
            .from("contacts")
            .select("tags")
            .eq("id", linha.contact_id)
            .eq("organization_id", ctx.organizationId)
            .maybeSingle();
          if (contatoErr) throw new FalhaInternaError(contatoErr.message);
          // Contato que não se lê nesta organização: o negócio segue como sem
          // contato (o mesmo critério de `alterarEtiquetasPeloNegocio`).
          if (contato) {
            efetivas = etiquetasEfetivas((contato as { tags?: string[] | null }).tags ?? null, linha.tags ?? []);
          }
        }
        regua = await separarListaDaIa(ctx.supabase, ctx.organizationId, parsed.tags, efetivas ?? linha.tags ?? []);
        const mesmoContato = parsed.contact_id === undefined || parsed.contact_id === linha.contact_id;
        if (efetivas && mesmoContato) {
          acrescentarNoContato = normalizarTags(regua.lista);
          delete parsed.tags;
        } else if (efetivas) {
          parsed.tags = normalizarTags([...efetivas, ...regua.lista]);
        } else {
          // Negócio SEM contato (ou com contato ilegível): a lista inteira vai à
          // coluna do negócio. O que ela TIRA passa pela régua de remoção da IA
          // (a mesma do `crm_manage_tags`): com a régua ativa, só sai a marcada
          // "IA aplica sozinha"; a desmarcada fica no negócio e volta recusada.
          const naLista = new Set(normalizarTags(regua.lista));
          const removidas = normalizarTags(linha.tags ?? []).filter((t) => !naLista.has(t));
          const remocao = await separarRemocaoDaIa(ctx.supabase, ctx.organizationId, removidas);
          remocoesRecusadas = remocao.recusadas;
          const ficam = new Set(remocao.recusadas);
          parsed.tags = [...regua.lista, ...(linha.tags ?? []).filter((t) => ficam.has(normalizarTag(t)))];
        }
      }
    }
    const corpo = conferencia.custom_fields === undefined ? parsed : { ...parsed, custom_fields: conferencia.custom_fields };
    const handlerCtx = { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId };
    // Chamada só de etiquetas: sem campo nenhum, o handler não é chamado (não
    // há edição a auditar); a leitura devolve o negócio.
    const soEtiquetas = acrescentarNoContato !== null && Object.values(corpo).every((v) => v === undefined);
    let lead = soEtiquetas
      ? await getLeadHandler(ctx.supabase, handlerCtx, lead_id)
      : await updateLeadHandler(ctx.supabase, handlerCtx, lead_id, corpo).catch((err: unknown) => {
          // Pelo MCP só chega o texto do erro: o conflito vai como código estável,
          // igual ao `assignment_conflict` da conversa.
          if (err instanceof ApiError && err.code === "owner_conflict") throw new Error("owner_conflict");
          throw err;
        });
    if (acrescentarNoContato !== null && acrescentarNoContato.length > 0) {
      if (soEtiquetas) {
        // Sem o handler, as guardas dele correm aqui: o turno ainda vale e o
        // contato não é pessoal (spec 21) — o mesmo que o PATCH faria.
        await guardServiceEffect();
        await recusaPessoalNaEscrita(ctx.supabase, handlerCtx, contatoDoNegocio);
      }
      const { tags } = await aplicarEtiquetas({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        requestId: ctx.requestId,
        actor: ctx.actor,
        apiTokenId: ctx.apiTokenId,
        alvo: "lead",
        alvoId: lead_id,
        adicionar: acrescentarNoContato,
        remover: [],
        via: "mcp",
      });
      // A resposta mostra a lista EFETIVA depois da escrita.
      lead = { ...lead, tags };
    }
    const etiquetas = await concluirReguaDoLead(ctx, lead_id, regua);
    return {
      lead: await recortarLeadDoMcp(ctx, lead),
      ...etiquetas,
      ...(remocoesRecusadas.length > 0
        ? { remocoes_recusadas: remocoesRecusadas, aviso_remocao: AVISO_DE_REMOCAO_RECUSADA }
        : {}),
      ...(conferencia.recusados.length > 0
        ? {
            campos_nao_gravados: conferencia.recusados,
            erro_de_ensino: conferencia.recusados.map((r) => r.mensagem).join(" "),
          }
        : {}),
    };
  },
};

// ---------------------------------------------------------------------------
// move stage
// ---------------------------------------------------------------------------

const moveInputShape = {
  lead_id: z.string().uuid(),
  to_stage_id: z.string().uuid(),
  position_in_stage: z.number().finite().optional(),
  reason: z.string().max(500).optional(),
  /**
   * O motivo do ganho, quando o destino fecha o negócio como ganho (issue #1536).
   * Obrigatório só se o funil ligar `won_reason_required`; sem lista cadastrada
   * o texto é livre. A recusa (`required_fields_missing` /
   * `won_reason_invalid`) volta como erro da tool, e o modelo pergunta ao
   * cliente ou passa para o humano — nunca move calado.
   */
  won_reason: z.string().max(500).optional(),
  /**
   * O motivo da perda, quando o destino é etapa de perda (issue #917). O banco
   * confere contra o vocabulário (canônico + lista da organização + legado do funil, 1021) e
   * recusa a perda sem ele. O `moveLeadHandler` já aceitava; a tool descartava.
   * Sem `.min(1)`: motivo em branco é tratado em lib/leads/motivo-da-perda.ts como
   * ausente — a mesma régua do moveLeadSchema e do won_reason; string vazia
   * morrendo no zod daria uma mensagem diferente da recusa de negócio.
   */
  lost_reason: z.string().max(500).optional(),
};

export const crmMoveLeadStage: McpToolDefinition<typeof moveInputShape> = {
  name: "crm_move_lead_stage",
  description:
    "Move um lead para outro stage dentro do MESMO pipeline. Audit registra from/to stage e reason. " +
    "Mover para uma etapa de perda exige lost_reason, com um motivo do vocabulário do funil. " +
    // "use clone" apontava para uma porta que o agente NÃO tem: não existe tool
    // de clone em lib/mcp/tools/, e ele não faz HTTP autenticado por cookie de
    // sessão. Instrução que não pode ser cumprida faz o modelo prometer ao
    // cliente uma ação que nunca acontece — o mesmo defeito da #922, do outro
    // lado. A tool de clone é fatia própria; até lá, a saída honesta é o humano.
    "Levar o negócio para OUTRO funil é proibido aqui e ainda não é uma ferramenta sua: " +
    "não prometa ao cliente que você vai mudar o funil — diga que vai passar para a equipe.",
  inputSchema: moveInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const lead = await moveLeadHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      input.lead_id,
      {
        to_stage_id: input.to_stage_id,
        position_in_stage: input.position_in_stage,
        reason: input.reason,
        won_reason: input.won_reason,
        lost_reason: input.lost_reason,
      },
    );
    return { lead: await recortarLeadDoMcp(ctx, lead) };
  },
};


// ---------------------------------------------------------------------------
// retomar como novo negócio (issue #1538)
// ---------------------------------------------------------------------------

const retomarInputShape = {
  lead_id: z.string().uuid(),
  /**
   * A etapa da NOVA tentativa, no MESMO funil do negócio original. Sem ela o
   * handler escolhe a primeira etapa aberta do funil.
   */
  stage_id: z.string().uuid().optional(),
};

export const crmRetomarLead: McpToolDefinition<typeof retomarInputShape> = {
  name: "crm_retomar_lead",
  description:
    "Retoma um negócio ENCERRADO (perdido ou ganho) como um negócio NOVO no mesmo funil, com o mesmo contato, " +
    "source='retomada' e retomado_de_lead_id apontando para o original — que NÃO é alterado (status e motivo ficam intactos). " +
    "É o que fazer quando o cliente volta depois de uma venda fechada e a equipe quer uma nova tentativa registrada: " +
    "em funis com reabertura 'novo_negocio', o crm_move_lead_stage devolve 409 reabertura_cria_novo e esta é a porta que resolve. " +
    "O negócio original precisa estar encerrado; um negócio ABERTO é recusado (reabertura_lead_aberto).",
  inputSchema: retomarInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const lead = await retomarLeadHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      input.lead_id,
      { stage_id: input.stage_id },
    );
    return { lead: await recortarLeadDoMcp(ctx, lead) };
  },
};

// ---------------------------------------------------------------------------
// crm_propose_lead_fields_from_document — o voucher lido vira proposta (#3316)
// ---------------------------------------------------------------------------

const camposDoDocumentoShape = {
  lead_id: z.string().uuid(),
  /**
   * O documento ANEXADO AO NEGÓCIO de onde vieram os valores, quando houver —
   * `crm_lead_attachments.id` (a rota de anexos do card). Opcional porque o
   * documento pode ainda estar só na conversa; o `attachment_id` é a ponte que
   * a revisão usa para abrir o arquivo ao lado do trecho.
   */
  attachment_id: z.string().uuid().optional(),
  campos: z
    .array(
      z.object({
        campo: z
          .string()
          .min(1)
          .max(40)
          .describe("A chave do campo NO FUNIL do negócio (pipeline.settings.fields)."),
        valor: z.string().min(1).max(2000).describe("O valor lido no documento, como texto."),
        trecho: z
          .string()
          .max(500)
          .optional()
          .describe("O trecho do documento de onde o valor veio. SEM trecho a proposta é recusada."),
      }),
    )
    .min(1)
    .max(25),
};

/**
 * ⚠️ Esta ferramenta NÃO grava o card — com UMA exceção: NENHUMA.
 *
 * Ela cria LINHAS EM `lead_field_proposals`, que uma PESSOA confirma campo a
 * campo pela tela de revisão (`RevisaoDoDocumento`, no dossiê do negócio). O
 * `description` diz isso EM PRIMEIRO LUGAR, de propósito: um modelo que
 * acreditasse ter gravado responderia "pronto, já anotei o localizador no seu
 * cadastro" ao cliente, prometendo o que não aconteceu.
 *
 * A leitura do documento é a que o agente JÁ faz na conversa (partes de mídia,
 * transcrição) — nenhum cliente de mídia novo nasce aqui. O que esta tool recebe
 * é o resultado dessa leitura, campo a campo, com o trecho de origem.
 */
export const crmProposeLeadFieldsFromDocument: McpToolDefinition<typeof camposDoDocumentoShape> = {
  name: "crm_propose_lead_fields_from_document",
  description:
    "Registra, a partir de um DOCUMENTO que você leu (voucher, bilhete, apólice, confirmação de hotel), valores " +
    "PROPOSTOS para os campos do card de um negócio — a proposta espera que uma PESSOA confira e confirme campo a " +
    "campo numa tela de revisão, com o valor atual, o proposto e o trecho do documento à vista. NADA é gravado no " +
    "card por esta chamada: nunca diga ao cliente que o cadastro foi atualizado — diga que os dados do documento " +
    "foram separados para a equipe conferir. Passe SÓ campos que existem no funil do negócio (pipeline.settings.fields, " +
    "os campos do CARD), cada valor COM o trecho de onde veio (sem trecho a proposta é recusada). Recusa campo fora " +
    "do funil, campo de ficha de contato, valor igual ao que já está no card, valor fora da lista de opções ou fora do " +
    "padrão do campo, e proposta repetida do mesmo campo enquanto outra aguarda decisão.",
  inputSchema: camposDoDocumentoShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    // Contato pessoal está fora da operação (spec 21, decisão 3) — a MESMA
    // recusa das leituras de negócio: nada se escreve para ele, nem proposta.
    const pessoal = await recusaSeLeadDePessoal(ctx, input.lead_id);
    if (pessoal) return pessoal;

    // 1053 ("A IA pode ler este campo"): para o agente de IA, o campo RESTRITO responde como campo
    // que não existe no funil (o mesmo motivo de uma chave desconhecida), e o DESMARCADO nunca devolve
    // o valor atual nem um desfecho que revele se o valor lido é igual ao do card.
    const daIa = ctx.actor.type === "ai_agent";
    let ehRestrita: (chave: string) => boolean = () => false;
    let ehForaDaIa: (chave: string) => boolean = () => false;
    if (daIa) {
      const [restritas, foraDaIa] = await Promise.all([
        chavesRestritasDaOrganizacao(ctx.supabase, ctx.organizationId, ctx.requestId),
        chavesForaDaIaDaOrganizacao(ctx.supabase, ctx.organizationId, ctx.requestId),
      ]);
      if (!restritas.ok || !foraDaIa.ok) {
        // Sem saber quais campos são de fora, nada nasce: falha fechada, com o motivo de leitura.
        return {
          propostas_criadas: [],
          recusadas: input.campos.map((c) => ({ campo: c.campo.trim(), motivo: "funil_sem_campos" as const })),
          mensagem: "Não consegui ler os campos do negócio agora; nada foi separado. Siga a conversa.",
        };
      }
      ehRestrita = chaveEhRestrita(restritas.chaves);
      ehForaDaIa = chaveEhRestrita(foraDaIa.chaves);
    }
    const r = await proporCamposDoNegocio(ctx.supabase, {
      organizationId: ctx.organizationId,
      leadId: input.lead_id,
      // A lista INTEIRA, na ordem do modelo: a restrita é tratada como chave desconhecida pela régua
      // (`chaveOculta`), então nem a posição nem a repetição dela denunciam que o campo existe.
      campos: input.campos.map((c) => ({ campo: c.campo, valor: c.valor, trecho: c.trecho ?? null })),
      ...(daIa ? { chaveOculta: ehRestrita } : {}),
      attachmentId: input.attachment_id ?? null,
      // ⚠️ `agent_id`, NUNCA `actor.id` — a coluna tem FK para `ai_agents`, e o
      // id do run/token quebraria o INSERT (a mesma decisão da proposta de
      // contato em `lib/mcp/tools/contacts.ts`).
      agentId: ctx.actor.type === "ai_agent" ? (ctx.actor.agent_id ?? null) : null,
    });

    if (r.criadas.length > 0) {
      // SÓ METADADO, e o comentário é o contrato: ids e campos, nunca os valores
      // lidos do documento. O valor já vive na linha da proposta, que é dado e
      // é redigida pela cascata; o log é metadado, não conteúdo (foi copiar o
      // valor para cá que fechou o #3415).
      await audit({
        action: "lead.field_proposed",
        actorUserId: ctx.actor.type === "user" ? (ctx.actor.id as string) : null,
        organizationId: ctx.organizationId,
        resourceType: "crm_lead",
        resourceId: input.lead_id,
        requestId: ctx.requestId,
        metadata: {
          proposal_ids: r.criadas.map((c) => c.id),
          campos: r.criadas.map((c) => c.campo),
          attachment_id: input.attachment_id ?? null,
          origem: "documento",
        },
      });
    }

    // O campo desmarcado: "criada", "igual ao atual" e "já existe proposta" viram UM desfecho só,
    // sem id e sem valor anterior. Uma "criada" para o igual viraria "já existe" na repetição e
    // revelaria a diferença; um desfecho único não revela nada. A linha da proposta (com o valor
    // anterior) continua na fila para a tela.
    const neutros = new Set(["valor_igual_ao_atual", "ja_existe_proposta"]);
    // O RESTRITO não entra: ele responde como chave desconhecida (fora do funil, e "já existe" na
    // repetição), nunca como "recebida para conferência".
    const neutroDaIa = (x: { campo: string; motivo: string }) =>
      ehForaDaIa(x.campo) && !ehRestrita(x.campo) && neutros.has(x.motivo);
    // Na ORDEM em que o modelo mandou: juntar criadas e depois recusas deixaria a posição dizer qual
    // palpite era igual ao valor gravado. Cada chave aparece uma vez (a régua já deduplica).
    const recebidasPorCampo = new Set([
      ...r.criadas.filter((c) => ehForaDaIa(c.campo)).map((c) => c.campo),
      ...r.recusadas.filter((x) => neutroDaIa(x)).map((x) => x.campo),
    ]);
    const recebidas: Array<{ campo: string }> = [];
    for (const c of input.campos) {
      const chave = c.campo.trim();
      if (recebidasPorCampo.has(chave) && !recebidas.some((x) => x.campo === chave)) recebidas.push({ campo: chave });
    }
    return {
      propostas_criadas: r.criadas.filter((c) => !ehForaDaIa(c.campo)),
      recusadas: r.recusadas.filter((x) => !neutroDaIa(x)),
      ...(recebidas.length > 0 ? { recebidas_para_conferencia: recebidas } : {}),
      mensagem:
        "As propostas entraram na FILA de revisão do negócio; ninguém gravou o card ainda. Diga ao cliente que os " +
        "dados do documento foram separados para a equipe conferir — não diga que o cadastro foi atualizado.",
    };
  },
};
