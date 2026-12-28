/**
 * O QUE MUDA ENTRE DUAS VERSÕES DE UM AGENTE, ajuste por ajuste.
 *
 * As colunas simples viram um ajuste cada; `trigger_config` e `followup`, que
 * guardam vários ajustes num campo só, são abertos chave a chave, para a caixa
 * de publicar dizer "Só atende em horário: …" e não "gatilho alterado".
 *
 * Os valores são NORMALIZADOS pela leitura do motor: o que dá no mesmo no
 * atendimento não é mudança (lista vazia × ausente, retorno sem a chave ×
 * ligado), e o que muda o atendimento aparece mesmo quando o texto gravado
 * parece igual (o horário antigo 18:00–08:00 sem grade, que o motor ignora).
 *
 * Os `Record<keyof …>` são a cerca: chave nova no schema do gatilho ou do
 * follow-up sem rótulo aqui não compila. Chave que o banco tenha e o schema não
 * conheça cai em `gatilho.outros` / `followup.outros`: aparece como "alterado".
 */
import { lerEscolhaNoEnvio } from "@/lib/agenda/escolha-no-envio";
import { lerJanelaDeAtendimento } from "@/lib/agent-engine/agent/janela-de-atendimento";
import { callbacksHabilitados } from "@/lib/followup/callback-policy";

import {
  CAMPOS_DA_VERSAO,
  ROTULO_DO_CAMPO,
  type CampoDaVersao,
  type ConteudoDaVersao,
} from "./campos-da-versao";
import { gradeDoHorario, type GradeDeHorario } from "./horario-por-dia";
import { textoEstavel } from "./mesmo-rascunho";
import { versionCreateSchema, type FollowupConfig, type TriggerConfig } from "./validation";

type ChaveDoGatilho =
  | Exclude<keyof TriggerConfig, "filters">
  | keyof TriggerConfig["filters"]
  | "notice"
  | "outros";
type ChaveDoFollowup = keyof FollowupConfig | "outros";

export const ROTULO_DO_GATILHO: Record<ChaveDoGatilho, string> = {
  events: "O que faz ele responder",
  ignore_groups: "Não responder em grupos",
  ignore_self: "Não responder às mensagens que saem do seu próprio número",
  keyword_regex: "Só responder quando a mensagem falar de algo específico (opcional)",
  include_tags: "Atender só quem tem estas tags",
  exclude_tags: "Não atender quem tem estas tags",
  include_pipeline_ids: "Atender só quem está nestes funis",
  exclude_pipeline_ids: "Não atender quem está nestes funis",
  concurrency: "Quantos atendimentos ao mesmo tempo",
  pausar_em_audio: "Passar para a equipe quando o cliente mandar áudio",
  business_hours: "Horário de atendimento",
  notice: "Mensagem fora do horário (opcional)",
  outros: "Quando ele entra em ação",
};

export const ROTULO_DO_FOLLOWUP: Record<ChaveDoFollowup, string> = {
  enabled: "Habilitar gatilhos automáticos de follow-up",
  callback_enabled: "Permitir que o agente marque novos retornos por conta própria",
  flow_pointer_ids: "Fluxos de follow-up",
  send_window: "Só enviar follow-up nestes horários",
  quando_ha_compromisso: "Follow-up para quem tem horário marcado",
  outros: "Follow-up",
};

export type Ajuste =
  | Exclude<CampoDaVersao, "trigger_config" | "followup">
  | `gatilho.${ChaveDoGatilho}`
  | `followup.${ChaveDoFollowup}`;

/** O horário que o motor obedece; `null` = atende a qualquer hora. */
export interface HorarioComparado {
  timezone: string;
  grade: GradeDeHorario;
}

export interface Mudanca {
  ajuste: Ajuste;
  antes: unknown;
  depois: unknown;
}

const AJUSTES_DE_LISTA = new Set<Ajuste>([
  "tool_ids",
  "knowledge_source_ids",
  "pipeline_ids",
  "handoff_keywords",
  "operator_tool_ids",
  "gatilho.events",
  "gatilho.include_tags",
  "gatilho.exclude_tags",
  "gatilho.include_pipeline_ids",
  "gatilho.exclude_pipeline_ids",
  "followup.flow_pointer_ids",
]);

export function ehLista(ajuste: Ajuste): boolean {
  return AJUSTES_DE_LISTA.has(ajuste);
}

type Objeto = Record<string, unknown>;

function objeto(valor: unknown): Objeto {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor) ? (valor as Objeto) : {};
}

/** Em toda lista da versão, ordem e repetição não mudam o atendimento. */
function lista(valor: unknown): string[] {
  return Array.isArray(valor) ? [...new Set(valor.map(String))].sort() : [];
}

function resto(valor: Objeto, conhecidas: readonly string[]): Objeto {
  return Object.fromEntries(Object.entries(valor).filter(([chave]) => !conhecidas.includes(chave)));
}

const DO_HORARIO = ["timezone", "start", "end", "weekdays", "horario_por_dia", "notice"];

function ajustesDoGatilho(bruto: unknown): Record<ChaveDoGatilho, unknown> {
  const gatilho = objeto(bruto);
  const filtros = objeto(gatilho.filters);
  const horario = objeto(filtros.business_hours);
  const janela = lerJanelaDeAtendimento(bruto);
  return {
    events: Array.isArray(gatilho.events) ? lista(gatilho.events) : ["message"],
    ignore_groups: filtros.ignore_groups ?? true,
    ignore_self: filtros.ignore_self ?? true,
    keyword_regex: filtros.keyword_regex || null,
    include_tags: lista(filtros.include_tags),
    exclude_tags: lista(filtros.exclude_tags),
    include_pipeline_ids: lista(filtros.include_pipeline_ids),
    exclude_pipeline_ids: lista(filtros.exclude_pipeline_ids),
    concurrency: gatilho.concurrency ?? "one_per_conversation",
    pausar_em_audio: gatilho.pausar_em_audio === true,
    business_hours: janela
      ? ({
          timezone: janela.timezone,
          grade: (janela.horarioPorDia as GradeDeHorario | undefined) ?? gradeDoHorario(janela),
        } satisfies HorarioComparado)
      : null,
    notice: horario.notice || null,
    outros: {
      ...resto(gatilho, ["events", "filters", "concurrency", "pausar_em_audio"]),
      ...resto(filtros, Object.keys(ROTULO_DO_GATILHO)),
      ...resto(horario, DO_HORARIO),
    },
  };
}

function ajustesDoFollowup(bruto: unknown): Record<ChaveDoFollowup, unknown> {
  const f = objeto(bruto);
  const janela = objeto(f.send_window);
  return {
    enabled: f.enabled ?? false,
    callback_enabled: callbacksHabilitados(f as Parameters<typeof callbacksHabilitados>[0]),
    flow_pointer_ids: lista(f.flow_pointer_ids),
    send_window: f.send_window ? { ...janela, weekdays: lista(janela.weekdays).map(Number) } : null,
    quando_ha_compromisso: lerEscolhaNoEnvio(f),
    outros: resto(f, Object.keys(ROTULO_DO_FOLLOWUP)),
  };
}

/** A versão aberta em ajustes, na ordem em que a caixa os mostra. */
export function ajustesDaVersao(versao: ConteudoDaVersao): Map<Ajuste, unknown> {
  const ajustes = new Map<Ajuste, unknown>();
  for (const campo of CAMPOS_DA_VERSAO) {
    if (campo === "trigger_config") {
      for (const [chave, valor] of Object.entries(ajustesDoGatilho(versao.trigger_config)))
        ajustes.set(`gatilho.${chave as ChaveDoGatilho}`, valor);
    } else if (campo === "followup") {
      for (const [chave, valor] of Object.entries(ajustesDoFollowup(versao.followup)))
        ajustes.set(`followup.${chave as ChaveDoFollowup}`, valor);
    } else if (versao[campo] !== undefined) {
      // `undefined` = a leitura não trouxe a coluna; não é um valor a comparar.
      ajustes.set(campo, ehLista(campo) ? lista(versao[campo]) : (versao[campo] ?? null));
    }
  }
  return ajustes;
}

export function rotuloDoAjuste(ajuste: Ajuste): string {
  if (ajuste.startsWith("gatilho.")) return ROTULO_DO_GATILHO[ajuste.slice(8) as ChaveDoGatilho];
  if (ajuste.startsWith("followup.")) return ROTULO_DO_FOLLOWUP[ajuste.slice(9) as ChaveDoFollowup];
  return ROTULO_DO_CAMPO[ajuste as CampoDaVersao];
}

/** Só o que muda o atendimento, na ordem da tela. */
export function mudancasEntre(antes: ConteudoDaVersao, depois: ConteudoDaVersao): Mudanca[] {
  const a = ajustesDaVersao(antes);
  const d = ajustesDaVersao(depois);
  return [...d.keys()]
    .map((ajuste) => ({ ajuste, antes: a.get(ajuste), depois: d.get(ajuste) }))
    .filter((m) => textoEstavel([m.antes]) !== textoEstavel([m.depois]));
}

/** O que a primeira publicação mostra além das listas: quem responde, por onde e quando. */
const ESSENCIAIS_DA_PRIMEIRA = new Set<Ajuste>([
  "system_prompt",
  "provider",
  "model",
  "credential_id",
  "channel_session_id",
  "gatilho.business_hours",
]);

/**
 * Os ajustes de fábrica: os padrões do próprio schema, mais os das duas colunas
 * que ele não conhece (padrão do banco).
 */
const DE_FABRICA: ConteudoDaVersao = {
  ...versionCreateSchema.parse({
    system_prompt: "0123456789",
    provider: "openrouter",
    model: "-",
    credential_id: null,
    channel_session_id: null,
  }),
  multimodal_input: true,
  video_frames_enabled: false,
};

/**
 * Sem versão anterior: o que entra no ar (instruções, modelo, listas) e TODO
 * ajuste fora do padrão de fábrica. `antes` é o padrão, só para dizer a direção.
 */
export function conteudoDaPrimeira(versao: ConteudoDaVersao): Mudanca[] {
  const foraDoPadrao = new Set(mudancasEntre(DE_FABRICA, versao).map((m) => m.ajuste));
  const fabrica = ajustesDaVersao(DE_FABRICA);
  return [...ajustesDaVersao(versao)]
    .filter(
      ([ajuste, valor]) =>
        foraDoPadrao.has(ajuste) ||
        ESSENCIAIS_DA_PRIMEIRA.has(ajuste) ||
        (ehLista(ajuste) && ajuste !== "gatilho.events" && (valor as string[]).length > 0),
    )
    .map(([ajuste, depois]) => ({ ajuste, antes: ehLista(ajuste) ? [] : fabrica.get(ajuste), depois }));
}
