"use client";
/**
 * Form principal de configuração de um mcp_agent (Spec 12 §3 / S-13.11).
 *
 * Renderiza o agent + sua draft mais recente. Carregamento inicial vem do
 * Server Component pai (initial props). Mutations passam por:
 *   - `saveAgentDraftAction` (cria draft nova ou PATCH na existente)
 *   - `publishAgentAction` (versão draft → published; flip atômico via fn)
 *
 * Estados visíveis ao usuário:
 *   - "Publicado vN" (sem draft, valores espelham published)
 *   - "Rascunho vN+1" (sem published)
 *   - "Publicado vN + Rascunho vM" (formulário mostra a draft)
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { AvisoDeLimiteDoPlano } from "@/components/billing/AvisoDeLimiteDoPlano";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TokenCounter } from "@/lib/ui/TokenCounter";
import { Info } from "@/lib/ui/icons";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDoAgente } from "@/lib/redesign/agente";
import Link from "next/link";

import { ehToolIdRemoto } from "@/lib/mcp/servidor-externo/ids";
import { TETO_TOOLS_POR_AGENTE } from "@/lib/mcp/tools/selecao-por-pacote";
import { PROVEDOR_POR_ASSINATURA, PROVEDORES } from "@/lib/ai/pontos/provedores";
import {
  AJUDA_DA_CHAVE_DO_PLANO,
  AVISO_DO_PAR_NAO_PERMITIDO,
  VALOR_DA_OPCAO_DO_PLANO,
  VALOR_DO_PAR_NAO_PERMITIDO,
  opcaoInicialDoAgenteNovo,
  opcoesDeProvedor,
  valorDaOpcaoEmVigor,
} from "@/lib/ai/agents/opcoes-de-provedor";

import { ModelPicker, useModelMeta } from "./ModelPicker";
import { CHAVE_DA_INSTALACAO, CredentialPicker, STATUS_LABEL, findCredential } from "./CredentialPicker";
import { rotuloDoEstadoDoCanal } from "@/lib/channels/estado";
import { bloqueioDePublicacao } from "@/lib/ai/agents/bloqueio-de-publicacao";
import {
  gradeDoHorario,
  gradeTemHoraInvalida,
  horarioParaGravar,
  publicadaIgnoraOHorario,
} from "@/lib/ai/agents/horario-por-dia";
import { mesmoRascunho, RASCUNHO_MUDOU, VERSAO_NO_AR_MUDOU } from "@/lib/ai/agents/mesmo-rascunho";
import type { ItensNomeados } from "@/lib/ai/agents/nomes-da-versao";
import { ToolPicker, useCatalogoDeFerramentas, useFerramentasExternas } from "./ToolPicker";
import { TriggerEditor, type TriggerValue } from "./TriggerEditor";
import { HandoffKeywordsInput } from "./HandoffKeywordsInput";
import { LimiarDeSentimento } from "./LimiarDeSentimento";
import { VozDoAgente } from "./VozDoAgente";
import { FollowupFlowPicker } from "./FollowupFlowPicker";
import {
  FollowupWindowEditor,
  type FollowupWindowValue,
} from "./FollowupWindowEditor";
import { PainelDoOperador } from "./PainelDoOperador";
import { PainelDeSeguranca } from "./PainelDeSeguranca";
import { BasesDoAgente, type MaterialDoAcervo } from "./BasesDoAgente";
import { FunisDoAgente, type CoberturaPorFunil } from "./FunisDoAgente";
import { PublishConfirmDialog } from "./PublishConfirmDialog";
import { ComandosDoCelular } from "./ComandosDoCelular";
import { ServidorExternoNoAtendimento } from "./ServidorExternoNoAtendimento";
import { ServidoresMcpDoAgente } from "./ServidoresMcpDoAgente";
import {
  saveAgentDraftAction,
  publishAgentAction,
  createMcpAgentAction,
} from "../_actions";

import {
  versionCreateSchema,
  agentMcpCreateSchema,
  agentMcpPatchSchema,
} from "@/lib/ai/agents/validation";
import type { SelectableChannel as ChannelSessionLite } from "@/lib/channels/selectable";
import type { AgentRow } from "@/hooks/ai/useAgent";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import type { CredentialRow, Provider } from "@/hooks/ai/useCredentials";
import { credentialStatus } from "@/hooks/ai/useCredentials";
import { agenteUsaChaveDaInstalacao } from "@/lib/ai/modelos-da-instalacao";
import type { FunilDaResposta } from "@/hooks/pipelines/usePipelines";
import { callbacksHabilitados } from "@/lib/followup/callback-policy";

/**
 * O canal oferecido no seletor é exatamente o que `listSelectableChannels`
 * devolve — alias, e não uma cópia da forma, para que a tela não possa divergir
 * de quem monta a lista (é lá que mora o filtro de canal arquivado).
 */
export type { ChannelSessionLite };

/**
 * O id que liga o botão "Publicar" ao TEXTO que diz por que ele está desabilitado.
 *
 * O motivo vivia só no `title` de um span: aparecia com o ponteiro parado em
 * cima. Em tela de toque não existe hover — nunca aparecia —, e o botão
 * desabilitado nem entra na ordem do Tab, então quem navega de teclado também
 * não sabia o que faltava para o agente entrar no ar. Além do texto na tela, o
 * `aria-describedby` do botão aponta para cá: quem chega pelo leitor de tela
 * ouve o motivo junto do rótulo, sem depender de hover.
 */
const ID_DO_MOTIVO_DO_PUBLICAR = "motivo-do-publicar";

interface BaseProps {
  credentials: CredentialRow[];
  /**
   * Provedores cujas chaves vieram na INSTALAÇÃO (o `.env`), e não da tela de
   * Credenciais. Sem isto, o editor exigia uma linha em `ai_provider_credentials`
   * que a instalação pelo kit nunca cria — e o dono caía numa tela onde não
   * conseguia salvar nada.
   */
  provedoresDaInstalacao?: string[];
  /**
   * O provedor que a organização já usa — `organizations.settings.llm.provider`,
   * lido pela página de CRIAÇÃO junto com as credenciais.
   *
   * É o defeito do "agente novo já nasce Anthropic": o formulário oferecia
   * `anthropic` (e "Cadastrar credencial anthropic") para uma organização cuja
   * única chave é da OpenAI. Aqui só o valor chega; quem lê `settings` é a
   * página server component, do mesmo jeito que as credenciais.
   */
  provedorPadrao?: string;
  /**
   * `organizations.settings.llm.default_model`. Só serve para decidir o modo em
   * que o editor abre: agente com outro modelo abre no avançado (doc 434).
   */
  modeloPadrao?: string;
  /**
   * O modelo que a chave do plano pré-escolhe para agente novo — o primeiro de
   * `MODELOS_DA_INSTALACAO` (`modeloPadraoDaInstalacao`), lido pela página.
   * Ausente quando a lista libera todos (`*`): aí nada é pré-escolhido. Só
   * serve para decidir o modo em que o editor abre.
   */
  modeloDoPlano?: string;
  /**
   * Os provedores que ESTA instalação oferece — o servidor filtra por
   * `idsDosProvedoresOferecidos` (a assinatura do ChatGPT só com o módulo
   * `login_codex` ligado). Ausente = sem a assinatura (falha fechada).
   */
  provedoresOferecidos?: readonly string[];
  channelSessions: ChannelSessionLite[];
  routerMembership?: { routerId: string; routerName: string; channelSessionId: string; channelStatus: string | null } | null;
  readOnly?: boolean;
  organizationTimezone?: string;
  /**
   * O módulo opcional `mcp_por_agente` (doc 252) está ligado nesta instalação.
   * Ausente = desligado (falha fechada): a seção Servidores MCP não aparece.
   */
  mcpPorAgente?: boolean;
}

interface EditProps extends BaseProps {
  mode: "edit";
  agent: AgentRow;
  /** Rascunho VIGENTE (mais novo que a publicada) — `null` se não há. */
  draft: AgentVersionRow | null;
  published: AgentVersionRow | null;
  /**
   * A versão de onde o formulário se hidrata: rascunho vigente > publicada >
   * última que existiu. Decidida em `lib/ai/agents/versoes-da-tela.ts`.
   */
  base?: AgentVersionRow | null;
  /** Rascunho anterior à publicada — mostrado como aviso, nunca aberto. */
  draftObsoleto?: AgentVersionRow | null;
  /**
   * A impressão do conteúdo de `draft`, calculada no servidor sobre a mesma linha
   * que a caixa de publicar mostra. Vai junto no publicar: se o rascunho mudou
   * desde então, o servidor recusa.
   */
  impressaoDoRascunho?: string | null;
  /** Agente pausado: a última versão que atendeu, com que a caixa compara. */
  ultimaNoAr?: AgentVersionRow | null;
  /** O nome do que as versões citam, para a caixa de publicar. */
  itensCitados?: ItensNomeados;
}

interface CreateProps extends BaseProps {
  mode: "create";
  /** D-227: o teto de agentes do plano está cheio (frase pronta do servidor); ausente/`null` = pode criar. */
  motivoDoBloqueio?: string | null;
}

type Props = (EditProps | CreateProps) & {
  /**
   * Os funis da organização, para a marcação de escopo (spec 17 passo 3).
   *
   * Vem por PROP e não por hook: a página já é server component e busca o resto
   * do contexto lá: um fetch client-side aqui faria a lista piscar vazia no
   * primeiro render, e "nenhum funil" é exatamente o estado que esta tela usa
   * para dizer algo importante.
   */
  funis?: FunilDaResposta[];
  /** Funis arquivados que seguem marcados no agente — ver `FunisDoAgente`. */
  funisArquivadosMarcados?: FunilDaResposta[];
  /** Quanto de cada funil o assistente sabe percorrer (spec 17 passo 4). */
  cobertura?: CoberturaPorFunil;
  /**
   * O acervo da organização, para o assistente escolher o que consulta (0181).
   *
   * Vem por PROP pelo mesmo motivo dos funis: a página já é server component, e
   * um fetch client-side faria a lista piscar vazia no primeiro render — sendo
   * que "nenhum material" é exatamente o estado que esta seção usa para dizer
   * algo importante.
   */
  materiais?: MaterialDoAcervo[];
};

interface FormState {
  name: string;
  description: string;
  priority: number;
  provider: Provider;
  model: string;
  credential_id: string;
  channel_session_id: string;
  system_prompt: string;
  tool_ids: string[];
  trigger_config: TriggerValue;
  max_steps: number;
  token_budget: number;
  cost_budget_cents: number;
  history_message_window: number;
  history_token_window: number;
  handoff_keywords: string[];
  handoff_tool_enabled: boolean;
  /**
   * A chave por ASSUNTO JURÍDICO (#2097, #2156) — irmã da de cima, só que ela
   * não remove a ferramenta: troca a descrição que manda passar em "questão
   * jurídica". Padrão LIGADO (`?? true` abaixo), como a coluna na versão.
   */
  handoff_legal_enabled: boolean;
  document_reading_enabled: boolean;
  proposal_ai_draft_enabled: boolean;
  cases_enabled: boolean;
  split_messages: boolean;
  split_max_chars: number;
  /** Janela de rajada (ms) do agente. `null` = usa a env da instalação. */
  inbound_debounce_ms: number | null;
  reply_min_interval_ms: number | null;
  followup: FollowupValue;
  voz_enabled: boolean;
  voz_quando: "nunca" | "espelhar" | "sempre";
  // Papel OPERADOR (spec 16 §3.2) — o que mexe no sistema depois da conversa.
  operator_enabled: boolean;
  /** "" = herda o modelo do Conversador (vira null no payload). */
  operator_model: string;
  operator_tool_ids: string[];
  pipeline_ids: string[];
  knowledge_source_ids: string[];
}

interface FollowupValue {
  enabled: boolean;
  flow_pointer_ids: string[];
  callback_enabled: boolean;
  /** Ausente em versões antigas; null = sem janela própria. */
  send_window?: FollowupWindowValue | null;
}

const DEFAULT_FOLLOWUP: FollowupValue = {
  enabled: false,
  flow_pointer_ids: [],
  send_window: null,
  callback_enabled: true,
};

const DEFAULT_TRIGGER: TriggerValue = {
  events: ["message"],
  filters: {
    ignore_groups: true,
    ignore_self: true,
    keyword_regex: null,
    business_hours: null,
  },
  concurrency: "one_per_conversation",
};

const SEM_A_ASSINATURA: readonly string[] = PROVEDORES.map((p) => p.id).filter(
  (id) => id !== PROVEDOR_POR_ASSINATURA,
);

/**
 * O provedor inicial de um agente que ainda não tem versão.
 *
 * Só a lista que o seletor OFERECE vale como resposta: `settings.llm` é jsonb
 * gravado por várias telas, e um id que `PROVEDORES` não conhece cairia num
 * `<Select>` sem opção correspondente — o campo abrindo em branco e o
 * formulário pedindo para escolher de novo. Fora da lista, `anthropic` (o que
 * o seed da instalação sempre teve).
 */
export function provedorInicial(
  provedorPadrao?: string,
  oferecidos: readonly string[] = SEM_A_ASSINATURA,
): Provider {
  if (provedorPadrao && oferecidos.includes(provedorPadrao)) {
    return provedorPadrao as Provider;
  }
  return "anthropic";
}

export function buildState(args: {
  agent?: AgentRow;
  version: AgentVersionRow | null;
  t: (texto: string) => string;
  /**
   * O provedor que a ORGANIZAÇÃO já usa (`organizations.settings.llm.provider`).
   *
   * Sem isto, um agente NOVO nascia `anthropic` — e o formulário mostrava
   * "Cadastrar credencial anthropic" para uma organização que só tem chave da
   * OpenAI. A escolha passa a herdar o que a instalação já decidiu; o `anthropic`
   * continua sendo o último degrau, para instalação que ainda não escolheu nada.
   */
  provedorPadrao?: string;
  provedoresOferecidos?: readonly string[];
}): FormState {
  const { agent, version, t, provedorPadrao, provedoresOferecidos } = args;
  return {
    name: agent?.name ?? "",
    description: agent?.description ?? "",
    priority: agent?.priority ?? 0,
    provider: (version?.provider as Provider) ?? provedorInicial(provedorPadrao, provedoresOferecidos),
    model: version?.model ?? "",
    // `null` gravado = a versão usa a chave da instalação. Sem esta tradução,
    // reabrir o agente mostraria o campo em branco e pediria para escolher de novo.
    credential_id: version ? (version.credential_id ?? CHAVE_DA_INSTALACAO) : "",
    channel_session_id: version?.channel_session_id ?? "",
    // O DEFAULT vira o prompt real do agente se ninguém editar — por isso é
    // traduzido de verdade (não só a interface): em espanhol ele instrui a IA
    // a responder em espanhol, não em pt-BR.
    system_prompt:
      version?.system_prompt ??
      t("Você é um atendente. Responda de forma educada e clara, em pt-BR."),
    tool_ids: version?.tool_ids ?? [],
    trigger_config: (version?.trigger_config as unknown as TriggerValue) ?? DEFAULT_TRIGGER,
    max_steps: version?.max_steps ?? 10,
    token_budget: version?.token_budget ?? 50_000,
    cost_budget_cents: version?.cost_budget_cents ?? 50,
    history_message_window: version?.history_message_window ?? 20,
    history_token_window: version?.history_token_window ?? 8_000,
    handoff_keywords: version?.handoff_keywords ?? [
      "falar com humano",
      "atendente",
      "pessoa real",
    ],
    handoff_tool_enabled: version?.handoff_tool_enabled ?? true,
    handoff_legal_enabled: version?.handoff_legal_enabled ?? true,
    document_reading_enabled: version?.document_reading_enabled ?? true,
    proposal_ai_draft_enabled: version?.proposal_ai_draft_enabled ?? true,
    cases_enabled: version?.cases_enabled ?? false,
    split_messages: version?.split_messages ?? false,
    split_max_chars: version?.split_max_chars ?? 600,
    inbound_debounce_ms: version?.inbound_debounce_ms ?? null,
    reply_min_interval_ms: version?.reply_min_interval_ms ?? null,
    followup: version?.followup
      ? {
          ...DEFAULT_FOLLOWUP,
          ...version.followup,
          callback_enabled: callbacksHabilitados(version.followup),
        }
      : DEFAULT_FOLLOWUP,
    voz_enabled: version?.voz_enabled ?? false,
    voz_quando: version?.voz_quando ?? "espelhar",
    operator_enabled: version?.operator_enabled ?? false,
    // O form usa "" onde o banco usa null — Select controlado não aceita null.
    // A conversão de volta acontece em `toVersionPayload`, num ponto só.
    operator_model: version?.operator_model ?? "",
    operator_tool_ids: version?.operator_tool_ids ?? [],
    // `?? []` = nenhum funil. Agente novo nasce fechado, como o banco.
    pipeline_ids: version?.pipeline_ids ?? [],
    // `?? []` = nenhum material. Mesma direção segura: agir de menos.
    knowledge_source_ids: version?.knowledge_source_ids ?? [],
  };
}

/**
 * As três colunas que moram em `ai_agents`, não em `ai_agent_versions`.
 *
 * Existir separado não é gosto: `versionCreateSchema` é `.strict()` e recusa
 * estes campos, com razão — eles não descrevem a versão. O que faltava era o
 * segundo construtor, e sem ele o modo EDIÇÃO mandava só a versão: a pessoa
 * digitava o nome, via "Rascunho vN salvo.", publicava com sucesso, e o cartão
 * da lista seguia com o nome antigo (issue #463). O modo CRIAÇÃO sempre
 * mandou os três, e é por isso que o defeito só aparecia ao editar.
 */
function toCadastroPayload(s: FormState) {
  return {
    name: s.name.trim(),
    // "" na tela é APAGAR, e apagar é `null` no banco — `undefined` seria
    // "não mexi", e a descrição antiga sobreviveria a um campo esvaziado.
    description: s.description.trim() === "" ? null : s.description.trim(),
    priority: s.priority,
  };
}

function toVersionPayload(s: FormState) {
  return {
    system_prompt: s.system_prompt,
    provider: s.provider,
    model: s.model,
    // O token é da TELA; o contrato da versão é `null` = chave da instalação.
    credential_id: s.credential_id === CHAVE_DA_INSTALACAO ? null : s.credential_id,
    // "" na tela é "ainda não escolhi o número", e no contrato da versão isso é
    // `null`. Sem a tradução, o Zod recusaria a string vazia e o rascunho de
    // quem ainda não conectou o WhatsApp não salvaria — o defeito de origem.
    channel_session_id: s.channel_session_id === "" ? null : s.channel_session_id,
    tool_ids: s.tool_ids,
    // Sempre com a grade (`horario_por_dia`) + espelho: é o salvar que faz um
    // horário antigo com fim antes do início passar a valer. Aplicado aos dois
    // lados da comparação de "alterado", então não suja o formulário sozinho.
    trigger_config: {
      ...s.trigger_config,
      filters: {
        ...s.trigger_config.filters,
        business_hours: horarioParaGravar(s.trigger_config.filters.business_hours),
      },
    },
    max_steps: s.max_steps,
    token_budget: s.token_budget,
    cost_budget_cents: s.cost_budget_cents,
    history_message_window: s.history_message_window,
    history_token_window: s.history_token_window,
    handoff_keywords: s.handoff_keywords,
    handoff_tool_enabled: s.handoff_tool_enabled,
    handoff_legal_enabled: s.handoff_legal_enabled,
    document_reading_enabled: s.document_reading_enabled,
    proposal_ai_draft_enabled: s.proposal_ai_draft_enabled,
    cases_enabled: s.cases_enabled,
    split_messages: s.split_messages,
    split_max_chars: s.split_max_chars,
    inbound_debounce_ms: s.inbound_debounce_ms,
    reply_min_interval_ms: s.reply_min_interval_ms,
    followup: s.followup,
    voz_enabled: s.voz_enabled,
    voz_quando: s.voz_quando,
    operator_enabled: s.operator_enabled,
    // "" (não escolheu) → null (herda o do Conversador). São o mesmo conceito em
    // camadas diferentes, e o mapeamento vive AQUI para não se espalhar.
    operator_model: s.operator_model.trim() === "" ? null : s.operator_model.trim(),
    operator_tool_ids: s.operator_tool_ids,
    pipeline_ids: s.pipeline_ids,
    knowledge_source_ids: s.knowledge_source_ids,
  };
}

/**
 * Os padrões de quem nunca mexeu, lidos do schema da versão — e não copiados à
 * mão: o schema é quem preenche o default ao gravar, então é ele a régua do
 * "este campo foi ajustado" (oficial 1.132, modo simples do editor).
 */
const CAMPOS_DA_VERSAO = versionCreateSchema.shape;
const PADRAO = {
  max_steps: CAMPOS_DA_VERSAO.max_steps.parse(undefined),
  token_budget: CAMPOS_DA_VERSAO.token_budget.parse(undefined),
  cost_budget_cents: CAMPOS_DA_VERSAO.cost_budget_cents.parse(undefined),
  history_message_window: CAMPOS_DA_VERSAO.history_message_window.parse(undefined),
  history_token_window: CAMPOS_DA_VERSAO.history_token_window.parse(undefined),
  handoff_keywords: CAMPOS_DA_VERSAO.handoff_keywords.parse(undefined),
  handoff_legal_enabled: CAMPOS_DA_VERSAO.handoff_legal_enabled.parse(undefined),
  proposal_ai_draft_enabled: CAMPOS_DA_VERSAO.proposal_ai_draft_enabled.parse(undefined),
  cases_enabled: CAMPOS_DA_VERSAO.cases_enabled.parse(undefined),
  split_messages: CAMPOS_DA_VERSAO.split_messages.parse(undefined),
  split_max_chars: CAMPOS_DA_VERSAO.split_max_chars.parse(undefined),
  voz_enabled: CAMPOS_DA_VERSAO.voz_enabled.parse(undefined),
  // Só do fork: quando a voz responde (nunca / espelhar / sempre).
  voz_quando: CAMPOS_DA_VERSAO.voz_quando.parse(undefined),
  operator_enabled: CAMPOS_DA_VERSAO.operator_enabled.parse(undefined),
  priority: agentMcpCreateSchema.shape.priority.parse(undefined),
};

/**
 * O gatilho que a tela grava em todo agente novo (`DEFAULT_TRIGGER`) não é
 * ajuste: comparar com `null` faria TODO agente criado pela tela abrir no
 * avançado. Gatilho ilegível conta como ajuste — melhor mostrar a mais.
 */
const GATILHO = CAMPOS_DA_VERSAO.trigger_config.unwrap();
const GATILHO_PADRAO = GATILHO.parse({});
function gatilhoAjustado(config: unknown): boolean {
  if (config == null) return false;
  const lido = GATILHO.safeParse(config);
  return !lido.success || !mesmoRascunho(lido.data, GATILHO_PADRAO);
}

/** Nulo é "nunca gravado", e nunca gravado é o padrão. */
function difere<T>(valor: T | null | undefined, padrao: T): boolean {
  return valor != null && valor !== padrao;
}

/** O que a organização usa quando ninguém escolhe — ver `temConfiguracaoAvancada`. */
export interface PadraoDaOrganizacao {
  /** `ai_agents.priority` — mora no agente, não na versão. */
  prioridade?: number | null;
  /** `organizations.settings.llm.provider`. Ausente = não há padrão a comparar. */
  provedorPadrao?: string;
  /** `organizations.settings.llm.default_model`. Ausente = não há padrão a comparar. */
  modeloPadrao?: string;
  /** Provedores com chave da instalação: só com ela existe "a chave padrão". */
  provedoresDaInstalacao?: readonly string[];
  /**
   * O que o editor grava num agente NOVO criado pelo modo simples: o par de
   * `opcaoInicialDoAgenteNovo` (a chave do plano, `openrouter` com
   * `credentialId: null`, quando a empresa não conectou o provedor padrão) e,
   * na chave do plano, o modelo que o seletor pré-escolhe (o primeiro de
   * `MODELOS_DA_INSTALACAO`). Sem esta régua, o agente que o simples acabou de
   * criar reabria no avançado só porque `settings.llm` aponta outro provedor.
   */
  escolhaInicial?: { provider: string; credentialId: string | null; modelo?: string };
}

/**
 * O agente tem algum ajuste que o modo simples NÃO mostra? É o que decide o
 * modo em que um agente existente abre (doc 434, opção C): quem já configurou
 * não pode abrir numa tela que esconde o que está ligado.
 *
 * Ferramenta do servidor externo (`mcp_externo:*`) não conta: o modo simples
 * a mostra e a marca — contá-la faria o agente que marcou uma leitura pelo
 * simples reabrir no avançado.
 *
 * Diferenças do fork em relação ao oficial: não há visão de foto nem skills na
 * versão (os campos não existem aqui), e `voz_quando` entra na régua.
 */
export function temConfiguracaoAvancada(
  version: AgentVersionRow | null | undefined,
  org: PadraoDaOrganizacao = {},
): boolean {
  if (!version) return false;
  const inicial = org.escolhaInicial;
  // O par provedor/chave que o simples grava num agente novo é padrão, venha
  // ele de `settings.llm` ou da chave do plano.
  const parInicial =
    !!inicial &&
    version.provider === inicial.provider &&
    (version.credential_id ?? null) === inicial.credentialId;
  const modeloInicial = inicial?.modelo?.trim().toLowerCase();
  const noModeloInicial =
    parInicial && !!modeloInicial && (version.model ?? "").trim().toLowerCase() === modeloInicial;
  const modeloPadrao = org.modeloPadrao?.trim();
  const outroModelo =
    !!modeloPadrao &&
    version.model !== modeloPadrao &&
    `${version.provider}/${version.model}` !== modeloPadrao &&
    !noModeloInicial;
  const outraChave =
    version.credential_id != null &&
    (org.provedoresDaInstalacao ?? []).includes(version.provider) &&
    !parInicial;
  return (
    difere(version.max_steps, PADRAO.max_steps) ||
    difere(version.token_budget, PADRAO.token_budget) ||
    difere(version.cost_budget_cents, PADRAO.cost_budget_cents) ||
    difere(version.history_message_window, PADRAO.history_message_window) ||
    difere(version.history_token_window, PADRAO.history_token_window) ||
    version.inbound_debounce_ms != null ||
    version.reply_min_interval_ms != null ||
    difere(version.voz_enabled, PADRAO.voz_enabled) ||
    difere(version.voz_quando, PADRAO.voz_quando) ||
    difere(version.cases_enabled, PADRAO.cases_enabled) ||
    difere(version.proposal_ai_draft_enabled, PADRAO.proposal_ai_draft_enabled) ||
    difere(version.handoff_legal_enabled, PADRAO.handoff_legal_enabled) ||
    difere(version.operator_enabled, PADRAO.operator_enabled) ||
    difere(version.split_messages, PADRAO.split_messages) ||
    difere(version.split_max_chars, PADRAO.split_max_chars) ||
    (version.handoff_keywords != null &&
      JSON.stringify(version.handoff_keywords) !== JSON.stringify(PADRAO.handoff_keywords)) ||
    (version.tool_ids ?? []).some((id) => !ehToolIdRemoto(id)) ||
    gatilhoAjustado(version.trigger_config) ||
    version.followup?.enabled === true ||
    difere(org.prioridade, PADRAO.priority) ||
    (!!org.provedorPadrao && version.provider !== org.provedorPadrao && !parInicial) ||
    outroModelo ||
    outraChave
  );
}

/** Os campos que o modo simples mostra: erro em qualquer outro mora no avançado. */
const CAMPOS_DO_MODO_SIMPLES = ["name", "system_prompt"];
const AJUDA_DA_LEITURA_DE_DOCUMENTOS =
  "Desligado, o agente não vê o conteúdo nem o nome do arquivo e pede que a pessoa escreva a dúvida ou mande uma foto. Sua equipe continua abrindo o arquivo na conversa. Vale para os próximos documentos e para os que já estão na conversa. Resumos e anotações que a IA já fez não são apagados.";
const PREFERENCIA_DO_MODO = "agente-configuracao-avancada";

/**
 * Os nomes que a página resolveu, mais os das capacidades: elas moram no catálogo
 * que o navegador lê, buscado só com a caixa aberta (no modo simples nada mais o
 * carrega). Sem o catálogo, a capacidade aparece pelo id.
 */
function useNomesDaCaixa(aberta: boolean, itens: ItensNomeados | undefined): ItensNomeados {
  const t = useT();
  const catalogo = useCatalogoDeFerramentas(aberta).data?.tools;
  const externas = useFerramentasExternas(aberta).data;
  return React.useMemo(() => {
    return {
      leituraFalhou: itens?.leituraFalhou ?? true,
      nomes: {
        ...Object.fromEntries((catalogo ?? []).map((c) => [c.id, { nome: t(c.rotulo) }])),
        // Nome dado pelo servidor externo: não é texto nosso, não se traduz.
        ...Object.fromEntries((externas ?? []).map((c) => [c.id, { nome: c.rotulo }])),
        ...itens?.nomes,
      },
    };
  }, [catalogo, externas, itens, t]);
}

export function AgentForm(props: Props) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  // Fase 15: as peças do modo simples que o redesign pinta (`undefined` com a chave desligada).
  const rda = useMarcaDoAgente();
  const funis = props.funis ?? [];
  const materiais = props.materiais ?? [];
  const router = useRouter();
  const isEdit = props.mode === "edit";
  const motivoDoPlano = props.mode === "create" ? (props.motivoDoBloqueio ?? null) : null;
  const readOnly = props.readOnly ?? false;

  // As opções do campo "Empresa de inteligência artificial": a chave do plano e SÓ os provedores
  // que a empresa conectou (credencial ativa e validada). Ver `lib/ai/agents/opcoes-de-provedor.ts`.
  const opcoesDeIA = React.useMemo(
    () =>
      opcoesDeProvedor({
        credenciais: props.credentials.map((c) => ({
          id: c.id,
          provider: c.provider,
          conectada: c.is_active !== false && credentialStatus(c) === "validated",
          criadaEm: (c as { created_at?: string | null }).created_at ?? null,
        })),
        // Só o que a instalação oferece (a assinatura do ChatGPT só com o módulo
        // `login_codex` ligado); a gravação é que recusa um desligado.
        provedoresConhecidos: PROVEDORES.filter((p) =>
          (props.provedoresOferecidos ?? SEM_A_ASSINATURA).includes(p.id),
        ),
      }),
    [props.credentials, props.provedoresOferecidos],
  );

  const baseline = React.useMemo(() => {
    if (isEdit) {
      // `base` já traz a regra (rascunho vigente > publicada > última versão).
      // O fallback existe para chamadores que ainda não a passam; sem ele, um
      // agente pausado abriria no texto padrão e o prompt "sumiria".
      const ref = props.base ?? props.draft ?? props.published;
      return buildState({ agent: props.agent, version: ref, t });
    }
    // Agente NOVO: o provedor que a empresa já usa, se ela o conectou; senão a chave do plano.
    const novo = buildState({
      version: null,
      t,
      provedorPadrao: props.provedorPadrao,
      provedoresOferecidos: props.provedoresOferecidos,
    });
    const inicial = opcaoInicialDoAgenteNovo({ provedorPadrao: props.provedorPadrao, opcoes: opcoesDeIA });
    return {
      ...novo,
      provider: inicial.provider as Provider,
      credential_id: inicial.credentialId ?? CHAVE_DA_INSTALACAO,
    };
  }, [isEdit, props, t, opcoesDeIA]);


  const [form, setForm] = React.useState<FormState>(baseline);
  // Qual opção do campo corresponde ao que o agente tem. Par que o plano não permite (agente antigo em
  // Anthropic na chave da instalação, ou provedor desconectado depois) vira o valor "atual", com aviso.
  const valorDaOpcao = valorDaOpcaoEmVigor({
    provider: form.provider,
    credentialId: form.credential_id,
    marcadorDaInstalacao: CHAVE_DA_INSTALACAO,
    opcoes: opcoesDeIA,
  });
  const parNaoPermitido = valorDaOpcao === VALOR_DO_PAR_NAO_PERMITIDO;
  const [saving, setSaving] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  /** O rascunho ou a versão no ar mudou com a caixa aberta. */
  const [rascunhoMudou, setRascunhoMudou] = React.useState(false);
  /** O que a caixa mostrou por último; `null` = caixa fechada. */
  const [visto, setVisto] = React.useState<string | null>(null);
  const [atualizando, comecarAtualizacao] = React.useTransition();
  const itensDaCaixa = useNomesDaCaixa(confirmOpen, isEdit ? props.itensCitados : undefined);
  const aMostra = isEdit ? `${props.impressaoDoRascunho ?? ""}|${props.published?.id ?? ""}` : "";

  function abrirOuFecharCaixa(aberta: boolean) {
    setConfirmOpen(aberta);
    setVisto(aberta ? aMostra : null);
    if (!aberta) setRascunhoMudou(false);
  }

  // O conteúdo mudou com a caixa aberta: pela recusa do servidor ou por um refresh de fundo
  // (`InterfaceRefresh`). A caixa avisa e o formulário passa a mostrar o que o servidor tem. Publicar só
  // acende sem alteração pendente, então não há edição local a perder; sem isto, o conteúdo antigo ficaria
  // como "alteração pendente", e salvar o gravaria por cima do que a caixa acabou de mostrar.
  // `publishing`: a própria publicação atualiza a página antes de a caixa fechar.
  if (visto !== null && visto !== aMostra && !publishing && props.mode === "edit") {
    setForm(baseline);
    if (props.draft) {
      setVisto(aMostra);
      setRascunhoMudou(true);
    } else {
      // Alguém publicou ou descartou o rascunho nesse meio-tempo: não há o que confirmar.
      setVisto(null);
      setConfirmOpen(false);
      setRascunhoMudou(false);
    }
  }
  /**
   * Qual papel está aberto. Estado LOCAL e não rota: trocar de papel não é
   * navegação — o rascunho é um só, e uma URL por papel faria o usuário achar
   * que salvou um e não o outro.
   */
  const [papel, setPapel] = React.useState<"conversa" | "operacao" | "seguranca">("conversa");
  /**
   * Em que modo o editor abre (doc 434, opção C): agente NOVO abre no simples;
   * agente que já tem ajuste fora do simples abre no avançado. A preferência
   * guardada no navegador só LIGA o avançado — nunca esconde de ninguém o que
   * está ligado no agente dele.
   */
  const opcaoDoAgenteNovo = opcaoInicialDoAgenteNovo({ provedorPadrao: props.provedorPadrao, opcoes: opcoesDeIA });
  const escolhaDoAgenteNovo = {
    provider: opcaoDoAgenteNovo.provider,
    credentialId: opcaoDoAgenteNovo.credentialId,
    // Só a chave do plano pré-escolhe modelo; com chave própria ele é escolhido no avançado.
    modelo: opcaoDoAgenteNovo.credentialId === null ? props.modeloDoPlano : undefined,
  };
  const temAjusteAvancado =
    props.mode === "edit" &&
    temConfiguracaoAvancada(props.base ?? props.draft ?? props.published, {
      prioridade: props.agent.priority,
      provedorPadrao: props.provedorPadrao,
      modeloPadrao: props.modeloPadrao,
      provedoresDaInstalacao: props.provedoresDaInstalacao,
      escolhaInicial: escolhaDoAgenteNovo,
    });
  const [modoAvancado, setModoAvancado] = React.useState(temAjusteAvancado);
  React.useEffect(() => {
    try {
      if (window.localStorage.getItem(PREFERENCIA_DO_MODO) === "true") {
        // Lido na montagem e não no useState: o servidor não tem o navegador, e
        // ler no primeiro render desencontraria a hidratação.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setModoAvancado(true);
      }
    } catch {
      // Navegador sem armazenamento local: vale o modo que o agente decidiu.
    }
  }, []);
  function alterarModoAvancado(avancado: boolean) {
    setModoAvancado(avancado);
    try {
      window.localStorage.setItem(PREFERENCIA_DO_MODO, String(avancado));
    } catch {
      // A tela continua utilizável quando o navegador bloqueia o armazenamento local.
    }
  }

  /**
   * A pergunta é "salvar mudaria alguma coisa?", e não "os dois objetos são
   * idênticos". Por isso a comparação é feita sobre o que SERIA GRAVADO, de
   * forma canônica (ver `lib/ai/agents/mesmo-rascunho.ts`): campo que o servidor
   * completa sozinho e ordem de chaves do `jsonb` deixavam `dirty` verdadeiro
   * para sempre, e o botão "Publicar" cinza com "Salve o rascunho antes de
   * publicar" — medido numa instalação em produção, com o agente preso na versão
   * anterior até alguém publicar por fora da tela.
   */
  const dirty = !mesmoRascunho(
    { cadastro: toCadastroPayload(form), versao: toVersionPayload(form) },
    { cadastro: toCadastroPayload(baseline), versao: toVersionPayload(baseline) },
  );

  function patch(p: Partial<FormState>) {
    setForm((prev) => ({ ...prev, ...p }));
  }

  // Escolher outra opção limpa o modelo (ele depende da empresa de IA). A chave do plano grava a
  // OpenRouter com "a chave desta instalação"; um provedor conectado grava a credencial dele.
  function escolherOpcaoDeIA(valor: string) {
    const opcao = opcoesDeIA.find((o) => o.valor === valor);
    if (!opcao) return;
    patch({
      provider: opcao.provider as Provider,
      credential_id: opcao.credentialId ?? CHAVE_DA_INSTALACAO,
      model: "",
    });
  }

  const cred = findCredential(props.credentials, form.credential_id);
  // Sem chave própria, o agente roda na chave da instalação e só os modelos
  // liberados em MODELOS_DA_INSTALACAO (o servidor aplica a mesma regra).
  const naChaveDaInstalacao = agenteUsaChaveDaInstalacao({
    provedor: form.provider,
    credentialId: form.credential_id,
    marcadorDaInstalacao: CHAVE_DA_INSTALACAO,
    credenciais: props.credentials.map((c) => ({ provider: c.provider, validada: credentialStatus(c) === "validated" })),
  });
  const credSt = cred ? credentialStatus(cred) : null;
  const channelSession = props.channelSessions.find((c) => c.id === form.channel_session_id);
  const modelMeta = useModelMeta(form.provider, form.model);

  /**
   * Os avisos que protegem o usuário aparecem nos DOIS modos (doc 434): o modo
   * simples esconde campo, nunca o motivo de o agente não atender.
   *
   * NÃO é erro: é o estado normal de quem ainda não pareou o aparelho. Antes,
   * esta linha era vermelha e vinha de `validation`, que também travava o botão
   * de salvar — o dono de uma instalação nova escrevia o prompt inteiro e não
   * conseguia guardar nada.
   */
  const avisoSemNumero =
    !form.channel_session_id && !props.routerMembership ? (
      <p className="text-xs text-muted-foreground">
        {props.channelSessions.length === 0 ? (
          <>
            {t("Nenhum número conectado ainda — o rascunho salva sem ele.")}{" "}
            <Link
              href="/app/connections"
              className="font-medium text-foreground underline underline-offset-4"
            >
              {t("Conectar WhatsApp")}
            </Link>{" "}
            {t("para poder publicar.")}
          </>
        ) : (
          t("Escolha o número para poder publicar. Sem ele, o rascunho salva mas não atende.")
        )}
      </p>
    ) : null;

  /**
   * O caminho para conseguir (ou trocar) um número vale com ou sem número
   * escolhido, e nos DOIS modos. Desde 15/10/2026 Conexões não está no menu
   * lateral, e o único link que existia aparecia só com ZERO números conectados
   * (esse caso é o `avisoSemNumero`, que já traz o seu link).
   */
  const caminhoParaConexoes =
    props.channelSessions.length > 0 ? (
      <p className="text-xs text-muted-foreground">
        <Link
          href="/app/connections"
          className="font-medium text-foreground underline underline-offset-4"
        >
          {t("Gerenciar números em Conexões")}
        </Link>
      </p>
    ) : null;

  /**
   * O editor das instruções é UM nos dois modos: contador, fonte e a ausência
   * de `maxLength` são o mesmo conserto (#3951) — uma cópia no modo simples
   * voltaria a cortar a colagem em 20.000.
   */
  function cartaoDoPrompt(titulo: string, rotulo?: string, simples = false) {
    return (
      <Card data-rd-agente={simples ? rda("cartao") : undefined} className="space-y-2 p-4">
        <div className="flex items-center justify-between">
          <h3 data-rd-agente={simples ? rda("titulo") : undefined} className="text-sm font-medium">{titulo}</h3>
          <div className="flex items-center gap-2">
            {/* O contador é o aviso que chega ANTES do erro: quem cola um
                texto grande vê na hora que ele não vai caber, em vez de
                descobrir depois — ou nunca. */}
            <span
              data-testid="contador-do-prompt"
              className={
                form.system_prompt.trim().length > 20000
                  ? "text-xs text-destructive"
                  : "text-xs text-muted-foreground"
              }
            >
              {form.system_prompt.trim().length.toLocaleString(tagDoIdioma)}/{(20000).toLocaleString(tagDoIdioma)}
            </span>
            <TokenCounter
              text={form.system_prompt}
              contextWindow={modelMeta?.context_window ?? null}
              className="text-xs"
            />
          </div>
        </div>
        <Textarea
          value={form.system_prompt}
          onChange={(e) => patch({ system_prompt: e.target.value })}
          disabled={disabled}
          rows={12}
          /**
           * SEM `maxLength`, e é o conserto — não um esquecimento.
           *
           * O navegador aplica o atributo na COLAGEM, sem evento e sem
           * aviso: o que passa do limite não entra no campo. Cinco versões
           * de um agente em produção foram salvas com exatamente 19.999
           * caracteres, a última cortada no meio de uma frase, e o aviso
           * logo acima — "passaram de 20.000" — era inalcançável, porque o
           * estado nunca podia exceder o teto que o atributo já impunha.
           *
           * Sem ele o texto inteiro entra, a validação dispara e o autor lê
           * quanto precisa cortar. Limite que recusa é honesto; limite que
           * corta em silêncio faz o autor publicar o que não escreveu.
           */
          spellCheck={false}
          className="font-mono text-xs"
          aria-label={rotulo}
          aria-invalid={!!validation.system_prompt}
        />
        {validation.system_prompt ? (
          <p className="text-xs text-destructive">{validation.system_prompt}</p>
        ) : null}
      </Card>
    );
  }

  // ---------------------------------------------------------------------
  // Validação (espelha versionCreateSchema, no client; server revalida).
  // ---------------------------------------------------------------------
  const validation = React.useMemo(() => {
    const errors: Record<string, string> = {};
    // As mensagens abaixo aparecem embaixo do campo ANTES de a pessoa tentar
    // salvar, então são escritas como INSTRUÇÃO ("dê um nome") e não como
    // acusação ("nome obrigatório") — um formulário recém-aberto acusando o
    // usuário de errar é a primeira coisa que ele vê nesta tela.
    if (form.name.trim().length === 0) errors.name = t("Dê um nome para este agente.");
    if (form.name.length > 120) errors.name = t("O nome pode ter até 120 caracteres.");
    // A rota REST já cobra `0..1000` (`app/api/v1/ai/agents/[id]/route.ts:90`).
    // Sem a mesma régua aqui, o número inválido só reprovaria no servidor e o
    // aviso chegaria como erro genérico, depois de a versão já ter sido gravada.
    if (!Number.isInteger(form.priority) || form.priority < 0 || form.priority > 1000)
      errors.priority = t("A ordem de preferência vai de 0 a 1000.");
    if (form.system_prompt.trim().length < 10)
      errors.system_prompt = t("Escreva as instruções do agente (pelo menos uma frase).");
    // `.trim()` porque é o que o servidor mede: `z.string().trim().max(20000)`
    // em lib/ai/agents/validation.ts — o trim roda ANTES do max. Duas réguas
    // diferentes barrariam aqui um texto que o servidor aceitaria.
    const tamanhoDoPrompt = form.system_prompt.trim().length;
    if (tamanhoDoPrompt > 20000)
      errors.system_prompt =
        `${t("As instruções têm")} ${tamanhoDoPrompt.toLocaleString(tagDoIdioma)} ${t("caracteres, e o máximo é 20.000. Corte")} ` +
        `${(tamanhoDoPrompt - 20000).toLocaleString(tagDoIdioma)} ${t("para conseguir salvar.")}`;
    // O par provedor/chave que o plano não permite (ou que a empresa desconectou) não salva nem
    // publica: o servidor recusa o mesmo (`lib/ai/agents/provedor-permitido.ts`).
    if (parNaoPermitido)
      errors.provider = `${t("Empresa de IA")} ${form.provider}: ${t(AVISO_DO_PAR_NAO_PERMITIDO)}.`;
    if (!form.model) errors.model = t("Escolha o modelo de inteligência artificial.");
    if (!form.credential_id)
      errors.credential_id = t("Escolha a chave de acesso da empresa de inteligência artificial.");
    // Escolher "a chave desta instalação" para um provedor que a instalação NÃO
    // tem seria publicar um agente que morre em toda mensagem. A mesma recusa
    // existe no servidor (rota de versões); aqui ela chega antes do clique.
    if (
      form.credential_id === CHAVE_DA_INSTALACAO &&
      !(props.provedoresDaInstalacao ?? []).includes(form.provider)
    )
      errors.credential_id = `${t("Esta instalação não tem chave de")} ${form.provider}. ${t("Escolha outra empresa de IA ou cadastre uma chave.")}`;
    // ⚠️ O NÚMERO NÃO ENTRA AQUI — de propósito, e não por esquecimento.
    //
    // Esta lista é o que impede de SALVAR. Exigir o número aqui travava o
    // rascunho de toda instalação fresca: sem WhatsApp pareado não existe uma
    // linha em `channel_sessions`, o seletor abria vazio, e o dono que acabou de
    // escrever o prompt do atendente não conseguia guardá-lo — tinha de escolher
    // de uma lista sem opção. Escrever quem o agente é e conectar o aparelho são
    // dois dias diferentes na vida de quem instala.
    //
    // Quem cobra o número é `bloqueioDePublicacao` (logo abaixo): sem ele o
    // agente não vai ao ar, e o botão "Publicar" explica o que falta.
    // Dia ligado com a hora apagada: a linha da grade já mostra "Escolha o
    // horário"; aqui é o que impede salvar, com a mesma frase (o Zod daria uma
    // mensagem genérica).
    const horario = form.trigger_config.filters.business_hours;
    if (horario && gradeTemHoraInvalida(gradeDoHorario(horario)))
      errors.trigger_config = t("Escolha o horário");
    // Ligado sem dia nenhum: o motor responderia a qualquer hora. A mesma
    // recusa existe no Zod do servidor (`AVISO_NENHUM_DIA_LIGADO`).
    if (horario && Object.keys(gradeDoHorario(horario)).length === 0)
      errors.trigger_config = t("Ligue pelo menos um dia ou desligue o horário de funcionamento.");
    if (form.tool_ids.length > TETO_TOOLS_POR_AGENTE)
      errors.tool_ids = `${t("Máximo de")} ${TETO_TOOLS_POR_AGENTE} ${t("capacidades por agente.")}`;

    // Tenta o schema completo:
    if (Object.keys(errors).length === 0) {
      const parsed = versionCreateSchema.safeParse(toVersionPayload(form));
      if (!parsed.success) {
        const flat = parsed.error.flatten();
        const first = Object.entries(flat.fieldErrors)[0];
        if (first) errors[first[0]] = first[1]?.[0] ?? t("Campo inválido.");
      }
    }
    return errors;
  }, [form, t, parNaoPermitido]);

  const isValid = Object.keys(validation).length === 0;
  /** O primeiro erro que mora num campo que o modo simples não mostra. */
  const erroEmCampoAvancado =
    Object.entries(validation).find(([campo]) => !CAMPOS_DO_MODO_SIMPLES.includes(campo))?.[1] ??
    null;

  /**
   * A dica do botão "Publicar" — uma frase, vinda de UM motivo.
   *
   * A régua é `lib/ai/agents/bloqueio-de-publicacao.ts`, e ela saiu daqui porque
   * aqui ela estava errada para o caso mais comum do produto: perguntava por uma
   * LINHA de credencial (`cred`), e "a chave desta instalação" não é uma linha —
   * é `credential_id: null`. Quem instalou pelo kit e nunca abriu a tela de
   * Credenciais via o botão desabilitado para sempre, pedindo para escolher a
   * chave que tinha acabado de escolher.
   */
  const publishBlockReason = React.useMemo(() => {
    if (!isEdit) return t("Salve o agente antes de publicar.");
    const motivo = bloqueioDePublicacao({
      temRascunhoVigente: !!props.draft,
      formularioValido: isValid,
      alteracoesNaoSalvas: dirty,
      provedor: form.provider,
      chave: {
        daInstalacao: form.credential_id === CHAVE_DA_INSTALACAO,
        instalacaoTemChaveDoProvedor: (props.provedoresDaInstalacao ?? []).includes(
          form.provider,
        ),
        estadoDaCredencialDaOrg: credSt,
      },
      numero: { estado: channelSession?.status ?? null },
      roteador: props.routerMembership
        ? { estadoDoCanal: props.routerMembership.channelStatus }
        : null,
    });
    if (!motivo) return null;
    switch (motivo.codigo) {
      case "sem_rascunho":
        return t("Sem rascunho para publicar.");
      case "formulario_invalido":
        return t("Resolva os erros do formulário.");
      case "alteracoes_nao_salvas":
        return t("Salve o rascunho antes de publicar.");
      case "instalacao_sem_chave_do_provedor":
        return `${t("Esta instalação não tem chave de")} ${motivo.provedor}. ${t("Escolha outra empresa de IA ou cadastre uma chave.")}`;
      case "sem_chave":
        return t("Escolha a chave de acesso da empresa de inteligência artificial.");
      case "chave_nao_utilizavel":
        return `${t("Credencial")} ${motivo.provedor} ${motivo.estado === "invalid" ? t("inválida") : t("ainda não validada")}.`;
      case "sem_numero":
        return t(
          "Escolha por qual número de WhatsApp ele atende. O rascunho está salvo; conecte um número em Conexões e volte aqui para publicar.",
        );
      case "numero_desconectado":
        return `${t("Número WhatsApp não está conectado (status:")} ${motivo.estado}).`;
    }
  }, [isEdit, props, isValid, dirty, credSt, form.provider, form.credential_id, channelSession, t]);

  // ---------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------

  async function handleSave() {
    if (!isValid) {
      const first = Object.values(validation)[0];
      // Erro num campo que o modo simples não mostra: abre o avançado e leva o
      // foco até ele — senão o salvar "falha sem motivo visível".
      const campo = Object.keys(validation)[0];
      if (campo && !CAMPOS_DO_MODO_SIMPLES.includes(campo)) {
        // Desvio para consertar um campo, não preferência: o mesmo caminho do
        // aviso, sem gravar no navegador.
        setModoAvancado(true);
        window.requestAnimationFrame(() => {
          const alvo = document.getElementById(campo);
          if (!alvo) return;
          alvo.scrollIntoView({ behavior: "smooth", block: "center" });
          alvo.focus();
        });
      }
      toast.error(first ?? t("Formulário inválido."));
      return;
    }
    setSaving(true);
    try {
      if (isEdit) {
        // A mesma régua do cadastro que a Server Action valida de novo
        // (_actions.ts, `agentMcpPatchSchema` — não a da rota REST, que é
        // `agentPatchSchema` e diverge em name/description), aqui só para o erro
        // aparecer no campo em vez de voltar como 500 depois de a versão já ter
        // sido gravada.
        const cadastro = agentMcpPatchSchema.safeParse(toCadastroPayload(form));
        if (!cadastro.success) {
          toast.error(t("Validação falhou."));
          return;
        }
        const res = await saveAgentDraftAction(
          props.agent.id,
          toVersionPayload(form),
          cadastro.data,
        );
        if (!res.ok) {
          toast.error(res.message ?? `${t("Erro")}: ${res.error}`);
          return;
        }
        toast.success(`${t("Rascunho")} v${res.data!.version_number} ${t("salvo.")}`);
        router.refresh();
      } else {
        const payload = {
          name: form.name,
          description: form.description.trim() === "" ? undefined : form.description,
          priority: form.priority,
          version: toVersionPayload(form),
        };
        const validated = agentMcpCreateSchema.safeParse(payload);
        if (!validated.success) {
          toast.error(t("Validação falhou."));
          return;
        }
        const res = await createMcpAgentAction(validated.data);
        if (!res.ok) {
          toast.error(res.message ?? `${t("Erro")}: ${res.error}`);
          return;
        }
        toast.success(t("Agente criado."));
        router.push(`/app/ai/agents/${res.data!.agent_id}`);
      }
    } finally {
      setSaving(false);
    }
  }

  async function handlePublish() {
    if (!isEdit || !props.draft) return;
    setPublishing(true);
    try {
      const res = await publishAgentAction(
        props.agent.id,
        props.draft.id,
        props.impressaoDoRascunho ?? "",
        props.published?.id ?? null,
      );
      if (!res.ok) {
        if (res.error === RASCUNHO_MUDOU || res.error === VERSAO_NO_AR_MUDOU) {
          // A caixa segue aberta e recarrega com o conteúdo novo.
          setRascunhoMudou(true);
          comecarAtualizacao(() => router.refresh());
          return;
        }
        abrirOuFecharCaixa(false);
        toast.error(`${t("Falha ao publicar:")} ${res.error}`);
        return;
      }
      toast.success(`v${props.draft.version_number} ${t("publicada e ativa.")}`);
      abrirOuFecharCaixa(false);
      router.refresh();
    } finally {
      setPublishing(false);
    }
  }

  function handleReset() {
    setForm(baseline);
  }

  const disabled = readOnly || saving || publishing;

  // Status badge
  const statusBadge = (() => {
    if (!isEdit) return <Badge variant="secondary">{t("Novo")}</Badge>;
    const pubN = props.published?.version_number;
    const draftN = props.draft?.version_number;
    if (pubN && draftN) {
      return (
        <Badge variant="secondary">
          {t("Publicado")} v{pubN} + {t("Rascunho")} v{draftN}
        </Badge>
      );
    }
    if (pubN) {
      // O rascunho anterior à publicada não abre nem publica — mas some da tela
      // sem explicação se ninguém o nomear, e aí o autor procura por um trabalho
      // que acha ter perdido. Ele continua no Histórico.
      const obsoleta = props.draftObsoleto?.version_number;
      return (
        <Badge
          variant="default"
          title={
            obsoleta
              ? `${t("O rascunho v")}${obsoleta}${t(" é anterior a esta versão e foi superado por ela — ele continua no Histórico.")}`
              : undefined
          }
        >
          {t("Publicado")} v{pubN}
          {obsoleta ? ` ${t("(rascunho v")}${obsoleta}${t(" superado)")}` : ""}
        </Badge>
      );
    }
    if (draftN) return <Badge variant="outline">{t("Rascunho")} v{draftN}</Badge>;
    // Sem rascunho e sem publicada: o formulário abriu da última versão que
    // existiu (props.base), e não do texto padrão. Dizer isso é o que impede o
    // autor de achar que o prompt sumiu — e de salvar por cima achando que não.
    if (props.base) {
      return (
        <Badge variant="outline">
          {t("Pausado")} {t("· editando a v")}{props.base.version_number}
        </Badge>
      );
    }
    return <Badge variant="outline">{t("Sem versão")}</Badge>;
  })();

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-semibold tracking-tight">
              {isEdit ? props.agent.name : t("Novo agente")}
            </h2>
            {statusBadge}
          </div>
          {isEdit && props.agent.description ? (
            <p className="text-xs text-muted-foreground">{props.agent.description}</p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isEdit ? (
            <Button
              variant="outline"
              onClick={handleReset}
              disabled={!dirty || disabled}
            >
              {t("Descartar alterações")}
            </Button>
          ) : null}
          <Button
            onClick={handleSave}
            disabled={(!dirty && isEdit) || disabled || !isValid || motivoDoPlano !== null}
          >
            {saving ? t("Salvando…") : isEdit ? t("Salvar rascunho") : t("Criar agente")}
          </Button>
          {isEdit ? (
            <span title={publishBlockReason ?? undefined}>
              <Button
                variant="default"
                onClick={() => abrirOuFecharCaixa(true)}
                disabled={disabled || publishBlockReason !== null}
                aria-describedby={publishBlockReason ? ID_DO_MOTIVO_DO_PUBLICAR : undefined}
              >
                {publishing
                  ? t("Publicando…")
                  : props.draft
                    ? `${t("Publicar v")}${props.draft.version_number}`
                    : t("Publicar")}
              </Button>
            </span>
          ) : null}
        </div>
      </div>

      {motivoDoPlano && (
        <AvisoDeLimiteDoPlano motivo={motivoDoPlano} testId="aviso-limite-de-agentes" className="text-xs text-destructive" />
      )}

      {/*
        O MOTIVO NA TELA, não só no `title` (issue #951).

        O `title` do span acima continua ali para quem usa mouse, mas ele é
        hover: em tela de toque não existe, e um botão desabilitado nem entra na
        ordem do Tab — a explicação do bloqueio ficava inalcançável justamente
        para quem mais precisa dela. Aqui o MESMO motivo (`publishBlockReason`) é
        texto da tela, e o `aria-describedby` do botão o anuncia junto do rótulo.
      */}
      {isEdit && publishBlockReason ? (
        <p
          id={ID_DO_MOTIVO_DO_PUBLICAR}
          data-testid={ID_DO_MOTIVO_DO_PUBLICAR}
          role="status"
          aria-live="polite"
          className="-mt-2 text-xs text-muted-foreground"
        >
          {publishBlockReason}
        </p>
      ) : null}

      {/*
        NAVEGAÇÃO POR PAPEL (spec 16 §6). Um form só, um save só — os papéis são
        SEÇÕES, não telas separadas: separá-las em abas com save próprio faria o
        usuário publicar metade da configuração e criaria dois caminhos para o
        mesmo `ai_agent_versions`.

        Os rótulos dizem o que cada papel FAZ. "Conversador"/"Operador" é o nosso
        vocabulário interno; quem configura pensa em "quem fala com meu cliente" e
        "quem organiza minha casa".
      */}
      <div className="flex flex-wrap gap-1 border-b" role="tablist" aria-label={t("Papéis do agente")}>
        {(
          [
            ["conversa", t("Conversa com o cliente")],
            ["operacao", t("Organiza o sistema")],
            // O TERCEIRO PAPEL. O rótulo diz o que ele FAZ, como os outros dois:
            // "Segurança" é o nosso nome; quem configura quer saber o que é
            // conferido antes de a mensagem chegar ao cliente dele.
            ["seguranca", t("Confere antes de enviar")],
          ] as const
        ).map(([id, rotulo]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={papel === id}
            data-testid={`papel-${id}`}
            onClick={() => setPapel(id)}
            className={
              papel === id
                ? "border-b-2 border-foreground px-3 py-2 text-sm font-medium"
                : "border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
            }
          >
            {t(rotulo)}
          </button>
        ))}
      </div>

      {papel === "seguranca" ? <PainelDeSeguranca /> : null}

      {papel === "operacao" ? (
        <PainelDoOperador
          enabled={form.operator_enabled}
          onEnabledChange={(v) => patch({ operator_enabled: v })}
          model={form.operator_model}
          onModelChange={(v) => patch({ operator_model: v })}
          provider={form.provider}
          toolIds={form.operator_tool_ids}
          onToolIdsChange={(ids) => patch({ operator_tool_ids: ids })}
          modeloDoConversador={form.model}
          agentId={props.mode === "edit" ? props.agent.id : null}
          restritoAoPlano={naChaveDaInstalacao}
          disabled={disabled}
        />
      ) : null}

      {/* Fica na aba de OPERAÇÃO e não na de conversa: é permissão de mexer em
          negócio, não de falar com cliente — a mesma separação que a spec 16
          impôs no resto da tela. */}
      {papel === "operacao" ? (
        <FunisDoAgente
          funis={funis}
          arquivados={props.funisArquivadosMarcados}
          cobertura={props.cobertura}
          value={form.pipeline_ids}
          onChange={(ids) => patch({ pipeline_ids: ids })}
          disabled={disabled}
        />
      ) : null}

      {papel === "conversa" ? (
        <div className="flex flex-col gap-4">
          {rda("modo") ? (
            // Redesign (fase 15): o seletor segmentado do v2, com a MESMA ação da barra do oficial.
            <div data-rd-agente={rda("modo")}>
              <div data-rd-agente={rda("seg")} role="group" aria-label={t("Modo do editor")}>
                <button type="button" aria-pressed={!modoAvancado} onClick={() => alterarModoAvancado(false)}>
                  {t("Simples")}
                </button>
                <button type="button" aria-pressed={modoAvancado} onClick={() => alterarModoAvancado(true)}>
                  {t("Avançado")}
                </button>
              </div>
              <span data-rd-agente={rda("modo-ajuda")}>
                {modoAvancado
                  ? t("Todos os ajustes do agente.")
                  : t("O essencial para o agente começar a atender.")}
              </span>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-md border p-3">
              <span className="text-sm font-medium">
                {modoAvancado ? t("Configuração avançada") : t("Configuração simples")}
              </span>
              <Button
                type="button"
                variant="outline"
                onClick={() => alterarModoAvancado(!modoAvancado)}
              >
                {modoAvancado ? t("Usar modo simples") : t("Abrir configurações avançadas")}
              </Button>
            </div>
          )}
          {!modoAvancado ? (
            <div data-rd-agente={rda("simples")} className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {temAjusteAvancado ? (
                <div
                  data-rd-agente={rda("aviso")}
                  className="col-span-full rounded-md border border-warning/40 p-3 text-sm"
                  role="status"
                >
                  {rda("aviso") ? (
                    // No v2 não há "configurações avançadas": o seletor diz "Avançado".
                    t("Este agente tem ajustes avançados. Abra o modo Avançado para conferir.")
                  ) : (
                    <>
                      {t("Este agente tem ajustes avançados.")}{" "}
                      {t("Abra as configurações avançadas para conferir.")}
                    </>
                  )}
                </div>
              ) : null}
              {/* Erro num campo que o modo simples não mostra desliga o "Salvar"
                  sem motivo visível — então o motivo aparece aqui, com a porta. */}
              {erroEmCampoAvancado ? (
                <div
                  data-rd-agente={rda("erro")}
                  className="col-span-full flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
                  role="alert"
                  data-testid="erro-em-campo-avancado"
                >
                  <span>{erroEmCampoAvancado}</span>
                  {/* Desvio para consertar um campo, não preferência: não grava no
                      navegador, senão todo agente novo passaria a abrir no avançado. */}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setModoAvancado(true)}
                  >
                    {t("Abrir configurações avançadas")}
                  </Button>
                </div>
              ) : null}

              <Card data-rd-agente={rda("cartao")} className="space-y-3 p-4">
                <h3 data-rd-agente={rda("titulo")} className="text-sm font-medium">{t("Quem é")}</h3>
                <div className="space-y-1">
                  <Label htmlFor="simple-agent-name">{t("Nome")}</Label>
                  <Input
                    id="simple-agent-name"
                    value={form.name}
                    onChange={(e) => patch({ name: e.target.value })}
                    disabled={disabled}
                    maxLength={120}
                    aria-invalid={!!validation.name}
                  />
                  {validation.name ? (
                    <p className="text-xs text-destructive">{validation.name}</p>
                  ) : null}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="simple-agent-description">{t("Descrição")}</Label>
                  <Textarea
                    id="simple-agent-description"
                    value={form.description}
                    onChange={(e) => patch({ description: e.target.value })}
                    disabled={disabled}
                    rows={2}
                    maxLength={2000}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="simple-channel-session">{t("Número conectado")}</Label>
                  <Select
                    value={form.channel_session_id || undefined}
                    onValueChange={(v) => patch({ channel_session_id: v })}
                    disabled={disabled}
                  >
                    <SelectTrigger id="simple-channel-session">
                      <SelectValue placeholder={t("Selecione um número")} />
                    </SelectTrigger>
                    <SelectContent>
                      {props.channelSessions.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.display_name}
                          {s.phone_number ? ` · ${s.phone_number}` : ""} ·{" "}
                          {rotuloDoEstadoDoCanal(s.status, t)}
                        </SelectItem>
                      ))}
                      {props.channelSessions.length === 0 ? (
                        <SelectItem value="__none__" disabled>
                          {t("Nenhum número conectado")}
                        </SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                  {avisoSemNumero}
                  {caminhoParaConexoes}
                </div>
                {/* O seletor de modelo mora no avançado, mas é ele quem escolhe o
                    modelo padrão da chave do plano (`preselecionarPadrao`). Montado
                    escondido enquanto não há modelo, o agente novo salva pelo
                    simples sem abrir o avançado. Só do fork: o oficial não tem a
                    pré-seleção. */}
                {!form.model ? (
                  <div className="hidden" aria-hidden>
                    <ModelPicker
                      provider={form.provider}
                      value={form.model}
                      onChange={(modelId) => patch({ model: modelId })}
                      disabled={disabled}
                      id="simple-model"
                      restritoAoPlano={naChaveDaInstalacao}
                      preselecionarPadrao
                    />
                  </div>
                ) : null}
              </Card>
              {cartaoDoPrompt(t("Instruções"), t("Instruções do agente"), true)}
              <div data-rd-agente={rda("grupo")} className="space-y-4" data-testid="de-onde-tira-as-respostas">
                <h3 data-rd-agente={rda("titulo")} className="text-sm font-medium">{t("De onde tira as respostas")}</h3>
                <BasesDoAgente
                  materiais={materiais}
                  value={form.knowledge_source_ids}
                  onChange={(ids) => patch({ knowledge_source_ids: ids })}
                  agentId={isEdit && !readOnly ? props.agent.id : undefined}
                  consultaObrigatoriaInicial={
                    props.mode === "edit" ? (props.agent.config ?? {}).consultar_base_sempre : undefined
                  }
                  disabled={disabled}
                />
                {isEdit && !readOnly ? (
                  <ServidorExternoNoAtendimento
                    agentId={props.agent.id}
                    inicial={(props.agent.config ?? {}).mcp_externo_no_atendimento}
                    toolIds={form.tool_ids}
                    onChangeToolIds={(ids) => patch({ tool_ids: ids })}
                    disabled={disabled}
                    simples
                  />
                ) : null}
                {isEdit && !readOnly && props.mcpPorAgente === true ? (
                  <ServidoresMcpDoAgente
                    agentId={props.agent.id}
                    toolIds={form.tool_ids}
                    onChangeToolIds={(ids) => patch({ tool_ids: ids })}
                    disabled={disabled}
                    simples
                  />
                ) : null}
                {!isEdit ? (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Depois de criar o agente, você escolhe aqui as ferramentas do seu sistema (MCP) que ele pode consultar.",
                    )}
                  </p>
                ) : null}
              </div>

              <Card data-rd-agente={rda("cartao")} className="space-y-3 p-4">
                <h3 data-rd-agente={rda("titulo")} className="text-sm font-medium">{t("Arquivos que o cliente envia")}</h3>
                <div data-rd-agente={rda("interruptor")} className="flex items-center gap-2">
                  <Switch
                    id="simple-document-reading"
                    checked={form.document_reading_enabled}
                    onCheckedChange={(v) => patch({ document_reading_enabled: v })}
                    disabled={disabled}
                  />
                  <Label htmlFor="simple-document-reading">{t("Ler PDF e documentos que o cliente envia")}</Label>
                </div>
                <p className="text-xs text-muted-foreground">{t(AJUDA_DA_LEITURA_DE_DOCUMENTOS)}</p>
              </Card>

              <Card data-rd-agente={rda("cartao")} className="space-y-3 p-4">
                <h3 data-rd-agente={rda("titulo")} className="text-sm font-medium">{t("Passar para uma pessoa")}</h3>
                <div data-rd-agente={rda("interruptor")} className="flex items-center gap-2">
                  <Switch
                    id="simple-handoff-enabled"
                    checked={form.handoff_tool_enabled}
                    onCheckedChange={(v) => patch({ handoff_tool_enabled: v })}
                    disabled={disabled}
                  />
                  <Label htmlFor="simple-handoff-enabled">
                    {t("Permitir que o agente chame uma pessoa quando precisar")}
                  </Label>
                </div>
              </Card>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Two-column grid */}
      {/* Modo simples DESMONTA a grade avançada (não só esconde): senão o mesmo campo
          existiria duas vezes e os cartões de MCP teriam dois interruptores com estado próprio. */}
      {modoAvancado ? (
      <div className={papel === "conversa" ? "grid grid-cols-1 gap-4 lg:grid-cols-2" : "hidden"}>
        {/* COLUMN 1 */}
        <div className="space-y-4">
          {/* Identification */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Quem é este agente")}</h3>
            <div className="space-y-1">
              <Label htmlFor="name">{t("Nome")}</Label>
              <Input
                id="name"
                value={form.name}
                onChange={(e) => patch({ name: e.target.value })}
                disabled={disabled}
                maxLength={120}
                aria-invalid={!!validation.name}
              />
              {validation.name ? (
                <p className="text-xs text-destructive">{validation.name}</p>
              ) : null}
            </div>
            <div className="space-y-1">
              <Label htmlFor="description">{t("Descrição")}</Label>
              <Textarea
                id="description"
                value={form.description}
                onChange={(e) => patch({ description: e.target.value })}
                disabled={disabled}
                rows={2}
                maxLength={2000}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="priority">{t("Ordem de preferência (0 a 1000)")}</Label>
              <Input
                id="priority"
                type="number"
                min={0}
                max={1000}
                step={1}
                value={form.priority}
                onChange={(e) => patch({ priority: Number(e.target.value) })}
                disabled={disabled}
                aria-invalid={!!validation.priority}
              />
              {validation.priority ? (
                <p className="text-xs text-destructive">{validation.priority}</p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {t(
                  "Quando mais de um agente puder atender a mesma conversa, o de número maior tenta primeiro. Se você só tem um agente, pode deixar como está.",
                )}
              </p>
            </div>
          </Card>

          {/* Provider + credential + model */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("A inteligência que ele usa")}</h3>
            <div className="space-y-1">
              <Label htmlFor="provider">{t("Empresa de inteligência artificial")}</Label>
              <Select
                value={valorDaOpcao}
                onValueChange={(v) => escolherOpcaoDeIA(v)}
                disabled={disabled}
              >
                <SelectTrigger id="provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {/*
                    SÓ a chave do plano e os provedores que a empresa CONECTOU em
                    Configurações › IA › "Usar minha própria chave de IA (avançado)"
                    (credencial ativa e validada). Provedor sem chave conectada não
                    aparece — a lista antiga oferecia sete empresas, e escolher uma
                    sem chave só terminava em "chave inválida" na hora de publicar.
                  */}
                  {opcoesDeIA.map((o) => (
                    <SelectItem key={o.valor} value={o.valor}>
                      {t(o.rotulo)}
                    </SelectItem>
                  ))}
                  {parNaoPermitido ? (
                    <SelectItem value={VALOR_DO_PAR_NAO_PERMITIDO} disabled>
                      {PROVEDORES.find((p) => p.id === form.provider)?.rotulo ?? form.provider} —{" "}
                      {t(AVISO_DO_PAR_NAO_PERMITIDO)}
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
              {valorDaOpcao === VALOR_DA_OPCAO_DO_PLANO ? (
                <p className="text-xs text-muted-foreground">{t(AJUDA_DA_CHAVE_DO_PLANO)}</p>
              ) : null}
              {parNaoPermitido ? (
                <p className="text-xs text-destructive">
                  {(PROVEDORES.find((p) => p.id === form.provider)?.rotulo ?? form.provider) + " — "}
                  {t(AVISO_DO_PAR_NAO_PERMITIDO)}
                </p>
              ) : null}
            </div>

            <ModelPicker
              provider={form.provider}
              value={form.model}
              onChange={(modelId) => patch({ model: modelId })}
              disabled={disabled}
              id="model"
              restritoAoPlano={naChaveDaInstalacao}
              preselecionarPadrao
            />
            {validation.model ? (
              <p className="text-xs text-destructive">{validation.model}</p>
            ) : null}

            {/* A chave do plano não tem o que escolher; o seletor só aparece para a chave da própria
                empresa (e, com uma credencial só, serve para ver qual está valendo). */}
            {valorDaOpcao !== VALOR_DA_OPCAO_DO_PLANO && !parNaoPermitido ? (
              <CredentialPicker
                provider={form.provider}
                credentials={props.credentials}
                value={form.credential_id}
                onChange={(id) => patch({ credential_id: id })}
                disabled={disabled}
                id="credential_id"
                instalacaoTemChave={false}
              />
            ) : null}
            {valorDaOpcao === VALOR_DA_OPCAO_DO_PLANO ? (
              <p className="text-xs text-muted-foreground">
                <Link
                  href="/app/ai/credentials"
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  {t("Usar minha própria chave de IA (avançado)")}
                </Link>
              </p>
            ) : null}
            {validation.provider ? (
              <p className="text-xs text-destructive">{validation.provider}</p>
            ) : null}
            {validation.credential_id ? (
              <p className="text-xs text-destructive">{validation.credential_id}</p>
            ) : null}
            {cred && credSt && credSt !== "validated" ? (
              <p className="text-xs text-warning-fg">
                {t("Credencial selecionada está com status")} {t(STATUS_LABEL[credSt])}
                {t(". Publish bloqueado até validar.")}
              </p>
            ) : null}
          </Card>

          {/* WhatsApp session */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Por qual número ele atende")}</h3>
            {props.routerMembership && (
              <div className="flex items-start gap-2 rounded-md bg-accent-soft p-3 text-xs text-text-muted">
                <Info className="mt-0.5 shrink-0" aria-hidden />
                <p>
                  {t("Este agente é acionado pelo roteador")}{" "}
                  <Link
                    href={`/app/ai/routers/${props.routerMembership.routerId}`}
                    className="font-medium underline underline-offset-2"
                  >
                    «{props.routerMembership.routerName}»
                  </Link>{" "}
                  {t("— a publicação usa o canal do roteador, sem número próprio neste especialista.")}
                </p>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="channel_session_id">{t("Número conectado")}</Label>
              <Select
                value={form.channel_session_id || undefined}
                onValueChange={(v) => patch({ channel_session_id: v })}
                disabled={disabled}
              >
                <SelectTrigger id="channel_session_id">
                  <SelectValue placeholder={t("Selecione um número")} />
                </SelectTrigger>
                <SelectContent>
                  {props.channelSessions.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {/*
                        O estado vinha CRU daqui — a opção lia "org_2dd5e6ea ·
                        STARTING", juntando o identificador interno da sessão com
                        o enum em inglês do banco. O nome agora nunca é o
                        identificador (ver `nomeDoCanal`), e o estado passa pela
                        mesma tradução que a tela de Conexões usa.
                      */}
                      {s.display_name}
                      {s.phone_number ? ` · ${s.phone_number}` : ""} ·{" "}
                      {rotuloDoEstadoDoCanal(s.status, t)}
                    </SelectItem>
                  ))}
                  {props.channelSessions.length === 0 ? (
                    <SelectItem value="__none__" disabled>
                      {t("Nenhum número conectado")}
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
              {avisoSemNumero}
              {caminhoParaConexoes}
            </div>
          </Card>

          {/* Limits */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Freios de segurança")}</h3>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="max_steps">{t("Ações por atendimento (1 a 25)")}</Label>
                <Input
                  id="max_steps"
                  type="number"
                  min={1}
                  max={25}
                  value={form.max_steps}
                  onChange={(e) => patch({ max_steps: Number(e.target.value) })}
                  disabled={disabled}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="token_budget">{t("Volume de texto por atendimento")}</Label>
                <Input
                  id="token_budget"
                  type="number"
                  min={1000}
                  max={500000}
                  step={1000}
                  value={form.token_budget}
                  onChange={(e) => patch({ token_budget: Number(e.target.value) })}
                  disabled={disabled}
                />
              </div>
              {/* Teto em centavos de dólar: só faz sentido com chave própria. Na chave da instalação o freio é o saldo de tokens do plano; o valor salvo segue intacto. */}
              {!naChaveDaInstalacao && (
              <div className="space-y-1">
                <Label htmlFor="cost_budget_cents">{t("Custo máximo por atendimento (centavos)")}</Label>
                <Input
                  id="cost_budget_cents"
                  type="number"
                  min={1}
                  max={10000}
                  value={form.cost_budget_cents}
                  onChange={(e) => patch({ cost_budget_cents: Number(e.target.value) })}
                  disabled={disabled}
                />
              </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="history_message_window">{t("Mensagens anteriores que ele lê")}</Label>
                <Input
                  id="history_message_window"
                  type="number"
                  min={0}
                  max={200}
                  value={form.history_message_window}
                  onChange={(e) =>
                    patch({ history_message_window: Number(e.target.value) })
                  }
                  disabled={disabled}
                />
              </div>
              <div className="col-span-2 space-y-1">
                <Label htmlFor="history_token_window">{t("Tamanho máximo desse histórico")}</Label>
                <Input
                  id="history_token_window"
                  type="number"
                  min={0}
                  max={50000}
                  step={500}
                  value={form.history_token_window}
                  onChange={(e) =>
                    patch({ history_token_window: Number(e.target.value) })
                  }
                  disabled={disabled}
                />
              </div>
              <div className="col-span-2 space-y-1">
                <Label htmlFor="inbound_debounce_ms">
                  {t("Esperar antes de responder (segundos)")}
                </Label>
                <Input
                  id="inbound_debounce_ms"
                  type="number"
                  min={0}
                  max={60}
                  step={1}
                  placeholder={t("Vazio = padrão da instalação")}
                  value={
                    form.inbound_debounce_ms === null
                      ? ""
                      : String(Math.round(form.inbound_debounce_ms / 1000))
                  }
                  onChange={(e) => {
                    const raw = e.target.value;
                    // Vazio = usa a env da instalação (campo null). A UI fala em
                    // SEGUNDOS; o banco e o worker falam em ms (conversão aqui,
                    // num ponto só). Teto de 60s no campo espelha o do worker.
                    patch({
                      inbound_debounce_ms:
                        raw === ""
                          ? null
                          : Math.round(Math.max(0, Math.min(60, Number(raw))) * 1000),
                    });
                  }}
                  disabled={disabled}
                />
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Mensagens do mesmo contato dentro desse tempo viram uma resposta só. Vazio usa a janela padrão da instalação (máximo 60 segundos).",
                  )}
                </p>
              </div>
              <div className="col-span-2 space-y-1">
                <Label htmlFor="reply_min_interval_ms">
                  {t("Pausa entre uma resposta e a próxima (segundos)")}
                </Label>
                <Input
                  id="reply_min_interval_ms"
                  type="number"
                  min={0}
                  max={600}
                  step={1}
                  placeholder={t("Vazio = sem pausa")}
                  value={
                    form.reply_min_interval_ms === null
                      ? ""
                      : String(Math.round(form.reply_min_interval_ms / 1000))
                  }
                  onChange={(e) => {
                    const raw = e.target.value;
                    // Vazio = sem pausa (campo null). A UI fala em SEGUNDOS; o
                    // banco e o worker falam em ms (conversão aqui, num ponto só).
                    // Teto de 600s no campo espelha o da validação e do worker.
                    patch({
                      reply_min_interval_ms:
                        raw === ""
                          ? null
                          : Math.round(Math.max(0, Math.min(600, Number(raw))) * 1000),
                    });
                  }}
                  disabled={disabled}
                />
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Depois que a IA responde uma conversa, ela só responde de novo depois desse tempo. O que o cliente escrever nesse meio-tempo é respondido junto. Vazio ou 0 = sem pausa (máximo 600 segundos).",
                  )}
                </p>
              </div>
            </div>
          </Card>
        </div>

        {/* COLUMN 2 */}
        <div className="space-y-4">
          {cartaoDoPrompt(t("As instruções dele"))}

          {/* Estilo de resposta (split de mensagens — Onda 4) */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Estilo de resposta")}</h3>
            <div className="flex items-center gap-2">
              <Switch
                id="split_messages"
                checked={form.split_messages}
                onCheckedChange={(v) => patch({ split_messages: v })}
                disabled={disabled}
              />
              <Label htmlFor="split_messages">
                {t("Responder em várias mensagens curtas (como uma pessoa digita)")}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                "Em vez de um bloco único, a resposta sai em bolhas separadas, espaçadas pelo mesmo ritmo anti-banimento do envio. O agente também é instruído a escrever em parágrafos curtos.",
              )}
            </p>
            {form.split_messages ? (
              <div className="space-y-1">
                <Label htmlFor="split_max_chars">{t("Tamanho máximo por bolha (80–4000)")}</Label>
                <Input
                  id="split_max_chars"
                  type="number"
                  min={80}
                  max={4000}
                  step={20}
                  value={form.split_max_chars}
                  onChange={(e) => patch({ split_max_chars: Number(e.target.value) })}
                  disabled={disabled}
                  aria-invalid={!!validation.split_max_chars}
                />
                {validation.split_max_chars ? (
                  <p className="text-xs text-destructive">{validation.split_max_chars}</p>
                ) : null}
              </div>
            ) : null}
          </Card>

          {/* Voz (plano de voz, Fase 7) */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Responder falando")}</h3>
            <div className="flex items-center gap-2">
              <Switch
                id="voz_enabled"
                checked={form.voz_enabled}
                onCheckedChange={(v) => patch({ voz_enabled: v })}
                disabled={disabled}
              />
              <Label htmlFor="voz_enabled">{t("Enviar nota de voz, não só texto")}</Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                "Precisa de uma credencial do ElevenLabs cadastrada e de uma voz escolhida em Agente de IA → Provedores. Sem os dois, o agente continua respondendo em texto — ligar aqui não quebra nada.",
              )}
            </p>
            {form.voz_enabled ? (
              <div className="space-y-1">
                <Label htmlFor="voz_quando">{t("Quando falar")}</Label>
                <Select
                  value={form.voz_quando}
                  onValueChange={(v) => patch({ voz_quando: v as FormState["voz_quando"] })}
                  disabled={disabled}
                >
                  <SelectTrigger id="voz_quando">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="espelhar">
                      {t("Só quando o cliente mandar áudio")}
                    </SelectItem>
                    <SelectItem value="sempre">{t("Sempre")}</SelectItem>
                    <SelectItem value="nunca">
                      {t("Nunca (desligado, sem apagar a configuração)")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </Card>

          {/* A voz DESTE agente (#4228): grava em `ai_agents.config.voz_voice_id`,
              por isso só em edição — como o limiar de sentimento logo abaixo. */}
          {isEdit && (
            <VozDoAgente
              agentId={props.agent.id}
              inicial={(props.agent.config ?? {}).voz_voice_id}
              disabled={disabled}
            />
          )}

          {/* Capacidades */}
          <Card className="space-y-2 p-4">
            <h3 className="text-sm font-medium">{t("O que o agente pode fazer")}</h3>
            <p className="text-xs text-muted-foreground">
              {t(
                "Ligue por jornada de trabalho. O agente só consegue fazer o que estiver ligado aqui — e o que estiver ligado, ele fará sozinho durante o atendimento.",
              )}
            </p>
            <ToolPicker
              value={form.tool_ids}
              onChange={(ids) => patch({ tool_ids: ids })}
              disabled={disabled}
            />
            {validation.tool_ids ? (
              <p className="text-xs text-destructive">{validation.tool_ids}</p>
            ) : null}
          </Card>

          {/* O acervo que este assistente consulta (0181) */}
          <BasesDoAgente
            materiais={materiais}
            value={form.knowledge_source_ids}
            onChange={(ids) => patch({ knowledge_source_ids: ids })}
            agentId={isEdit && !readOnly ? props.agent.id : undefined}
            consultaObrigatoriaInicial={
              props.mode === "edit" ? (props.agent.config ?? {}).consultar_base_sempre : undefined
            }
            disabled={disabled}
          />

          {/* Triggers */}
          <Card className="space-y-2 p-4">
            <h3 className="text-sm font-medium">{t("Quando ele entra em ação")}</h3>
            <TriggerEditor
              value={form.trigger_config}
              onChange={(v) => patch({ trigger_config: v })}
              disabled={disabled}
              organizationTimezone={props.organizationTimezone}
              funis={props.funis}
              horarioPublicadoIgnorado={
                props.mode === "edit" && publicadaIgnoraOHorario(props.published?.trigger_config)
              }
            />
          </Card>

          {/* Documentos do cliente (migration 1323) */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Arquivos que o cliente envia")}</h3>
            <div className="flex items-center gap-2">
              <Switch
                id="document_reading_enabled"
                checked={form.document_reading_enabled}
                onCheckedChange={(v) => patch({ document_reading_enabled: v })}
                disabled={disabled}
              />
              <Label htmlFor="document_reading_enabled">{t("Ler PDF e documentos que o cliente envia")}</Label>
            </div>
            <p className="text-xs text-muted-foreground">{t(AJUDA_DA_LEITURA_DE_DOCUMENTOS)}</p>
          </Card>

          {/* Handoff */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Passar para uma pessoa")}</h3>
            <div className="flex items-center gap-2">
              <Switch
                id="handoff_tool_enabled"
                checked={form.handoff_tool_enabled}
                onCheckedChange={(v) => patch({ handoff_tool_enabled: v })}
                disabled={disabled}
              />
              <Label htmlFor="handoff_tool_enabled">
                {t("Deixar o agente chamar uma pessoa quando perceber que não é caso dele")}
              </Label>
            </div>
            {/* A chave por ASSUNTO JURÍDICO (#2097, #2156): irmã da de cima,
                mas com efeito diferente — ela NÃO remove a ferramenta, só troca
                a descrição que mandava passar em "questão jurídica". Por isso
                ela fica DESABILITADA quando a de cima está desligada: sem a
                ferramenta não há descrição nenhuma para trocar. Só admin mexe
                (toda escrita de versão exige admin), e o pedido explícito de
                pessoa continua passando dos dois lados. */}
            <div className="flex items-center gap-2">
              <Switch
                id="handoff_legal_enabled"
                checked={form.handoff_legal_enabled}
                onCheckedChange={(v) => patch({ handoff_legal_enabled: v })}
                disabled={disabled || !form.handoff_tool_enabled}
              />
              <Label
                htmlFor="handoff_legal_enabled"
                className={form.handoff_tool_enabled ? undefined : "text-muted-foreground"}
              >
                {t(
                  "Passar para uma pessoa quando o cliente falar de assunto jurídico (Procon, advogado, processo)",
                )}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                "Desligue se assunto jurídico é o trabalho normal deste agente. Quem pede para falar com uma pessoa continua sendo passado.",
              )}
            </p>
            <HandoffKeywordsInput
              value={form.handoff_keywords}
              onChange={(v) => patch({ handoff_keywords: v })}
              disabled={disabled}
            />
          </Card>

          {/* O OUTRO caminho para uma pessoa: o clima fechado
              (`ai.sentiment_alert`, em `workers/ai-sentiment-worker.ts`).
              Mesma chave que o worker já lia, agora com porta pública — issue
              #2209. Grava em `ai_agents.config.sentiment_threshold`, por isso
              só em edição, como o cartão dos comandos do celular. */}
          {isEdit && (
            <LimiarDeSentimento
              agentId={props.agent.id}
              inicial={(props.agent.config ?? {}).sentiment_threshold}
              disabled={disabled}
            />
          )}

          {/* Casos humanos */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Pedir ajuda sem sair da conversa")}</h3>
            <div className="flex items-center gap-2">
              <Switch
                id="cases_enabled"
                checked={form.cases_enabled}
                onCheckedChange={(v) => patch({ cases_enabled: v })}
                disabled={disabled}
              />
              <Label htmlFor="cases_enabled">
                {t("Deixar o agente pedir uma tarefa a alguém e seguir conversando")}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                "Diferente de passar a conversa: aqui o agente continua atendendo. Quando esbarra em algo que só uma pessoa resolve — aprovar um desconto, por exemplo — ele abre um pedido interno e retoma assim que for respondido.",
              )}
            </p>
          </Card>

          {/* Propostas comerciais */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Propostas comerciais")}</h3>
            <div className="flex items-center gap-2">
              <Switch
                id="proposal_ai_draft_enabled"
                checked={form.proposal_ai_draft_enabled}
                onCheckedChange={(v) => patch({ proposal_ai_draft_enabled: v })}
                disabled={disabled}
              />
              <Label htmlFor="proposal_ai_draft_enabled">
                {t("Deixar o agente rascunhar uma proposta quando o cliente pedir orçamento")}
              </Label>
            </div>
          </Card>

          {/* Follow-up */}
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Follow-up")}</h3>
            <p className="text-xs text-muted-foreground">
              {t(
                "Retomar sozinho quem parou de responder, para o interessado não sumir sem ninguém perceber.",
              )}
            </p>
            <div className="flex items-center gap-2">
              <Switch
                id="callback_enabled"
                checked={form.followup.callback_enabled}
                onCheckedChange={(v) =>
                  patch({ followup: { ...form.followup, callback_enabled: v } })
                }
                disabled={disabled}
              />
              <Label htmlFor="callback_enabled">
                {t("Permitir que o agente marque novos retornos por conta própria")}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                "Desligar impede novos retornos prometidos pelo agente. Os fluxos configurados abaixo e a consulta ou o cancelamento de retornos existentes continuam disponíveis.",
              )}
            </p>
            <div className="flex items-center gap-2">
              <Switch
                id="followup_enabled"
                checked={form.followup.enabled}
                onCheckedChange={(v) =>
                  patch({ followup: { ...form.followup, enabled: v } })
                }
                disabled={disabled}
              />
              <Label htmlFor="followup_enabled">
                {t("Habilitar gatilhos automáticos de follow-up")}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                "Os fluxos abaixo só entram em ação para um cliente se este agente estiver publicado com follow-up habilitado.",
              )}
            </p>
            <FollowupWindowEditor
              value={form.followup.send_window ?? null}
              onChange={(send_window) =>
                patch({ followup: { ...form.followup, send_window } })
              }
              disabled={disabled || !form.followup.enabled}
            />
            <FollowupFlowPicker
              value={form.followup.flow_pointer_ids}
              onChange={(ids) =>
                patch({ followup: { ...form.followup, flow_pointer_ids: ids } })
              }
              disabled={disabled}
            />
          </Card>

          {/* Comandos pelo celular (`#on`/`#off`, C-076). Salva em
              `ai_agents.config.aceita_comandos_celular`. */}
          {isEdit && (
            <ComandosDoCelular
              agentId={props.agent.id}
              inicial={(props.agent.config ?? {}).aceita_comandos_celular}
              disabled={disabled}
            />
          )}

          {/* Servidor MCP externo no atendimento (#2147). Só admin vê e
              grava; salva em `ai_agents.config.mcp_externo_no_atendimento`.
              A ESCOLHA das ferramentas do servidor (#3586) vai para o
              `tool_ids` da versão, pelo mesmo salvar do resto do formulário —
              por isso o cartão recebe o valor e o setter do formulário, como o
              `ToolPicker` acima. */}
          {isEdit && !readOnly && modoAvancado && (
            <ServidorExternoNoAtendimento
              agentId={props.agent.id}
              inicial={(props.agent.config ?? {}).mcp_externo_no_atendimento}
              toolIds={form.tool_ids}
              onChangeToolIds={(ids) => patch({ tool_ids: ids })}
              disabled={disabled}
            />
          )}

          {/* Servidores MCP DO AGENTE (migration 9095): N servidores, cada um
              com o seu modo de autenticação — inclusive OAuth em que cada
              cliente autoriza a própria conta. A escolha das ferramentas vai
              para o `tool_ids` da versão, pelo mesmo salvar do formulário.
              Módulo opcional desligado de fábrica (doc 252). */}
          {isEdit && !readOnly && modoAvancado && props.mcpPorAgente === true && (
            <ServidoresMcpDoAgente
              agentId={props.agent.id}
              toolIds={form.tool_ids}
              onChangeToolIds={(ids) => patch({ tool_ids: ids })}
              disabled={disabled}
            />
          )}
        </div>
      </div>
      ) : null}

      {/* Publish dialog */}
      {isEdit && props.draft ? (
        <PublishConfirmDialog
          open={confirmOpen}
          onOpenChange={abrirOuFecharCaixa}
          draft={props.draft}
          published={props.published}
          ultimaNoAr={props.ultimaNoAr}
          onConfirm={handlePublish}
          isPending={publishing}
          itens={itensDaCaixa}
          rascunhoMudou={rascunhoMudou}
          rascunhoChegando={atualizando}
        />
      ) : null}
    </div>
  );
}
