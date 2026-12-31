/**
 * Capacidades de ADMINISTRAR a organização por chave de API — fase 1 da API
 * (17/10/2026): configuração do funil, entradas automáticas (editar/apagar) e
 * dados da empresa.
 *
 * ⚠️ AQUI HÁ TRADUÇÃO DE ARGUMENTO E NADA MAIS. A regra vive nos mesmos núcleos
 * das rotas REST e das telas (`lib/pipelines/configuracao-do-funil.ts`,
 * `lib/operacao/entradas-automaticas.ts`, `lib/organizacao/configuracao.ts`).
 *
 * ⚠️ O PAPEL É O DA ROTA/TELA EQUIVALENTE: `admin` para escrever configuração do
 * funil e dados da empresa (como as server actions), `manager` para entradas
 * automáticas (como a rota). Todas `apenasHumano` no catálogo — nunca ao alcance
 * do agente publicado — e a organização sai SEMPRE de `ctx.organizationId`.
 * Não há segundo fator para chave: o limite de confiança é a emissão da chave
 * (ver `lib/api/auth-dual-admin.ts`).
 */
import { z } from "zod";
import { recortarCampos, recortarSettingsDoFunil, type LeitorDosCampos } from "@/lib/campos/recorte-por-papel";

import { ApiError } from "@/lib/api/types";
import { colunasDeAtorNoAudit } from "@/lib/audit/ator";
import { interfaceSettingsSchema } from "@/lib/navigation/interface";
import {
  ASSINATURA_DA_ENTRADA,
  atualizarEntradaAutomatica,
  excluirEntradaAutomatica,
  girarSegredoDaEntrada,
  type DepsDaOperacao,
} from "@/lib/operacao/entradas-automaticas";
import { MENSAGEM_CHECKOUT_STRIPE_ABERTO, MENSAGEM_PAIS_COM_ASSINATURA_VIVA } from "@/lib/billing/stripe/provedor";
import {
  atualizarDadosDaEmpresa,
  atualizarInterfaceDaOrganizacao,
  atualizarPerfilDaOrganizacao,
  ERRO_PAIS_COM_ASSINATURA_VIVA,
  ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO,
  lerConfiguracaoDaOrganizacao,
} from "@/lib/organizacao/configuracao";
import {
  alteracaoDeCampoSchema,
  alterarCampoDoFunil,
  criarCampoDoFunil,
  listarCamposDoFunil,
  novoCampoSchema,
  removerCampoDoFunil,
  type DepsDosCampos,
} from "@/lib/pipelines/campos-do-funil";
import {
  aplicarConfiguracaoDoFunil,
  lerConfiguracaoDoFunil,
  CAMPOS_DA_ORGANIZACAO,
  REGRAS_PERDEM_O_CAMPO,
} from "@/lib/pipelines/configuracao-do-funil";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";
import { perfilDaEmpresaSchema } from "@/lib/schemas/perfil-da-empresa";
import { tenantSchema, type PipelineConfigPatch } from "@/lib/schemas/settings";
import { redirectHttpSchema } from "@/lib/schemas/webhooks";
import type { McpContext, McpToolDefinition } from "../types";

function deps(ctx: McpContext): DepsDaOperacao {
  return {
    supabase: ctx.supabase,
    organizationId: ctx.organizationId,
    actor: ctx.actor,
    requestId: ctx.requestId,
  };
}

/** Quem lê pela tool: o agente de IA é `"ia"` (nunca recebe o restrito); senão, o papel da chave. */
function leitorDoMcp(ctx: McpContext): LeitorDosCampos {
  return ctx.actor.type === "ai_agent" ? "ia" : ctx.role;
}

function recusa(ctx: McpContext, status: number, code: string, message: string): ApiError {
  return new ApiError(status, code, undefined, ctx.requestId, message);
}

// ---------------------------------------------------------------------------
// configuração do funil
// ---------------------------------------------------------------------------

const getPipelineConfigShape = { pipeline_id: z.string().uuid() };

export const crmGetPipelineConfig: McpToolDefinition<typeof getPipelineConfigShape> = {
  name: "crm_get_pipeline_config",
  description:
    "Devolve a configuração de UM pipeline: vocabulário (lead/deal/won/lost), campos personalizados (fields), " +
    "motivos de perda (lost_reasons — desde a 1021 é a lista da ORGANIZAÇÃO, a mesma em todos os funis) e de " +
    "ganho (won_reasons, won_reason_required), os campos do negócio que o funil mostra (campos_visiveis, null = " +
    "todos), a política de reabertura, " +
    "a comanda no ganho (comanda_no_ganho), se o negócio novo entra sem responsável mesmo com o cliente na carteira " +
    "de alguém (nasce_sem_responsavel), a etapa de entrada do Inbox (entrada_do_inbox), o recorte de " +
    "encerrados (ocultar_encerrados_dias, 0 = desligado) e os atalhos do card (atalhos). " +
    "Use antes de crm_update_pipeline_config para não sobrescrever o que já existe.",
  inputSchema: getPipelineConfigShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const lida = await lerConfiguracaoDoFunil(ctx.supabase, ctx.organizationId, input.pipeline_id);
    if (!lida.ok) {
      if (lida.error === "not_found") throw recusa(ctx, 404, "not_found", "Funil não encontrado.");
      throw recusa(ctx, 500, "internal_error", lida.error);
    }
    // 1015: a definição não pública só vai para administrador (nunca para o agente de IA).
    return { ...lida.dados, settings: recortarSettingsDoFunil(lida.dados.settings, leitorDoMcp(ctx)) };
  },
};

const updatePipelineConfigShape = {
  pipeline_id: z.string().uuid(),
  /**
   * O patch de `pipelineConfigPatchSchema` (`lib/schemas/settings.ts`). Chega como
   * objeto livre porque o schema tem transformações, que o JSON Schema do MCP não
   * representa; quem valida de verdade é `aplicarConfiguracaoDoFunil`, com o MESMO
   * schema da tela.
   */
  config: z.record(z.string(), z.unknown()),
};

export const crmUpdatePipelineConfig: McpToolDefinition<typeof updatePipelineConfigShape> = {
  name: "crm_update_pipeline_config",
  description:
    "Grava a configuração de um pipeline. `config` aceita: vocabulary (merge por chave), fields (só em organização " +
    "sem campos da organização; com eles, use crm_create/update/delete_pipeline_field), campos_obrigatorios (chave → " +
    "{etapas, ao_ganhar, ao_perder}, SUBSTITUI o mapa deste funil), lost_reasons (ACRESCENTA à lista de motivos da " +
    "ORGANIZAÇÃO, sem apagar os outros; categoria informada substitui; a resposta traz a lista da organização), " +
    "campos_visiveis (chaves de campos do NEGÓCIO que este funil mostra; null = todos; campo obrigatório tem de " +
    "estar na lista), won_reasons, " +
    "won_reason_required, reabertura, reabertura_campos, comanda_no_ganho, nasce_sem_responsavel, entrada_do_inbox, " +
    "ocultar_encerrados_dias e atalhos. Chave ausente não muda. Exige papel admin.",
  inputSchema: updatePipelineConfigShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const r = await aplicarConfiguracaoDoFunil(ctx.supabase, {
      organizationId: ctx.organizationId,
      pipelineId: input.pipeline_id,
      patch: input.config as PipelineConfigPatch,
      autor: colunasDeAtorNoAudit(ctx.actor),
      requestId: ctx.requestId,
    });
    if (!r.ok) {
      if (r.error === "not_found") throw recusa(ctx, 404, "not_found", "Funil não encontrado.");
      if (r.error === "conflict") {
        throw recusa(ctx, 409, "conflict", "Outra alteração mexeu neste funil ao mesmo tempo. Tente de novo.");
      }
      if (r.error === "validation_failed") {
        throw recusa(ctx, 422, "unprocessable_entity", "Não entendi o que mudar na configuração deste funil.");
      }
      // #2791: a frase já vem pronta e nomeia a regra que deixaria de disparar (o 422 da rota REST).
      if (
        (r.details as Record<string, unknown> | undefined)?.[REGRAS_PERDEM_O_CAMPO] ||
        (r.details as Record<string, unknown> | undefined)?.[CAMPOS_DA_ORGANIZACAO]
      ) {
        throw recusa(ctx, 422, "unprocessable_entity", r.error);
      }
      throw recusa(ctx, 500, "internal_error", r.error);
    }
    return r.dados;
  },
};

// ---------------------------------------------------------------------------
// campos personalizados do funil (um a um)
// ---------------------------------------------------------------------------

function depsDosCampos(ctx: McpContext): DepsDosCampos {
  return {
    supabase: ctx.supabase,
    organizationId: ctx.organizationId,
    actor: ctx.actor,
    requestId: ctx.requestId,
    papel: ctx.role,
  };
}

const listFieldsShape = { pipeline_id: z.string().uuid() };

export const crmListPipelineFields: McpToolDefinition<typeof listFieldsShape> = {
  name: "crm_list_pipeline_fields",
  description:
    "Lista os campos personalizados de UM funil (key, label, type, required, options, obrigatorio_em), na ordem da tela.",
  inputSchema: listFieldsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  // 1015: a definição não pública só vai para administrador (nunca para o agente de IA).
  handler: async (input, ctx) => ({
    fields: recortarCampos(await listarCamposDoFunil(depsDosCampos(ctx), input.pipeline_id), leitorDoMcp(ctx)),
  }),
};

const obrigatorioEmShape = z.object({
  etapas: z.array(z.string().uuid()).max(50).optional(),
  ao_ganhar: z.boolean().optional(),
  ao_perder: z.boolean().optional(),
});

const createFieldShape = {
  pipeline_id: z.string().uuid(),
  /** Letras, números e underscore; começa por letra. Não muda depois. */
  key: z.string().min(1).max(40),
  label: z.string().min(1).max(80),
  type: z.enum(["text", "textarea", "number", "date", "select", "multiselect", "boolean", "email", "phone", "url"]),
  required: z.boolean().optional(),
  /** Obrigatório para select e multiselect; proibido nos outros tipos. */
  options: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) })).optional(),
  obrigatorio_em: obrigatorioEmShape.optional(),
};

export const crmCreatePipelineField: McpToolDefinition<typeof createFieldShape> = {
  name: "crm_create_pipeline_field",
  description:
    "Cria UM campo personalizado da ORGANIZAÇÃO (vale para todos os funis) pela porta de um funil; " +
    "escopo contato|negocio escolhe o nível, obrigatorio_em vira a regra DESTE funil. key: letras/números/underscore, não muda depois; " +
    "chave repetida é recusada. select/multiselect exigem options. obrigatorio_em.etapas só aceita etapas do mesmo funil. " +
    "Exige papel admin.",
  inputSchema: createFieldShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { pipeline_id, ...campo } = input;
    const parsed = novoCampoSchema.safeParse(campo);
    if (!parsed.success) {
      throw recusa(ctx, 422, "unprocessable_entity", "Não entendi o campo. Informe key (letras, números, _), label e type.");
    }
    return criarCampoDoFunil(depsDosCampos(ctx), pipeline_id, parsed.data);
  },
};

const updateFieldShape = {
  pipeline_id: z.string().uuid(),
  key: z.string().min(1).max(40),
  label: z.string().min(1).max(80).optional(),
  required: z.boolean().optional(),
  options: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) })).optional(),
  /** `null` limpa a regra de obrigatoriedade. */
  obrigatorio_em: obrigatorioEmShape.nullable().optional(),
};

export const crmUpdatePipelineField: McpToolDefinition<typeof updateFieldShape> = {
  name: "crm_update_pipeline_field",
  description:
    "Altera um campo personalizado da organização: label, required, options (substitui a lista) valem para " +
    "todos os funis; obrigatorio_em (null limpa) só para ESTE funil. key e type NÃO mudam — para outro tipo, crie outro campo. Exige papel admin.",
  inputSchema: updateFieldShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { pipeline_id, key, ...alteracao } = input;
    const parsed = alteracaoDeCampoSchema.safeParse(
      Object.fromEntries(Object.entries(alteracao).filter(([, v]) => v !== undefined)),
    );
    if (!parsed.success) throw recusa(ctx, 422, "unprocessable_entity", "Não entendi o que mudar no campo.");
    return alterarCampoDoFunil(depsDosCampos(ctx), pipeline_id, key, parsed.data);
  },
};

const deleteFieldShape = { pipeline_id: z.string().uuid(), key: z.string().min(1).max(40) };

export const crmDeletePipelineField: McpToolDefinition<typeof deleteFieldShape> = {
  name: "crm_delete_pipeline_field",
  description:
    "Remove a definição de um campo personalizado da ORGANIZAÇÃO (some de TODOS os funis). O valor que os " +
    "registros já guardam permanece nos dados deles, mas o campo some dos cartões e formulários. Exige papel admin.",
  inputSchema: deleteFieldShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => removerCampoDoFunil(depsDosCampos(ctx), input.pipeline_id, input.key),
};

// ---------------------------------------------------------------------------
// entradas automáticas (webhook_sources)
// ---------------------------------------------------------------------------

const updateSourceShape = {
  source_id: z.string().uuid(),
  name: z.string().min(1).max(120).optional(),
  default_pipeline_id: z.string().uuid().optional(),
  default_stage_id: z.string().uuid().optional(),
  redirect_to: redirectHttpSchema.nullable().optional(),
  field_map: z
    .object({
      name: z.array(z.string()).optional(),
      phone: z.array(z.string()).optional(),
      email: z.array(z.string()).optional(),
    })
    .optional(),
  is_active: z.boolean().optional(),
};

export const crmUpdateWebhookSource: McpToolDefinition<typeof updateSourceShape> = {
  name: "crm_update_webhook_source",
  description:
    "Edita uma entrada automática de contatos: nome, destino (pipeline + stage da MESMA organização, stage em uso), " +
    "redirect_to, field_map e is_active. O segredo de assinatura NÃO é editável por aqui (use a tela). " +
    "Mudar o destino ou desligar muda imediatamente para onde os contatos de fora vão.",
  inputSchema: updateSourceShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { source_id, ...edicao } = input;
    if (Object.keys(edicao).length === 0) {
      throw recusa(ctx, 422, "unprocessable_entity", "Diga o que mudar na entrada automática.");
    }
    return atualizarEntradaAutomatica(deps(ctx), source_id, edicao);
  },
};

const deleteSourceShape = { source_id: z.string().uuid() };

export const crmDeleteWebhookSource: McpToolDefinition<typeof deleteSourceShape> = {
  name: "crm_delete_webhook_source",
  description:
    "Apaga uma entrada automática de contatos. A URL de captação deixa de existir e o formulário que ainda a usa " +
    "para de virar contato — sem aviso do outro lado. Para só pausar, use crm_set_webhook_source_active.",
  inputSchema: deleteSourceShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    await excluirEntradaAutomatica(deps(ctx), input.source_id);
    return { id: input.source_id, deleted: true };
  },
};

const rotateSecretShape = { source_id: z.string().uuid() };

export const crmRotateWebhookSourceSecret: McpToolDefinition<typeof rotateSecretShape> = {
  name: "crm_rotate_webhook_source_secret",
  description:
    "Gira o segredo de assinatura (HMAC-SHA256 do corpo, cabeçalho X-HiperCRM-Signature) de uma entrada automática " +
    "de contatos: o servidor gera outro, guarda cifrado e o devolve em `secret` UMA ÚNICA VEZ. O segredo ANTERIOR " +
    "para de valer na hora — o formulário ou servidor que ainda assina com ele passa a receber 401 até ser atualizado. " +
    "O segredo aparece UMA ÚNICA VEZ: entregue-o a quem configura o formulário, guarde-o FORA desta conversa " +
    "(cofre de segredos) e não o repita depois.",
  inputSchema: rotateSecretShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const admin = createAdminClient();
    const { fonte, segredo } = await girarSegredoDaEntrada(deps(ctx), input.source_id, (texto) =>
      encryptWebhookSecret(admin, texto),
    );
    return { ...fonte, secret: segredo, secret_shown_once: true, signature: ASSINATURA_DA_ENTRADA };
  },
};

// ---------------------------------------------------------------------------
// dados da organização
// ---------------------------------------------------------------------------

const getOrgShape = {};

export const crmGetOrganizationSettings: McpToolDefinition<typeof getOrgShape> = {
  name: "crm_get_organization_settings",
  description:
    "Devolve os dados da empresa (nome, razão social, país, fuso, idioma, moeda, retenção de mídia, DPO, política " +
    "de privacidade), o texto de 'o que a empresa faz' (o_que_faz) e as portas do menu (interface_settings).",
  inputSchema: getOrgShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    const config = await lerConfiguracaoDaOrganizacao(ctx.supabase, ctx.organizationId);
    if (!config) throw recusa(ctx, 404, "not_found", "Organização não encontrada.");
    return config;
  },
};

// Formas simples (sem transformações — o JSON Schema do MCP não as representa); o
// conjunto final é validado pelo MESMO `tenantSchema` da tela, no handler.
const updateOrgShape = {
  display_name: z.string().min(1).max(120).optional(),
  legal_name: z.string().min(1).max(200).optional(),
  cnpj: z.string().max(20).nullable().optional(),
  country: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
  timezone: z.string().min(1).max(64).optional(),
  locale: z.string().optional(),
  currency: z.string().optional(),
  media_retention_days: z.number().int().min(30).max(3650).optional(),
  // Interruptor da limpeza automática de mídia antiga (#1534): o mesmo campo da tela.
  media_retention_enforced: z.boolean().optional(),
  dpo_email: z.string().email().max(200).nullable().optional(),
  dpo_name: z.string().trim().max(120).nullable().optional(),
  privacy_policy_url: z.string().url().max(2048).nullable().optional(),
  o_que_faz: z.string().min(2).max(280).optional(),
  interface_settings: z
    .object({
      preset: z.enum(["completa", "simplificada"]),
      destinos: z.array(z.string()).optional(),
    })
    .optional(),
};

export const crmUpdateOrganizationSettings: McpToolDefinition<typeof updateOrgShape> = {
  name: "crm_update_organization_settings",
  description:
    "Atualiza dados da empresa (display_name, legal_name, cnpj, country, timezone, locale, currency, " +
    "media_retention_days, media_retention_enforced, dpo_email, dpo_name, privacy_policy_url), o texto o_que_faz e/ou interface_settings. " +
    "Campo ausente não muda. Exige papel admin; o país precisa ter perfil legal revisado.",
  inputSchema: updateOrgShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { interface_settings: interfaceBruta, ...semInterface } = input;
    const oQueFazValido = semInterface.o_que_faz === undefined ? undefined : perfilDaEmpresaSchema.safeParse({ o_que_faz: semInterface.o_que_faz });
    if (oQueFazValido && !oQueFazValido.success) {
      throw recusa(ctx, 422, "unprocessable_entity", "O texto sobre o que a empresa faz precisa ter de 2 a 280 caracteres.");
    }
    const interfaceValida = interfaceBruta === undefined ? undefined : interfaceSettingsSchema.safeParse(interfaceBruta);
    if (interfaceValida && !interfaceValida.success) {
      throw recusa(ctx, 422, "unprocessable_entity", "As áreas do menu escolhidas não são válidas.");
    }
    const interface_settings = interfaceValida?.success ? interfaceValida.data : undefined;
    const { o_que_faz: _ignorado, ...dadosPedidos } = semInterface;
    void _ignorado;
    const o_que_faz = oQueFazValido?.success ? oQueFazValido.data.o_que_faz : undefined;
    const pedidos = Object.fromEntries(Object.entries(dadosPedidos).filter(([, v]) => v !== undefined));
    if (Object.keys(pedidos).length === 0 && o_que_faz === undefined && interface_settings === undefined) {
      throw recusa(ctx, 422, "unprocessable_entity", "Diga o que mudar na organização.");
    }
    const autor = { ...colunasDeAtorNoAudit(ctx.actor), requestId: ctx.requestId };
    const falha = (r: { ok: boolean; error?: string }) => {
      if (r.ok) return;
      const e = r.error ?? "internal_error";
      // CNPJ é único na instalação: conflito com outra organização, como o 409 da rota REST.
      if (e === "cnpj_em_uso") {
        throw recusa(ctx, 409, "state_conflict", "Este CNPJ já pertence a outra organização.");
      }
      if (e === ERRO_PAIS_COM_ASSINATURA_VIVA) {
        throw recusa(ctx, 409, "state_conflict", MENSAGEM_PAIS_COM_ASSINATURA_VIVA);
      }
      if (e === ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO) {
        throw recusa(ctx, 409, "state_conflict", MENSAGEM_CHECKOUT_STRIPE_ABERTO);
      }
      const status = e === "sem_area" || e.startsWith("País sem perfil") ? 422 : 500;
      throw recusa(ctx, status, status === 422 ? "unprocessable_entity" : "internal_error", e);
    };

    if (Object.keys(pedidos).length > 0) {
      const atual = await lerConfiguracaoDaOrganizacao(ctx.supabase, ctx.organizationId);
      if (!atual) throw recusa(ctx, 404, "not_found", "Organização não encontrada.");
      // Valida SÓ as chaves pedidas (ver a rota REST): um valor antigo inválido não trava outra edição.
      const mascara = Object.fromEntries(Object.keys(pedidos).map((k) => [k, true]));
      const completo = tenantSchema.pick(mascara as never).safeParse(pedidos);
      if (!completo.success) {
        throw recusa(ctx, 422, "unprocessable_entity", "Não entendi o que mudar na organização.");
      }
      falha(await atualizarDadosDaEmpresa(ctx.supabase, ctx.organizationId, completo.data, autor));
    }
    if (o_que_faz !== undefined) {
      falha(await atualizarPerfilDaOrganizacao(ctx.supabase, ctx.organizationId, o_que_faz, autor));
    }
    if (interface_settings !== undefined) {
      falha(
        await atualizarInterfaceDaOrganizacao(ctx.supabase, ctx.organizationId, interface_settings, "admin", autor),
      );
    }
    return lerConfiguracaoDaOrganizacao(ctx.supabase, ctx.organizationId);
  },
};
