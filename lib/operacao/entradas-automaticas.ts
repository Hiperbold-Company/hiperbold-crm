/**
 * As ENTRADAS AUTOMÁTICAS DE CONTATOS — por onde o mundo externo põe gente
 * dentro do CRM sem ninguém digitar (`webhook_sources`).
 *
 * ⚠️ POR QUE A REGRA SAIU DO `route.ts`. A tela e o agente de IA passam a operar
 * as mesmas fontes; SQL duplicado entre os dois faria o sistema mentir para um
 * deles (BRIEFING §3, Decisão 4). Aqui está a regra; a rota e a tool são fachadas.
 *
 * ⚠️ A VALIDAÇÃO DE TENANCY DO FUNIL É REGRA NOVA, E É OBRIGATÓRIA AQUI. A rota
 * usa o client do usuário e a RLS a protege de graça. A tool usa o **service
 * role**, que bypassa RLS: sem o `eq("organization_id", …)` explícito, um
 * `default_pipeline_id` de outro tenant passaria pela FK (que não conhece
 * organização) e a fonte nasceria despejando contatos no funil de outra empresa.
 * A rota ganha a mesma checagem de graça — defesa em profundidade, e o
 * comportamento dela não muda.
 *
 * ⚠️ `secret_encrypted` NUNCA SAI DAQUI. A leitura devolve `has_secret`, como a
 * rota sempre fez: o plaintext aparece uma vez, na resposta de quem o definiu.
 */
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import type { Actor } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { colunasDeAtorNoAudit } from "@/lib/audit/ator";
import { recusaDoPlano, STATUS_RECUSA_DO_PLANO } from "@/lib/billing/planos/recusa-do-plano";
import { autoriaDaMudanca } from "@/lib/operacao/autoria";
import type { WebhookFormField } from "@/lib/webhooks/formulario";

/**
 * Fase F3, decisão 3: o erro PT402 de `webhook_sources` (criar ou ativar
 * acima do teto de integrações). Reconhecido pelo `code`, nunca pelo texto do
 * Postgres — compartilhado pelos dois pontos de escrita abaixo.
 */
function erroDePlanoOuGenerico(
  erro: { code?: string; message?: string } | null | undefined,
  requestId: string,
  mensagemGenerica: string,
): ApiError {
  const recusa = recusaDoPlano(erro);
  if (recusa) return new ApiError(STATUS_RECUSA_DO_PLANO, "plano_limite_atingido", undefined, requestId, recusa.mensagem);
  return new ApiError(500, "internal_error", undefined, requestId, erro?.message ?? mensagemGenerica);
}

type SB = SupabaseClient;

export interface DepsDaOperacao {
  supabase: SB;
  /**
   * Cliente de SERVIDOR que lê o `path_token` (D-128) e se há segredo. As duas colunas não são legíveis
   * pela sessão do usuário (migrations 0948 e 1314): quem chama com a sessão (as rotas REST) passa o
   * cliente admin aqui, depois de conferir o papel. Ausente, vale `supabase`: o agente de IA já chega com o cliente admin.
   */
  leitorDeTokens?: SB;
  organizationId: string;
  /** Resolvido de fonte confiável pelo chamador — nunca do body. */
  actor: Actor;
  requestId: string;
}

/** A fonte como ela sai para quem lê: sem o segredo, com o fato de haver um. */
export interface FonteVisivel {
  id: string;
  organization_id: string;
  name: string;
  is_active: boolean;
  authorize_ai_on_capture: boolean;
  /** Opção do #2316 — o que a tela usa para pintar o switch da fonte. */
  update_existing_lead_on_capture: boolean;
  /** Opção do #3101 — reusar o card aberto do contato no funil da fonte. */
  reuse_open_lead_on_capture: boolean;
  /** A integração confirma a identidade do contato: o e-mail do recadastro assinado vira o principal. */
  confirms_contact_identity: boolean;
  kind: string;
  path_token: string;
  default_pipeline_id: string;
  default_stage_id: string;
  redirect_to: string | null;
  field_map: Record<string, unknown>;
  form_fields: WebhookFormField[];
  last_received_at: string | null;
  has_secret: boolean;
  created_at: string;
  updated_at: string;
  last_change_actor_kind: string | null;
  last_change_at: string | null;
}

/**
 * ⚠️ LISTA EXPLÍCITA, E NÃO `*`, MAS COBRINDO O QUE A TELA JÁ USA. Enumerar é o
 * que garante que `secret_encrypted` nunca escapa por descuido num `select("*")`. E a lista
 * cobre `field_map`, `redirect_to` e `kind` porque a tela de fontes os consome — trocar a projeção
 * "de passagem" numa refatoração é como uma tela quebra em silêncio.
 */
/**
 * ⚠️ SEM `path_token` NEM `secret_encrypted`: o SELECT dessas colunas é negado à sessão do usuário (D-128,
 * migrations 0948 e 1314). Os dois entram depois, lidos por `soDoServidor` com o cliente de servidor.
 */
export const COLUNAS_DA_FONTE =
  "id, organization_id, name, is_active, kind, default_pipeline_id, default_stage_id, " +
  "redirect_to, field_map, form_fields, last_received_at, created_at, updated_at, " +
  "last_change_actor_kind, last_change_at, authorize_ai_on_capture, update_existing_lead_on_capture, " +
  "reuse_open_lead_on_capture, confirms_contact_identity";

interface SoDoServidor {
  path_token: string;
  has_secret: boolean;
}

/** A fonte apagada entre a leitura da sessão e a do servidor. */
const SEM_LINHA: SoDoServidor = { path_token: "", has_secret: false };

/** O `path_token` das fontes DESTA organização e se cada uma tem segredo, lidos pelo servidor. */
async function soDoServidor(deps: DepsDaOperacao, ids: string[]): Promise<Map<string, SoDoServidor>> {
  const porFonte = new Map<string, SoDoServidor>();
  if (ids.length === 0) return porFonte;
  const { data, error } = await (deps.leitorDeTokens ?? deps.supabase)
    .from("webhook_sources")
    .select("id, path_token, secret_encrypted")
    .eq("organization_id", deps.organizationId)
    .in("id", ids);
  if (error) throw new ApiError(500, "internal_error", undefined, deps.requestId, error.message);
  for (const l of (data ?? []) as unknown as Array<{ id: string; path_token: string; secret_encrypted: unknown }>) {
    porFonte.set(l.id, { path_token: l.path_token, has_secret: l.secret_encrypted !== null });
  }
  return porFonte;
}

function fonteVisivel(linha: Record<string, unknown>, doServidor: SoDoServidor): FonteVisivel {
  // A lista de colunas já não o pede; fora daqui ele não sai nem se alguém o recolocar lá.
  const { secret_encrypted: _segredo, ...resto } = linha;
  return {
    ...(resto as unknown as Omit<FonteVisivel, "has_secret" | "path_token" | "form_fields">),
    path_token: doServidor.path_token,
    form_fields: Array.isArray(resto.form_fields) ? (resto.form_fields as WebhookFormField[]) : [],
    has_secret: doServidor.has_secret,
  };
}

export async function listarEntradasAutomaticas(
  deps: DepsDaOperacao,
  opts: { apenasAtivas?: boolean } = {},
): Promise<FonteVisivel[]> {
  let q = deps.supabase
    .from("webhook_sources")
    .select(COLUNAS_DA_FONTE)
    .eq("organization_id", deps.organizationId)
    .order("created_at", { ascending: false });
  if (opts.apenasAtivas) q = q.eq("is_active", true);

  const { data, error } = await q;
  if (error) throw new ApiError(500, "internal_error", undefined, deps.requestId, error.message);
  const linhas = (data ?? []) as unknown as Array<Record<string, unknown>>;
  const doServidor = await soDoServidor(deps, linhas.map((l) => l.id as string));
  return linhas.map((l) => fonteVisivel(l, doServidor.get(l.id as string) ?? SEM_LINHA));
}

/** A fonte desta organização, ou a recusa — `null` de outro tenant vira 404. */
async function fonteDaOrg(
  deps: DepsDaOperacao,
  id: string,
): Promise<{ id: string; name: string; is_active: boolean } & SoDoServidor> {
  const { data, error } = await deps.supabase
    .from("webhook_sources")
    .select("id, name, is_active")
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (error) throw new ApiError(500, "internal_error", undefined, deps.requestId, error.message);
  if (!data) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      deps.requestId,
      "Essa entrada automática de contatos não existe aqui.",
    );
  }
  const fonte = data as unknown as { id: string; name: string; is_active: boolean };
  const doServidor = await soDoServidor(deps, [fonte.id]);
  return { ...fonte, ...(doServidor.get(fonte.id) ?? SEM_LINHA) };
}

/**
 * Recusa o funil/etapa que não é desta organização — ver o aviso no topo.
 *
 * A etapa é conferida contra o funil TAMBÉM: uma etapa da org mas de outro funil
 * faria os contatos entrarem num quadro e caírem numa coluna de outro.
 */
export async function destinoValido(
  deps: DepsDaOperacao,
  pipelineId: string,
  stageId: string,
): Promise<void> {
  const { data: funil, error: funilErr } = await deps.supabase
    .from("crm_pipelines")
    .select("id")
    .eq("id", pipelineId)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (funilErr) {
    throw new ApiError(500, "internal_error", undefined, deps.requestId, funilErr.message);
  }
  if (!funil) {
    throw new ApiError(
      422,
      "unprocessable_entity",
      undefined,
      deps.requestId,
      "Esse funil não existe aqui. Escolha um funil da sua empresa para receber os contatos.",
    );
  }

  const { data: etapa, error: etapaErr } = await deps.supabase
    .from("crm_stages")
    .select("id, is_archived")
    .eq("id", stageId)
    .eq("organization_id", deps.organizationId)
    .eq("pipeline_id", pipelineId)
    .maybeSingle();
  if (etapaErr) {
    throw new ApiError(500, "internal_error", undefined, deps.requestId, etapaErr.message);
  }
  if (!etapa) {
    throw new ApiError(
      422,
      "unprocessable_entity",
      undefined,
      deps.requestId,
      "Essa etapa não pertence ao funil escolhido. Escolha uma etapa do mesmo funil.",
    );
  }
  // Etapa arquivada sumiu do quadro: os contatos entrariam onde ninguém olha.
  if ((etapa as { is_archived: boolean }).is_archived) {
    throw new ApiError(
      422,
      "unprocessable_entity",
      undefined,
      deps.requestId,
      "Essa etapa foi arquivada e não aparece mais no quadro. Escolha uma etapa em uso.",
    );
  }
}

export interface NovaEntradaAutomatica {
  name: string;
  default_pipeline_id: string;
  default_stage_id: string;
  redirect_to?: string | null;
  field_map?: Record<string, string[]>;
  form_fields?: WebhookFormField[];
  /** Já CIFRADO pelo chamador. A operação nunca vê plaintext de segredo. */
  secret_encrypted?: string | null;
}

export async function criarEntradaAutomatica(
  deps: DepsDaOperacao,
  input: NovaEntradaAutomatica,
): Promise<FonteVisivel> {
  await destinoValido(deps, input.default_pipeline_id, input.default_stage_id);

  // `path_token` é a identidade PÚBLICA da URL de captação — mesmo papel que o
  // token de caminho que os adapters de canal já usam —, não um segredo forte.
  // Por isso volta no corpo da resposta.
  //
  // Sem nomear provider aqui de propósito: `pnpm lint:channels` proíbe o nome
  // fora de `lib/channels/` inclusive em comentário, e está certo — prosa é
  // onde o acoplamento reaparece primeiro, porque ninguém a compila.
  const pathToken = randomBytes(24).toString("base64url");

  const { data: created, error } = await deps.supabase
    .from("webhook_sources")
    .insert({
      organization_id: deps.organizationId,
      created_by_user_id: deps.actor.type === "user" ? deps.actor.id : null,
      name: input.name,
      path_token: pathToken,
      secret_encrypted: input.secret_encrypted ?? null,
      default_pipeline_id: input.default_pipeline_id,
      default_stage_id: input.default_stage_id,
      field_map: input.field_map ?? {},
      form_fields: input.form_fields ?? [],
      redirect_to: input.redirect_to ?? null,
      ...autoriaDaMudanca(deps.actor),
    })
    .select(COLUNAS_DA_FONTE)
    .single();
  if (error || !created) {
    throw erroDePlanoOuGenerico(error, deps.requestId, "webhook_source_insert_failed");
  }

  await audit({
    action: "webhook.source_created",
    ...colunasDeAtorNoAudit(deps.actor),
    organizationId: deps.organizationId,
    resourceType: "webhook_source",
    resourceId: (created as unknown as { id: string }).id,
    requestId: deps.requestId,
    metadata: { name: input.name, actor_type: deps.actor.type },
  });

  // O token acabou de ser gerado aqui e o segredo é o do pedido: não há por que pedi-los de volta ao banco.
  return fonteVisivel(created as unknown as Record<string, unknown>, {
    path_token: pathToken,
    has_secret: (input.secret_encrypted ?? null) !== null,
  });
}

/**
 * Liga ou desliga a entrada — o efeito é IMEDIATO sobre o mundo externo.
 *
 * Desligar faz o formulário que já está no ar do cliente parar de virar contato
 * (`lib/webhooks/inbound.ts` recusa fonte inativa). É por isso que a capacidade
 * equivalente do agente é classificada `critico`: ninguém vê acontecer.
 */
export async function definirEntradaAtiva(
  deps: DepsDaOperacao,
  input: { id: string; ativa: boolean },
): Promise<FonteVisivel> {
  const antes = await fonteDaOrg(deps, input.id);

  const { data: updated, error } = await deps.supabase
    .from("webhook_sources")
    .update({
      is_active: input.ativa,
      updated_at: new Date().toISOString(),
      ...autoriaDaMudanca(deps.actor),
    })
    .eq("id", input.id)
    .eq("organization_id", deps.organizationId)
    .select(COLUNAS_DA_FONTE)
    .single();
  if (error || !updated) {
    throw erroDePlanoOuGenerico(error, deps.requestId, "webhook_source_update_failed");
  }

  await audit({
    action: "webhook.source_updated",
    ...colunasDeAtorNoAudit(deps.actor),
    organizationId: deps.organizationId,
    resourceType: "webhook_source",
    resourceId: input.id,
    requestId: deps.requestId,
    metadata: {
      is_active: input.ativa,
      de: antes.is_active,
      name: antes.name,
      actor_type: deps.actor.type,
    },
  });

  return fonteVisivel(updated as unknown as Record<string, unknown>, antes);
}

export interface EdicaoDeEntradaAutomatica {
  name?: string;
  default_pipeline_id?: string;
  default_stage_id?: string;
  redirect_to?: string | null;
  field_map?: Record<string, string[]>;
  is_active?: boolean;
  /**
   * Já CIFRADO pelo chamador (a operação nunca vê plaintext de segredo): texto
   * troca o segredo, `null` o remove, `undefined` não mexe.
   */
  secret_encrypted?: string | null;
}

/**
 * Edita uma entrada automática da organização — a MESMA operação da rota
 * `PATCH /api/v1/webhook-sources/[id]` e da tool MCP de edição.
 *
 * D-132: o destino (funil e etapa desta organização, a etapa do funil e em uso)
 * é conferido contra o PAR que ficaria gravado — o enviado, ou o que já existe
 * para a metade omitida. Fonte de outra organização responde 404.
 */
export async function atualizarEntradaAutomatica(
  deps: DepsDaOperacao,
  id: string,
  edicao: EdicaoDeEntradaAutomatica,
): Promise<FonteVisivel> {
  const { data: existente, error: erroDeLeitura } = await deps.supabase
    .from("webhook_sources")
    .select("id, default_pipeline_id, default_stage_id")
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (erroDeLeitura) {
    throw new ApiError(500, "internal_error", undefined, deps.requestId, erroDeLeitura.message);
  }
  if (!existente) {
    throw new ApiError(404, "not_found", undefined, deps.requestId, "Fonte não encontrada.");
  }
  const atual = existente as unknown as { default_pipeline_id: string; default_stage_id: string };

  if (edicao.default_pipeline_id !== undefined || edicao.default_stage_id !== undefined) {
    await destinoValido(
      deps,
      edicao.default_pipeline_id ?? atual.default_pipeline_id,
      edicao.default_stage_id ?? atual.default_stage_id,
    );
  }

  const { secret_encrypted: segredo, ...resto } = edicao;
  const patch: Record<string, unknown> = {
    ...resto,
    updated_at: new Date().toISOString(),
    // A autoria vai junto de TODA escrita, pelo mesmo helper que o agente usa: a
    // tela precisa distinguir o que ela mesma mudou do que o assistente mudou
    // (migration 0101).
    ...autoriaDaMudanca(deps.actor),
  };
  if (segredo !== undefined) patch.secret_encrypted = segredo;

  const { data: atualizada, error } = await deps.supabase
    .from("webhook_sources")
    .update(patch)
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .select(COLUNAS_DA_FONTE)
    .single();
  // Fase F3, decisão 3: ativar por aqui também conta contra o teto de integrações.
  if (error || !atualizada) {
    throw erroDePlanoOuGenerico(error, deps.requestId, "webhook_source_update_failed");
  }

  await audit({
    action: "webhook.source_updated",
    ...colunasDeAtorNoAudit(deps.actor),
    organizationId: deps.organizationId,
    resourceType: "webhook_source",
    resourceId: id,
    requestId: deps.requestId,
    // Nunca gravar o valor do segredo no audit log — só o fato da troca.
    metadata: { ...resto, ...(segredo !== undefined ? { secret_changed: true } : {}), actor_type: deps.actor.type },
  });

  const doServidor = await soDoServidor(deps, [id]);
  return fonteVisivel(atualizada as unknown as Record<string, unknown>, doServidor.get(id) ?? SEM_LINHA);
}

/**
 * Remove uma entrada automática da organização. O funil e as etapas ficam; o que
 * deixa de existir é a URL de captação — formulário que ainda a usa para de
 * virar contato, por isso a tool equivalente é `critico`. Fonte de outra
 * organização responde 404.
 */
export async function excluirEntradaAutomatica(deps: DepsDaOperacao, id: string): Promise<void> {
  const antes = await fonteDaOrg(deps, id);

  const { error } = await deps.supabase
    .from("webhook_sources")
    .delete()
    .eq("id", id)
    .eq("organization_id", deps.organizationId);
  if (error) throw new ApiError(500, "internal_error", undefined, deps.requestId, error.message);

  await audit({
    action: "webhook.source_deleted",
    ...colunasDeAtorNoAudit(deps.actor),
    organizationId: deps.organizationId,
    resourceType: "webhook_source",
    resourceId: id,
    requestId: deps.requestId,
    metadata: { name: antes.name, actor_type: deps.actor.type },
  });
}

/** Cifra o segredo com o cliente de servidor; `null` quando a chave de cifra da instalação não está ativa. */
export type CifradorDeSegredo = (texto: string) => Promise<string | null>;

/** Como quem envia assina o corpo — vai junto do segredo na resposta que o entrega. */
export const ASSINATURA_DA_ENTRADA = {
  header: "X-HiperCRM-Signature",
  algorithm: "HMAC-SHA256 hex do corpo cru",
} as const;

/** O segredo HMAC novo: 256 bits aleatórios em hex (64 caracteres, acima do piso de 16 do schema). */
export function gerarSegredoDeEntrada(): string {
  return randomBytes(32).toString("hex");
}

function recusaDeCifra(requestId: string): ApiError {
  return new ApiError(
    422,
    "encryption_unavailable",
    undefined,
    requestId,
    "Não foi possível guardar o segredo com segurança: a chave de cifra desta instalação não está ativa. " +
      "Quem administra o servidor resolve rodando o update.sh, que gera e ativa a chave.",
  );
}

/**
 * Gera um segredo novo e o devolve JÁ cifrado junto do texto claro. O texto claro é do chamador:
 * só pode sair na resposta que o pediu, uma vez (nunca em log, audit nem recibo de idempotência).
 */
export async function novoSegredoDeEntrada(
  requestId: string,
  cifrar: CifradorDeSegredo,
): Promise<{ claro: string; cifrado: string }> {
  const claro = gerarSegredoDeEntrada();
  const cifrado = await cifrar(claro);
  if (cifrado === null) throw recusaDeCifra(requestId);
  return { claro, cifrado };
}

/**
 * Gira o segredo HMAC de uma entrada automática: gera outro, grava cifrado e devolve o texto claro
 * UMA vez. A partir daí o segredo antigo para de valer na hora — o formulário ou o servidor que
 * assina com ele passa a receber 401 até ser atualizado. Entrada de outra organização responde 404.
 */
export async function girarSegredoDaEntrada(
  deps: DepsDaOperacao,
  id: string,
  cifrar: CifradorDeSegredo,
): Promise<{ fonte: FonteVisivel; segredo: string }> {
  const antes = await fonteDaOrg(deps, id);
  const { claro, cifrado } = await novoSegredoDeEntrada(deps.requestId, cifrar);

  const { data: atualizada, error } = await deps.supabase
    .from("webhook_sources")
    .update({
      secret_encrypted: cifrado,
      updated_at: new Date().toISOString(),
      ...autoriaDaMudanca(deps.actor),
    })
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .select(COLUNAS_DA_FONTE)
    .single();
  if (error || !atualizada) {
    throw erroDePlanoOuGenerico(error, deps.requestId, "webhook_source_update_failed");
  }

  await audit({
    action: "webhook.source_secret_rotated",
    ...colunasDeAtorNoAudit(deps.actor),
    organizationId: deps.organizationId,
    resourceType: "webhook_source",
    resourceId: id,
    requestId: deps.requestId,
    // Só o fato da troca — o valor, claro ou cifrado, nunca vai para o audit log.
    metadata: { name: antes.name, actor_type: deps.actor.type },
  });

  return { fonte: fonteVisivel(atualizada as unknown as Record<string, unknown>, { path_token: antes.path_token, has_secret: true }), segredo: claro };
}

export interface RecebimentoDaEntrada {
  id: string;
  recebido_em: string;
  assinatura_valida: boolean | null;
  status: string | null;
  campos_recebidos: string[];
}

/**
 * O que chegou por uma entrada — a prova de que o formulário do cliente funciona.
 *
 * ⚠️ DEVOLVE OS NOMES DOS CAMPOS, NÃO OS VALORES. `payload_parsed` traz o que a
 * pessoa digitou no formulário: nome, telefone, e-mail. Isso é PII, e este
 * retorno vai para dentro do contexto de um modelo de linguagem. Quem precisa
 * do conteúdo tem o contato criado a partir dele, sob as regras de LGPD do repo;
 * quem precisa diagnosticar ("o formulário manda `full_name` e a fonte espera
 * `name`") precisa só das CHAVES — que é exatamente o que resolve o problema.
 */
export async function recebimentosDaEntrada(
  deps: DepsDaOperacao,
  input: { id: string; limite: number },
): Promise<RecebimentoDaEntrada[]> {
  const fonte = await fonteDaOrg(deps, input.id);

  // Pela fonte (`webhook_source_id`, 1083), não pelo token: o arquivo não guarda mais o token do caminho.
  // A organização vai junto porque o agente de IA chega aqui com o cliente admin.
  const { data, error } = await deps.supabase
    .from("webhook_events_log")
    .select("id, received_at, valid_signature, payload_parsed, status")
    .eq("organization_id", deps.organizationId)
    .eq("webhook_source_id", fonte.id)
    .order("received_at", { ascending: false })
    .limit(input.limite);
  if (error) throw new ApiError(500, "internal_error", undefined, deps.requestId, error.message);

  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((e) => ({
    id: e.id as string,
    recebido_em: e.received_at as string,
    assinatura_valida: (e.valid_signature as boolean | null) ?? null,
    status: (e.status as string | null) ?? null,
    campos_recebidos: chavesDo(e.payload_parsed),
  }));
}

function chavesDo(payload: unknown): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  return Object.keys(payload as Record<string, unknown>);
}
