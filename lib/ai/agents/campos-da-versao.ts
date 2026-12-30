/**
 * TODA COLUNA DE `ai_agent_versions` TEM DECISÃO: ou é CONTEÚDO (muda o que o
 * agente faz) e aparece na caixa de publicar com o rótulo do formulário, ou está
 * em `FORA_DA_COMPARACAO` com o motivo escrito.
 *
 * Publicar só troca o ponteiro (`fn_publish_ai_agent_version`): a linha inteira
 * passa a valer. Por isso a lista sai das COLUNAS, e não do formulário. A mesma
 * lista alimenta a impressão conferida pelo servidor (`impressao-da-versao.ts`):
 * o que a pessoa vê e o que é conferido não têm como se separar.
 *
 * Coluna nova sem decisão não compila (`Record<CampoDaVersao, …>`) e reprova em
 * `lib/ai/agents/campos-da-versao.test.ts`, que lê o `baseline.sql`.
 */
import type { Database } from "@/lib/database.types";

type LinhaDoBanco = Database["public"]["Tables"]["ai_agent_versions"]["Row"];

/** Identidade e ciclo de vida da linha: nada disto muda o que o agente faz. */
export const FORA_DA_COMPARACAO = {
  id: "identidade da linha",
  organization_id: "a empresa dona, igual nas duas versões",
  agent_id: "o agente, igual nas duas versões",
  version_number: "aparece no título da caixa",
  status: "estado da linha; é o próprio publicar que o muda",
  published_at: "data da publicação; é o próprio publicar que a grava",
  superseded_at: "data em que deixou de valer",
  created_at: "data de criação",
  created_by: "quem criou",
  provisioning_origin: "de onde a versão nasceu (onboarding ou legado); o motor não a lê",
} as const satisfies Partial<Record<keyof LinhaDoBanco, string>>;

export type CampoDaVersao = Exclude<keyof LinhaDoBanco, keyof typeof FORA_DA_COMPARACAO>;

/** O conteúdo de uma versão, como qualquer leitura a traz. */
export type ConteudoDaVersao = { [C in CampoDaVersao]?: unknown };

/** O rótulo que o campo tem no formulário do agente; chave do dicionário. */
export const ROTULO_DO_CAMPO: Record<CampoDaVersao, string> = {
  system_prompt: "Instruções",
  provider: "Empresa",
  model: "Modelo",
  credential_id: "Chave de acesso",
  channel_session_id: "Número conectado",
  tool_ids: "O que o agente pode fazer",
  knowledge_source_ids: "Materiais que ele consulta",
  pipeline_ids: "Funis",
  trigger_config: "Quando ele entra em ação",
  followup: "Follow-up",
  handoff_tool_enabled: "Deixar o agente chamar uma pessoa quando perceber que não é caso dele",
  handoff_legal_enabled:
    "Passar para uma pessoa quando o cliente falar de assunto jurídico (Procon, advogado, processo)",
  handoff_keywords: "Palavras que chamam uma pessoa na hora",
  cases_enabled: "Deixar o agente pedir uma tarefa a alguém e seguir conversando",
  proposal_ai_draft_enabled: "Deixar o agente rascunhar uma proposta quando o cliente pedir orçamento",
  split_messages: "Responder em várias mensagens curtas (como uma pessoa digita)",
  split_max_chars: "Tamanho máximo por bolha (80–4000)",
  voz_enabled: "Enviar nota de voz, não só texto",
  voz_quando: "Quando falar",
  multimodal_input: "Ver as imagens e os arquivos que o cliente envia",
  document_reading_enabled: "Ler PDF e documentos que o cliente envia",
  video_frames_enabled: "Analisar as cenas dos vídeos que o cliente envia",
  operator_enabled: "Deixar o agente organizar o sistema depois de cada conversa",
  operator_model: "A inteligência que ele usa para organizar",
  operator_tool_ids: "O que ele pode mexer no sistema",
  inbound_debounce_ms: "Esperar antes de responder (segundos)",
  reply_min_interval_ms: "Pausa entre uma resposta e a próxima (segundos)",
  max_steps: "Ações por atendimento (1 a 25)",
  token_budget: "Volume de texto por atendimento",
  cost_budget_cents: "Limite de custo por atendimento",
  history_message_window: "Mensagens anteriores que ele lê",
  history_token_window: "Tamanho máximo desse histórico",
};

export const CAMPOS_DA_VERSAO = Object.keys(ROTULO_DO_CAMPO) as CampoDaVersao[];

/** O `select` do conteúdo: é sobre ele que a impressão é calculada. */
export const COLUNAS_DO_CONTEUDO = CAMPOS_DA_VERSAO.join(", ");

/**
 * O `select` da linha inteira, para quem devolve a versão E calcula a impressão.
 * Sai das mesmas listas: a leitura da tela e a conferência do servidor não têm
 * como pedir colunas diferentes (faltar uma recusaria toda publicação).
 */
export const COLUNAS_DA_VERSAO = [...Object.keys(FORA_DA_COMPARACAO), ...CAMPOS_DA_VERSAO].join(", ");

/**
 * O conteúdo de uma versão NOVA: herda da origem toda coluna que o pedido não
 * informou, e o que ele informou vale, inclusive `false` e `null`. Só `undefined`
 * (ou a chave ausente) é "não informou". Sem valor em lugar nenhum, a coluna fica
 * fora do INSERT e vale o padrão do banco.
 *
 * Percorre `CAMPOS_DA_VERSAO`: coluna nova entra sozinha em toda cópia.
 */
export function conteudoDaVersaoNova(
  origem: ConteudoDaVersao | null,
  pedido: ConteudoDaVersao = {},
): Record<string, unknown> {
  return Object.fromEntries(
    CAMPOS_DA_VERSAO.map((campo) => [
      campo,
      pedido[campo] !== undefined ? pedido[campo] : origem?.[campo],
    ]).filter(([, valor]) => valor !== undefined),
  );
}
