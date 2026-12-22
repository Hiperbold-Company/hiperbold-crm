/**
 * O que aconteceu no follow-up, em português.
 *
 * `followup_enrollment_events` grava a história do motor em vocabulário de
 * motor: `node_advanced`, `classify_enqueued`, `wait-2`. Isso é o certo para o
 * banco e é ilegível para quem opera — e uma tela que despeja o cru não é
 * "log visível", é dump. A diferença entre as duas coisas é este arquivo.
 *
 * ⚠️ PONTO DE TROCA. O vocabulário pt-br canônico do follow-up está sendo
 * escrito em `lib/followup/vocabulario.ts` (Wave 0). Quando ele existir, as
 * tabelas daqui saem e a tradução passa a importar de lá — dois dicionários
 * divergem em uma semana, e o que diverge em silêncio é o da tela. A fronteira
 * está desenhada para essa troca: quem consome chama `descreveEvento` /
 * `resumoDoNo`, nunca lê as tabelas direto.
 *
 * ⚠️ O ALVO ANDA JUNTO COM O QUE ACONTECEU. Guardar "falhou: timeout" e
 * descartar ONDE falhou produz uma tela que parece completa e não serve para
 * diagnosticar nada. Toda descrição daqui carrega o nó (e o dossiê carrega o
 * contato) — quando o nó sumiu do grafo pinado, o id cru aparece dito como id,
 * porque um alvo feio é melhor que alvo nenhum.
 */
import {
  ACOES_DE_CRM,
  DESFECHOS_DO_INSTAGRAM,
  ENVIOS_DA_CONVERSA,
  fraseDaAcao,
  fraseDaOperacao,
  fraseDaRegraNova,
  fraseDoErro,
  fraseDoMotivoDaResposta,
  TITULOS_DO_DESFECHO_DA_RESPOSTA,
  VALIDACOES_DA_PERGUNTA,
} from "@/lib/automacoes/vocabulario";
import { fraseDaFalha } from "@/lib/channels/erro-da-plataforma";
import {
  CONDITION_FALSE_BRANCH_ID,
  CONDITION_TRUE_BRANCH_ID,
  FALLBACK_BRANCH_ID,
  NO_REPLY_BRANCH_ID,
  nodeBranches,
  type FlowEdge,
  type FlowNode,
  MOTIVO_SEM_DATA_NO_CAMPO,
  SEM_DATA_BRANCH_ID,
} from "./graph-schema";
import { ramosDoSorteioConfig } from "@/lib/automacoes/schemas";
import { fraseDaChavePresa } from "@/lib/automacoes/hosts-permitidos";
import { fraseDaEsperaAteAData, fraseDaEsperaAteODia } from "@/lib/automacoes/plano-de-tempo";
import {
  FRASE_DE_OUTROS_CASOS,
  RAMOS_RESERVADOS_EM_FRASE,
  fraseDaClasse,
  fraseDaRegraNomeada,
  fraseDaRegraSemNome,
  fraseDoRamo,
  type NomesDeValor,
} from "./vocabulario";

// ---------------------------------------------------------------------------
// Duração
// ---------------------------------------------------------------------------

/** "30 segundos", "1 minuto"... — a espera em segundos das automações. */
export function segundosLegiveis(s: number): string {
  if (s < 60) return `${s} ${s === 1 ? "segundo" : "segundos"}`;
  return duracaoLegivel(s * 1000);
}

/** "45 minutos", "4 horas", "2 dias" — arredondado para a maior unidade inteira. */
export function duracaoLegivel(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "tempo indefinido";
  const minutos = Math.round(ms / 60_000);
  if (minutos < 1) return "menos de um minuto";
  if (minutos < 60) return `${minutos} ${minutos === 1 ? "minuto" : "minutos"}`;
  const horas = minutos / 60;
  if (horas < 24) {
    const h = Number.isInteger(horas) ? horas : Math.round(horas * 10) / 10;
    return `${h} ${h === 1 ? "hora" : "horas"}`;
  }
  const dias = horas / 24;
  const d = Number.isInteger(dias) ? dias : Math.round(dias * 10) / 10;
  return `${d} ${d === 1 ? "dia" : "dias"}`;
}

// ---------------------------------------------------------------------------
// O estado do follow-up
// ---------------------------------------------------------------------------

/** O tom do marcador de estado — os mesmos nomes que `<Badge variant>` aceita. */
export type TomDoStatus = "neutral" | "success" | "warning" | "error" | "info";

/**
 * Como cada estado se chama e se pinta na tela — em um lugar só.
 *
 * A fila e o dossiê mostram o MESMO status, e a tabela vivia dentro do
 * componente da fila: a segunda tela nasceria com a segunda cópia, e a divergência
 * entre elas seria a mesma que `activity-vocabulary.ts` já pagou uma vez.
 *
 * `paused_handoff` e `paused_manual` NÃO compartilham rótulo: os dois pararam o
 * fluxo, mas um é "alguém está atendendo agora" e o outro é "alguém mandou
 * segurar". Quem lê a fila decide coisas diferentes em cada caso.
 */
const STATUS: Record<string, { rotulo: string; tom: TomDoStatus }> = {
  active: { rotulo: "Ativo", tom: "success" },
  waiting_reply: { rotulo: "Aguardando resposta", tom: "info" },
  dormente: { rotulo: "Aguardando a data do retorno", tom: "info" },
  paused_handoff: { rotulo: "Pausado (atendimento humano)", tom: "warning" },
  paused_manual: { rotulo: "Pausado por uma pessoa", tom: "warning" },
  coletando: { rotulo: "Coletando respostas do roteiro", tom: "info" },
  completed: { rotulo: "Concluído", tom: "neutral" },
  cancelled: { rotulo: "Cancelado", tom: "neutral" },
  dead: { rotulo: "Parou de tentar", tom: "error" },
  // Os três da PROMESSA (`cron_jobs`), que a fila mostra lado a lado com os
  // enrollments — o vocabulário da tela é um só, mesmo vindo de duas tabelas.
  agendada: { rotulo: "Agendada", tom: "info" },
  "concluída": { rotulo: "Concluída", tom: "neutral" },
  cancelada: { rotulo: "Cancelada", tom: "neutral" },
  // Desligada porque a empresa estava parada (scheduler: last_error=org_nao_operante).
  "não disparada": { rotulo: "Não disparada", tom: "warning" },
};

export function rotuloDoStatus(status: string, t: (texto: string) => string = (texto) => texto): string {
  return t(STATUS[status]?.rotulo ?? status);
}

export function tomDoStatus(status: string): TomDoStatus {
  return STATUS[status]?.tom ?? "neutral";
}

// ---------------------------------------------------------------------------
// Os nós do fluxo pinado
// ---------------------------------------------------------------------------

/**
 * Um nó como o dossiê o mostra.
 *
 * É de propósito uma PROJEÇÃO, não o nó inteiro: a fila é de qualquer membro
 * (`viewer`) e o `config` carrega o `prompt_hint`, que é a instrução que o dono
 * do fluxo escreveu para o agente. Editar fluxo é `manager`; mandar o config
 * cru para a tela de leitura entregaria a viewer o que ele não pode nem abrir.
 */
export interface NoDoDossie {
  id: string;
  tipo: FlowNode["type"];
  /** O nome que a pessoa deu ao nó no construtor. */
  rotulo: string;
  /** O que o nó faz, em uma linha, sem instrução de prompt. */
  resumo: string;
  /**
   * Lote 6: a espera é "até um dia e horário" ou "até a data de um campo" — o
   * `wait_started` dela diz "Esperando até <dia e hora>" em vez de "Começou a
   * esperar". Opcional: os dossiês já montados seguem iguais.
   */
  esperaAteODia?: boolean;
  /** Só na espera "até a data de um campo": a chave do campo, para dizer qual faltava ao terminar sem data. */
  campoDeData?: string;
}

const TIPO_DO_NO: Record<FlowNode["type"], string> = {
  trigger: "Início",
  wait: "Espera",
  condition: "Condição",
  ai_classify: "Interpretação da resposta",
  match_reply: "Resposta (texto)",
  repeat: "Repetição",
  collect: "Pergunta",
  skill: "Skill",
  action: "Mensagem",
  // #1540 — não é "Mensagem": é o passo que NÃO fala com o cliente.
  internal_task: "Lembrete interno",
  // #2065 — as duas ações que também não falam com o cliente.
  move_lead: "Mover no funil",
  edit_lead_tag: "Editar tag",
  end: "Fim",
  crm_action: "Ações de CRM",
  field_op: "Operação de campo",
  message: "Mensagem",
  question: "Pergunta",
  instagram_private_reply: "Responder em privado",
  instagram_public_reply: "Responder no comentário",
  instagram_check_follow: "Confere se segue",
  http_request: "Requisição HTTP",
  random_split: "Sorteio",
};

const DESFECHO: Record<string, string> = {
  converted: "converteu",
  replied: "respondeu",
  exhausted: "esgotou as tentativas",
  opted_out: "pediu para parar",
  handoff: "passou para uma pessoa",
  custom: "desfecho próprio",
};

/**
 * Em qual das duas raias o enrollment correu (`followup_enrollments.lane`).
 * Ausente significa follow-up: é o padrão de sempre e o de quem não informa.
 */
export type RaiaDoEnrollment = "followup" | "automacao";

/**
 * O que o bloco Fim grava (`converted`/`exhausted`/`custom`) é vocabulário de
 * follow-up: "converteu", "esgotou as tentativas". Uma automação não tem tentativa
 * a esgotar nem conversão a medir — chegar ao Fim é terminar. O enum no grafo não
 * muda; só a leitura dele, por raia.
 */
const DESFECHOS_DO_BLOCO_FIM = new Set(["converted", "exhausted", "custom"]);

/** O desfecho como frase curta ("terminou"), para a linha do tempo e o resumo do bloco. */
export function desfechoLegivel(outcome: string, raia: RaiaDoEnrollment = "followup"): string {
  if (raia === "automacao") {
    if (DESFECHOS_DO_BLOCO_FIM.has(outcome)) return "terminou";
    // Desfecho que não é do bloco Fim (respondeu, pediu para parar…) tem frase;
    // o que nem isso tem não vaza como palavra do enum.
    return DESFECHO[outcome] ?? "terminou";
  }
  return DESFECHO[outcome] ?? outcome;
}

/**
 * O desfecho como rótulo, para o quadro "Onde está agora". Só a automação passa
 * por aqui: o follow-up segue mostrando o que o servidor mandou.
 */
export function rotuloDoDesfechoDaAutomacao(outcome: string): string {
  if (DESFECHOS_DO_BLOCO_FIM.has(outcome)) return "Concluída";
  return DESFECHO[outcome] ?? "Concluída";
}

/**
 * O gatilho que começou a execução (lote 3), na frase "começou: …". Só o TIPO:
 * nunca o texto da mensagem, a tag ou a data (LGPD — o evento `automacao_iniciada`
 * guarda só `gatilho`, `fn_automacao_iniciar`).
 */
export const GATILHO_QUE_COMECOU = {
  message_received: "mensagem recebida",
  tag_added: "tag adicionada",
  appointment: "agendamento",
  birthday: "aniversário do contato",
  date_field: "data de um campo do negócio",
  no_reply: "contato sem resposta",
  case_opened: "caso aberto na Central",
  case_closed: "caso encerrado na Central",
  missed_call: "ligação recebida não atendida",
  instagram_comment: "comentário no Instagram",
} as const;

/** O host da URL do bloco HTTP (sem caminho, sem query): é o que o resumo e o histórico mostram. */
function hostDoModelo(url: string): string {
  try {
    return new URL(url.replace(/\{\{[^}]*\}\}/g, "x")).host || "outro sistema";
  } catch {
    return "outro sistema";
  }
}

/** O rótulo do tipo, para o cabeçalho do passo. */
export function tipoDoNo(tipo: FlowNode["type"]): string {
  return TIPO_DO_NO[tipo] ?? "Passo";
}

export function resumoDoNo(node: FlowNode, raia: RaiaDoEnrollment = "followup"): NoDoDossie {
  const base = { id: node.id, tipo: node.type, rotulo: node.label };
  switch (node.type) {
    case "trigger":
      return { ...base, resumo: "triggers" in node.config ? "onde a automação começa" : "onde o follow-up começa" };
    case "wait":
      return {
        ...base,
        resumo:
          node.config.mode === "fixed"
            ? `espera ${duracaoLegivel(node.config.duration_ms)}${node.config.ate_o_horario ? " e só termina em horário comercial" : ""}`
            : node.config.mode === "smart"
              ? `espera adaptativa, entre ${duracaoLegivel(node.config.min_ms)} e ${duracaoLegivel(node.config.max_ms)}`
              : node.config.mode === "delay"
                ? `espera ${segundosLegiveis(node.config.duration_s)}${node.config.ate_o_horario ? " e só termina em horário comercial" : ""}`
                : node.config.mode === "until_time"
                  ? `espera ${fraseDaEsperaAteODia(node.config)}${node.config.ate_o_horario ? " e só termina em horário comercial" : ""}`
                  : node.config.mode === "until_date_field"
                    ? `espera ${fraseDaEsperaAteAData(node.config)}${node.config.ate_o_horario ? " e só termina em horário comercial" : ""}`
                    : `espera o contato responder, por até ${duracaoLegivel(node.config.timeout_ms)}`,
        ...(node.config.mode === "until_time" || node.config.mode === "until_date_field" ? { esperaAteODia: true } : {}),
        ...(node.config.mode === "until_date_field" ? { campoDeData: node.config.field_key } : {}),
      };
    case "condition":
      return {
        ...base,
        resumo: `confere ${node.config.checks.length} ${node.config.checks.length === 1 ? "critério" : "critérios"} do negócio`,
      };
    case "ai_classify":
      return { ...base, resumo: `classifica a resposta em: ${node.config.classes.join(", ")}` };
    case "match_reply":
      return {
        ...base,
        resumo: `casa a resposta com: ${node.config.branches.map((b) => b.label).join(", ")}`,
      };
    case "repeat":
      return {
        ...base,
        resumo: `repete até ${node.config.max_count} voltas conforme a resposta`,
      };
    case "collect":
      return {
        ...base,
        resumo: `pergunta "${node.config.label}" (campo ${node.config.key})`,
      };
    case "skill":
      return { ...base, resumo: `puxa a skill ${node.config.skill_name}` };
    case "action":
      return {
        ...base,
        resumo:
          node.config.mode === "ai_message"
            ? "o agente escreve e envia a mensagem"
            : node.config.mode === "text"
              ? "envia um texto fixo"
              : "envia uma mensagem de modelo pronto",
      };
    case "internal_task": {
      const prazo = node.config.vence_em_dias === 0 ? "hoje" : `em ${node.config.vence_em_dias} dia(s)`;
      return { ...base, resumo: `cria a tarefa "${node.config.titulo}" para ${prazo} — sem mensagem ao cliente` };
    }
    case "move_lead":
      return { ...base, resumo: "move o card para outra etapa do funil — sem mensagem ao cliente" };
    case "edit_lead_tag":
      return {
        ...base,
        resumo: node.config.tags.length
          ? `grava a(s) tag(s) ${node.config.tags.join(", ")} no lead — sem mensagem ao cliente`
          : "grava tag no lead, ainda sem destino escolhido — sem mensagem ao cliente",
      };
    case "end":
      if (raia === "automacao") return { ...base, resumo: "termina a automação" };
      return { ...base, resumo: `encerra — ${DESFECHO[node.config.outcome] ?? node.config.outcome}` };
    case "crm_action":
      return { ...base, resumo: node.config.actions.map((a) => fraseDaAcao(a)).join("; ") };
    case "field_op":
      return { ...base, resumo: node.config.ops.map((o) => fraseDaOperacao(o)).join("; ") };
    case "message": {
      const o = node.config.options;
      return {
        ...base,
        resumo: o
          ? `envia uma mensagem com ${o.kind === "buttons" ? "botões" : "lista"}: ${o.items.map((i) => i.label).join(", ")}`
          : "envia uma mensagem",
      };
    }
    case "question":
      return { ...base, resumo: `pergunta e grava a resposta (${VALIDACOES_DA_PERGUNTA[node.config.validation]})` };
    case "instagram_private_reply":
      return { ...base, resumo: "responde o comentário no Direct de quem comentou" };
    case "instagram_public_reply":
      return { ...base, resumo: "responde em público, no próprio comentário" };
    case "instagram_check_follow":
      return { ...base, resumo: "confere se quem comentou segue o perfil" };
    case "http_request":
      return { ...base, resumo: `chama ${hostDoModelo(node.config.url)} (${node.config.method}) e guarda o que a resposta devolve` };
    case "random_split":
      return { ...base, resumo: `sorteia o caminho: ${ramosDoSorteioConfig(node.config).map((r) => `${r.peso}% por ${r.letra}`).join(", ")}` };
  }
}

/**
 * Quando este caminho é seguido — o que a pessoa lê ao escolher um ramo para pular.
 *
 * ⚠️ AS FRASES NÃO MORAM AQUI. Vieram para `lib/followup/vocabulario.ts`, que é
 * o dicionário do follow-up — este arquivo sempre declarou no cabeçalho que era
 * um PONTO DE TROCA até ele existir, e a troca é esta. O risco que ela mata é
 * concreto no grafo v2: o MESMO ramo chega como `class_match` (v1) ou como
 * `branch_id` (v2), e com dois dicionários o mesmo fluxo seria lido de dois
 * jeitos conforme a versão em que foi publicado.
 *
 * ⚠️ E O RAMO SEM NOME DEIXOU DE ECOAR O ID. A versão anterior mostrava
 * "pelo ramo b3f1", com o argumento de que um alvo feio é melhor que alvo
 * nenhum. O dono do vocabulário tem a regra oposta e é a certa aqui:
 * `branch_id` é identificador INTERNO e não pode chegar à tela. O que dava a
 * distinguibilidade continua existindo por outro campo — a lista de saídas do
 * dossiê mostra o RÓTULO DO DESTINO ao lado da frase, e é ele que separa duas
 * opções na hora de escolher por onde pular.
 */
export function rotuloDaAresta(edge: FlowEdge, origem?: FlowNode, nomes: NomesDeValor = {}): string {
  const c = edge.condition;
  if (c.type === "always") {
    // Num nó com saídas específicas, o escape não é o "caminho normal": é o que
    // sobra quando nenhuma das outras serve.
    return origem !== undefined && nodeBranches(origem).length > 1
      ? FRASE_DE_OUTROS_CASOS
      : RAMOS_RESERVADOS_EM_FRASE[FALLBACK_BRANCH_ID];
  }
  if (c.type === "cond_result") {
    return RAMOS_RESERVADOS_EM_FRASE[c.value ? CONDITION_TRUE_BRANCH_ID : CONDITION_FALSE_BRANCH_ID];
  }
  // v1: a classe é o próprio identificador do ramo.
  if (c.type === "class_match") {
    return c.value === NO_REPLY_BRANCH_ID
      ? RAMOS_RESERVADOS_EM_FRASE[NO_REPLY_BRANCH_ID]
      : fraseDaClasse(c.value);
  }

  // v2: reservado tem frase própria; declarado precisa do NÓ, porque é lá que a
  // identidade do ramo mora — e o molde depende do tipo do nó (classe da IA e
  // regra do negócio não se leem igual).
  return fraseDoRamo(c.branch_id) ?? fraseDoRamoDeclarado(origem, c.branch_id, nomes);
}

const RAMO_SEM_NOME = "por um caminho sem nome";

/** O molde certo para o ramo que o usuário declarou, escolhido pelo tipo do nó. */
function fraseDoRamoDeclarado(origem: FlowNode | undefined, branchId: string, nomes: NomesDeValor): string {
  if (!origem) return RAMO_SEM_NOME;

  if (origem.type === "ai_classify") {
    const label = origem.config.branches?.find((b) => b.id === branchId)?.label;
    return label ? fraseDaClasse(label) : RAMO_SEM_NOME;
  }

  if (origem.type === "match_reply") {
    const label = origem.config.branches.find((b) => b.id === branchId)?.label;
    return label ? `quando a resposta casa com “${label}”` : RAMO_SEM_NOME;
  }

  if (origem.type === "condition") {
    const check = origem.config.checks.find((c) => c.id === branchId);
    if (!check) return RAMO_SEM_NOME;
    // Regra batizada usa o nome que a pessoa deu; sem nome, a condição por
    // extenso — `regra-2` na tela do operador é o que o vocabulário proíbe.
    if (check.label) return fraseDaRegraNomeada(check.label);
    if ("kind" in check) return `quando ${fraseDaRegraNova(check).toLocaleLowerCase("pt-BR")}`;
    return fraseDaRegraSemNome(check.field, check.op, check.value, nomes);
  }

  return RAMO_SEM_NOME;
}

/** O nó como aparece numa frase; id cru quando ele não está mais no grafo pinado. */
export function refDoNo(nodeId: string | null, nos: Record<string, NoDoDossie>): string {
  if (!nodeId) return "sem passo associado";
  const no = nos[nodeId];
  // ⚠️ AQUI o id CRU aparece de propósito, e não contradiz a regra do ramo.
  //
  // A distinção, na formulação do dono do vocabulário (`@QAVivo`), que é melhor
  // que a que eu tinha: a pergunta não é "id na tela, sim ou não" — é se existe
  // NOME DISPONÍVEL em outro lugar. Ramo tem nome no nó, então ecoar o
  // `branch_id` é preguiça. Passo apagado do grafo não tem nome em lugar nenhum,
  // e o id vira o único gancho que sobrou.
  //
  // E ele é apresentado EXPLICITAMENTE como id, com "não existe mais neste
  // fluxo" ao lado, para ninguém o ler como nome: **id disfarçado de nome é o
  // defeito; id assumido como id, quando não há nome, é informação.**
  return no ? no.rotulo : `passo ${nodeId} (não existe mais neste fluxo)`;
}

// ---------------------------------------------------------------------------
// Os eventos
// ---------------------------------------------------------------------------

export interface EventoDeEnrollment {
  id: string;
  node_id: string | null;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface EventoLegivel {
  /** O QUE aconteceu. */
  titulo: string;
  /** O detalhe — destino, classe, prazo, erro. `null` quando não há o que dizer. */
  detalhe: string | null;
  /** ONDE aconteceu (o nó), sempre presente. */
  onde: string;
  /** Quem provocou: o motor, uma pessoa, o cliente. Decide a forma do marcador. */
  autor: "motor" | "pessoa" | "cliente";
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function quandoLegivel(iso: unknown, idioma: string): string | null {
  const s = texto(iso);
  if (!s) return null;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  return new Intl.DateTimeFormat(idioma, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(t));
}

/**
 * O passo do motor virado frase.
 *
 * O `default` NÃO devolve o `event_type` disfarçado de frase — mas também não o
 * esconde. Tipo desconhecido significa "o motor ganhou um passo que esta tela
 * ainda não aprendeu", e é exatamente aí que quem diagnostica precisa do código:
 * omitir produz uma linha que afirma menos do que se sabe. É a mesma escolha do
 * `refDoNo` acima — feio e verdadeiro ganha de bonito e mudo.
 */
export function descreveEvento(
  evento: EventoDeEnrollment,
  nos: Record<string, NoDoDossie>,
  idioma: string,
  raia: RaiaDoEnrollment = "followup",
): EventoLegivel {
  // `idioma` por PARÂMETRO, não por hook: este módulo é puro e roda também
  // fora de componente. Hook aqui quebraria em runtime, e o teste que monta
  // a função direto passaria verde.
  const onde = refDoNo(evento.node_id, nos);
  const p = evento.payload ?? {};
  const motor = { onde, autor: "motor" as const };
  const pessoa = { onde, autor: "pessoa" as const };
  const cliente = { onde, autor: "cliente" as const };

  switch (evento.event_type) {
    case "node_advanced":
      // Com `class`, o avanço É a classificação que o motor decidiu: a carência
      // do classificar venceu sem resposta. "Seguiu em frente" esconderia o porquê.
      if (texto(p.class) === SEM_DATA_BRANCH_ID) {
        return {
          titulo: "A data do campo estava vazia ou já tinha passado",
          detalhe: `foi por “Sem data” para ${refDoNo(texto(p.next_node_id), nos)}`,
          ...motor,
        };
      }
      // Sorteio: o lado que saiu. `branch` (e não `class`) porque `class` vira o
      // desfecho de classificação que as condições leem.
      if (evento.node_id && nos[evento.node_id]?.tipo === "random_split" && (texto(p.branch) === "a" || texto(p.branch) === "b")) {
        return {
          titulo: `Sorteio: caiu no caminho ${texto(p.branch)?.toUpperCase()}`,
          detalhe: `foi para ${refDoNo(texto(p.next_node_id), nos)}`,
          ...motor,
        };
      }
      if (texto(p.class) === NO_REPLY_BRANCH_ID) {
        return {
          titulo: "O cliente não respondeu dentro do prazo",
          detalhe: `foi para ${refDoNo(texto(p.next_node_id), nos)}`,
          ...motor,
        };
      }
      return { titulo: "Seguiu em frente", detalhe: `foi para ${refDoNo(texto(p.next_node_id), nos)}`, ...motor };
    case "wait_started": {
      const ate = quandoLegivel(p.next_eval_at, idioma);
      // Lote 6: "Esperando até 11 de nov., 09:00" — o dia e a hora em que volta.
      if (evento.node_id && nos[evento.node_id]?.esperaAteODia && ate) {
        return { titulo: `Esperando até ${ate}`, detalhe: null, ...motor };
      }
      const modo = texto(p.mode) === "smart" ? " (tempo escolhido pelo agente)" : "";
      return { titulo: "Começou a esperar", detalhe: ate ? `volta a olhar em ${ate}${modo}` : null, ...motor };
    }
    case "turn_enqueued":
      // O MESMO event_type serve a dois pedidos diferentes, e o `purpose` no
      // payload é o que os separa. Sem olhar para ele, o passo de PLANEJAMENTO
      // aparecia como "escrever a mensagem" — uma linha que descreve o passo
      // errado é pior que uma linha genérica, porque não parece errada.
      return texto(p.purpose) === "plan_timing"
        ? { titulo: "Pediu ao agente para planejar os tempos de espera", detalhe: null, ...motor }
        : { titulo: "Pediu ao agente para escrever a mensagem", detalhe: null, ...motor };
    case "classify_enqueued":
      return { titulo: "Pediu ao agente para interpretar a resposta", detalhe: null, ...motor };
    case "classify_waiting": {
      // Esperar NÃO é travar: o agente olhou, o cliente ainda não respondeu, e o
      // passo segue aberto até o prazo que a pessoa configurou no nó.
      const ate = quandoLegivel(p.until, idioma);
      return {
        titulo: "Esperando a resposta do cliente",
        detalhe: ate ? `se ele não responder até ${ate}, o fluxo segue sem a resposta` : null,
        ...motor,
      };
    }
    case "action_recheck": {
      const ate = quandoLegivel(p.next_eval_at, idioma);
      return {
        titulo: "Conferiu se a mensagem já tinha saído",
        detalhe: ate ? `confere de novo em ${ate}` : null,
        ...motor,
      };
    }
    case "action_deferred": {
      // Adiar NÃO é falhar, e o dossiê tem de dizer isso com todas as letras:
      // sem esta linha o operador vê o passo parado por horas e lê defeito onde
      // há obediência à janela que ele mesmo configurou.
      const ate = quandoLegivel(p.until, idioma);
      return {
        titulo: "Segurou o envio até o horário permitido",
        detalhe: ate ? `a janela estava fechada; envia em ${ate}` : "a janela estava fechada",
        ...motor,
      };
    }
    case "condition_revalidated": {
      // O operador tem de ler ISTO e não "o fluxo parou": o envio não saiu
      // porque a condição que ele desenhou deixou de valer enquanto a espera
      // corria. Sem a linha, o passo lê como defeito onde houve obediência.
      return {
        titulo: "Não enviou: a condição deixou de valer na hora do envio",
        detalhe:
          p.esperado === true
            ? "o caminho tinha sido o «Sim» e a regra agora responde «Não»"
            : "o caminho tinha sido o «Não» e a regra agora responde «Sim»",
        ...motor,
      };
    }
    case "turn_discarded": {
      // Duas origens, um event_type: a suspensão da CONTA (migration 0501) e o
      // descarte durante a PAUSA da INSCRIÇÃO (#2262). O motivo decide a frase
      // — uma linha que aponta a causa errada é pior que uma linha genérica,
      // porque não parece errada.
      if (texto(p.motivo) === "inscricao_pausada") {
        return {
          titulo: "O envio deste passo foi descartado porque a inscrição está pausada",
          detalhe: "sai num envio novo quando a inscrição for retomada",
          ...motor,
        };
      }
      // A suspensão da conta tirou o turno da fila antes de ele rodar
      // (migration 0501). Sem esta linha o dossiê mostrava um código cru logo
      // antes de um segundo "Pediu ao agente para escrever a mensagem".
      return {
        titulo: "O envio deste passo foi descartado porque a conta foi suspensa",
        detalhe: "sai num envio novo quando a conta for reativada",
        ...motor,
      };
    }
    case "held_by_return": {
      // Como o adiamento pela janela: segurar NÃO é falhar. Sem esta linha o
      // operador veria o fluxo parado por dias sem saber que ele está esperando
      // o retorno que o agente combinou com o cliente.
      const ate = quandoLegivel(p.next_eval_at, idioma);
      return {
        titulo: "Segurou o fluxo por causa de um retorno agendado",
        detalhe: ate ? `volta a andar em ${ate}, depois do retorno` : null,
        ...motor,
      };
    }
    case "action_sent":
      return { titulo: "Mensagem enviada", detalhe: null, ...motor };
    case "ai_classified":
      return {
        titulo: "O agente interpretou a resposta",
        detalhe: texto(p.class) ? `classificou como “${texto(p.class)}”` : null,
        ...motor,
      };
    case "flow_completed": {
      const desfecho = texto(p.outcome);
      const nota = texto(p.cancel_reason);
      // A espera por data de campo terminou a execução porque não havia data
      // futura e a saída "Sem data" não estava ligada: diz qual campo faltava.
      if (nota === MOTIVO_SEM_DATA_NO_CAMPO) {
        const campo = evento.node_id ? nos[evento.node_id]?.campoDeData : undefined;
        return {
          titulo: raia === "automacao" ? "Automação concluída" : "Fluxo concluído",
          detalhe: campo ? `Terminou: não havia data futura no campo “${campo}”` : "Terminou: não havia data futura no campo",
          ...motor,
        };
      }
      return {
        titulo: raia === "automacao" ? "Automação concluída" : "Fluxo concluído",
        detalhe: desfecho ? desfechoLegivel(desfecho, raia) : nota,
        ...motor,
      };
    }
    case "flow_dead":
      return { titulo: "O fluxo parou de tentar", detalhe: texto(p.reason), ...motor };
    case "node_failed":
      return { titulo: "Falhou neste passo", detalhe: texto(p.error), ...motor };
    case "move_lead_failed":
      // O card NÃO andou: o motor foi recusado ao mover (ex.: etapa de perda
      // sem motivo) e o fluxo seguiu. Sem esta linha a trilha mostrava só o
      // avanço e quem montou o fluxo lia "concluído" com o negócio aberto.
      return {
        titulo: "Não conseguiu mover o card para a etapa escolhida",
        detalhe: texto(p.error) ?? texto(p.codigo),
        ...motor,
      };
    case "waiting_for_taken_slot":
      // A espera "imune à resposta" libera a vaga do contato; outro fluxo entrou
      // nela enquanto esta dormia. Adiar NÃO é falhar — sem esta linha a trilha
      // mostrava um silêncio sem dizer que a espera era por causa de outro
      // acompanhamento.
      return {
        titulo: "Esperando o outro acompanhamento deste contato terminar",
        detalhe: "tenta de novo a cada hora, por até 7 dias",
        ...motor,
      };
    case "gave_up_taken_slot":
      // A espera pela vaga estourou o limite: o retorno foi cancelado, e o
      // cancelamento saiu na Central com aviso. A trilha repete a mesma
      // história para quem não viu o aviso.
      return {
        titulo: "Cancelado: outro acompanhamento ocupou o contato por 7 dias",
        detalhe: "esperou 7 dias pelo outro acompanhamento deste contato terminar",
        ...motor,
      };
    case "inbound_woke":
      return { titulo: "O cliente respondeu — o fluxo acordou na hora", detalhe: null, ...cliente };
    case "reactivity_replied":
      return { titulo: "Encerrado porque o cliente respondeu", detalhe: null, ...cliente };
    case "reactivity_opted_out":
      return { titulo: "Encerrado porque o cliente pediu para parar", detalhe: null, ...cliente };
    case "reactivity_handoff_cancel":
      return { titulo: "Encerrado porque uma pessoa assumiu a conversa", detalhe: null, ...pessoa };
    case "handoff_paused":
      return { titulo: "Pausado porque uma pessoa assumiu a conversa", detalhe: null, ...pessoa };
    case "handoff_resumed":
      return { titulo: "Retomado: o atendimento voltou para o agente", detalhe: null, ...motor };
    case "timing_plan_decidido": {
      const quantas = Object.keys((p.esperas as Record<string, unknown> | undefined) ?? {}).length;
      return {
        titulo: "O agente decidiu quanto esperar em cada passo",
        detalhe: quantas > 0 ? `${quantas} ${quantas === 1 ? "espera planejada" : "esperas planejadas"}` : null,
        ...motor,
      };
    }
    case "timing_plan_desistido":
      // Seguir sem plano é um FATO, não a ausência de um: cada espera cai no
      // máximo, e quem lê o dossiê precisa saber por que o fluxo ficou lento.
      return {
        titulo: "Seguiu sem o plano de tempo",
        detalhe: "o agente não respondeu a tempo; cada espera usa o máximo configurado",
        ...motor,
      };
    case "turn_skipped":
      return {titulo:"Acompanhamento encerrado sem novo envio",detalhe:texto(p.reason),...motor};
    case "cancelled_manual":
      return { titulo: "Cancelado por uma pessoa da equipe", detalhe: null, ...pessoa };
    case "replaced_by_rule":
      // `start_message_flow` com `replace_live_flow`: outra regra pôs o contato
      // num fluxo diferente. O nome da regra é o que a pessoa procura na tela.
      return {
        titulo: "Encerrado porque uma automação o colocou em outro fluxo",
        detalhe: texto(p.rule_name),
        ...motor,
      };
    case "paused_manual":
      return { titulo: "Pausado por uma pessoa da equipe", detalhe: texto(p.motivo), ...pessoa };
    case "resumed_manual": {
      const volta = quandoLegivel(p.next_eval_at, idioma);
      return { titulo: "Retomado por uma pessoa da equipe", detalhe: volta ? `volta a andar em ${volta}` : null, ...pessoa };
    }
    case "snoozed_manual": {
      const para = quandoLegivel(p.next_eval_at, idioma);
      return { titulo: "Adiado por uma pessoa da equipe", detalhe: para ? `adiado para ${para}` : null, ...pessoa };
    }
    case "skipped_manual":
      return {
        titulo: "Passo pulado por uma pessoa da equipe",
        detalhe: `seguiu para ${refDoNo(texto(p.next_node_id), nos)}`,
        ...pessoa,
      };
    // ── POR QUE ESTE CONTATO ESTÁ AQUI ────────────────────────────────────
    // As linhas de PROVENIÊNCIA são a primeira coisa que o operador procura ao
    // abrir um dossiê, e as três abaixo caíam no `default` — apareciam como
    // "Passo registrado pelo motor, código: enrolled_by_stage_change". O dado
    // existia e a tela mostrava o nome da variável.
    case "enrolled_by_stage_change":
      return {
        titulo: "Começou porque o negócio entrou numa etapa",
        detalhe: "a etapa escolhida no gatilho deste fluxo",
        ...motor,
      };
    case "enrolled_by_case_opened":
      return {
        titulo: "Começou porque o agente pediu ajuda de um humano",
        // `source` separa o caso que o agente DECIDIU abrir daquele que uma
        // trava do sistema abriu sozinha. São situações diferentes para quem
        // vai atender, e a distinção não existe em nenhum outro lugar da tela.
        detalhe:
          texto(p.source) === "guardrail_autofallback"
            ? "o caso foi aberto por uma trava de segurança, não por decisão do agente"
            : "o agente abriu um caso de atendimento",
        ...motor,
      };
    case "enrolled_by_lead_created":
      return {
        titulo: "Começou porque o negócio nasceu",
        detalhe: "o card acabou de ser criado",
        ...motor,
      };
    case "enrolled_by_inbound_after_silence":
      return {
        titulo: "Começou porque o cliente voltou a escrever",
        detalhe: "depois do tempo de silêncio escolhido no gatilho deste fluxo",
        ...motor,
      };
    case "cancelled_by_case_closed":
      return {
        titulo: "Cancelado porque o caso foi resolvido",
        detalhe: "o follow-up existia para esse caso e parou junto com ele",
        ...motor,
      };
    // ---- Automações (0986) ----
    case "automacao_iniciada": {
      const g = texto(p.gatilho);
      const porque =
        g === "lead_created"
          ? "um negócio foi criado"
          : g === "stage_entered"
            ? "o negócio entrou na etapa"
            : g === "manual"
              ? "alguém iniciou manualmente"
              : g === "started_by_automation"
                ? "outra automação a iniciou"
                : g && Object.hasOwn(GATILHO_QUE_COMECOU, g)
                  ? `começou: ${GATILHO_QUE_COMECOU[g as keyof typeof GATILHO_QUE_COMECOU]}`
                  : null;
      return {
        titulo: p.reiniciada === true ? "A automação recomeçou" : "A automação começou",
        detalhe: porque,
        ...(g === "manual" ? pessoa : motor),
      };
    }
    case "iniciada_pela_automacao": {
      // Só as CHAVES dos dados recebidos: os valores moram nas variáveis da execução (LGPD).
      const chaves = Array.isArray(p.chaves) ? (p.chaves as unknown[]).filter((k): k is string => typeof k === "string") : [];
      return {
        titulo: `Iniciada pela automação “${texto(p.automacao_nome) ?? "outra automação"}”`,
        detalhe: chaves.length > 0 ? `dados recebidos: ${chaves.map((k) => `{{param.${k}}}`).join(", ")}` : null,
        ...motor,
      };
    }
    case "trigger_ignored_running":
      return {
        titulo: "Gatilho ignorado: o contato já estava nesta automação",
        detalhe: "a execução em andamento seguiu; o novo disparo não abriu outra",
        ...motor,
      };
    case "effect_started":
      return { titulo: "Começou a executar as ações", detalhe: null, ...motor };
    case "effect_done":
      return { titulo: "Ações executadas", detalhe: detalhesDoEfeito(p), ...motor };
    case "effect_failed": {
      const d = (p.desfecho ?? {}) as { erro?: unknown };
      const erro = fraseDoErro(texto(d.erro) ?? undefined);
      const feito = detalhesDoEfeito(p);
      return { titulo: "Uma ação falhou", detalhe: feito ? `${erro} — ${feito}` : erro, ...motor };
    }
    // Desfecho da resposta do Instagram que a fila do canal levou ao fim
    // (`desfecho-da-resposta.handler.ts`). O nó é o do bloco que pediu.
    case "instagram_resposta_saiu":
    case "instagram_resposta_falhou": {
      const tipo = texto(p.tipo) === "resposta_publica" ? "resposta_publica" : "resposta_privada";
      const titulos = TITULOS_DO_DESFECHO_DA_RESPOSTA[tipo];
      const onDoBloco = texto(p.no_id) ? refDoNo(texto(p.no_id), nos) : onde;
      if (evento.event_type === "instagram_resposta_saiu") {
        return { titulo: titulos.saiu, detalhe: null, onde: onDoBloco, autor: "motor" };
      }
      return {
        titulo: titulos.falhou,
        detalhe: fraseDoMotivoDaResposta(texto(p.motivo)),
        onde: onDoBloco,
        autor: "motor",
      };
    }
    // O que o WhatsApp informou depois de aceitar o aviso (`entrega-do-aviso.ts`).
    case "aviso_entregue":
    case "aviso_nao_entregue": {
      const noDoAviso = texto(p.no_id) ? refDoNo(texto(p.no_id), nos) : onde;
      return evento.event_type === "aviso_entregue"
        ? { titulo: "Aviso entregue ao atendente no WhatsApp", detalhe: null, onde: noDoAviso, autor: "motor" }
        : {
            titulo: "O aviso não chegou ao atendente",
            detalhe: fraseDoAvisoNaoEntregue(texto(p.codigo)),
            onde: noDoAviso,
            autor: "motor",
          };
    }
    // O vínculo do negócio (#3363): a execução do roteiro passou a ter um card
    // EXPLÍCITO, e o roteiro continua nele até terminar. Sem frase, a escolha
    // aparecia como "Passo registrado pelo motor, código: roteiro_negocio" — o
    // nome da variável no lugar do fato, que é o defeito que este arquivo existe
    // para não ter.
    case "roteiro_negocio":
      return {
        titulo: "Negócio do roteiro definido",
        detalhe: "as respostas deste roteiro vão para este negócio até ele terminar",
        ...motor,
      };
    case "cancelled_by_stage_change":
      return {
        titulo: "Cancelado porque o negócio saiu da etapa",
        // Sem nome de etapa no detalhe de propósito: o payload guarda o
        // `to_stage_id`, e um uuid na tela é pior que a frase cobrindo o caso.
        detalhe: "o toque era da etapa que armou este fluxo, e o card saiu dela",
        ...motor,
      };
    default:
      return { titulo: "Passo registrado pelo motor", detalhe: `código: ${evento.event_type}`, ...motor };
  }
}

/** Na execução de ORIGEM: "Iniciou a automação “Y”" (e o que o banco respondeu). */
function fraseDoInicioDeOutra(d: Record<string, unknown>): string {
  const alvo = `“${texto(d.automacao_nome) ?? "escolhida"}”`;
  switch (texto(d.resultado)) {
    case "reiniciada":
      return `Reiniciou a automação ${alvo}`;
    case "ja_em_execucao":
      return `A automação ${alvo} já estava em execução para o contato`;
    case "duplicada":
      return `A automação ${alvo} já tinha sido iniciada por este passo`;
    default:
      return `Iniciou a automação ${alvo}`;
  }
}

/** "Chamou GET api.example.com/v1/x — respondeu 200 em 120 ms; guardou: utm_campaign". */
function fraseDaRequisicao(d: Record<string, unknown>): string {
  const host = texto(d.host);
  const caminho = texto(d.caminho);
  const destino = host ? `${host}${caminho && caminho !== "/" ? caminho : ""}` : "outro sistema";
  const metodo = texto(d.metodo);
  const chamada = `Chamou ${metodo ? `${metodo} ` : ""}${destino}`;
  const status = typeof d.status === "number" ? d.status : null;
  const duracao = typeof d.duracao_ms === "number" ? ` em ${Math.round(d.duracao_ms)} ms` : "";
  const resposta = status !== null ? ` — respondeu ${status}${duracao}` : "";
  // Chave presa ao endereço (migration 1007): diz qual chave e para onde ela pode ir.
  if (d.ok === false && texto(d.erro) === "http_host_nao_permitido") {
    const permitidos = Array.isArray(d.permitidos)
      ? (d.permitidos as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const nome = texto(d.chave);
    if (nome && permitidos.length > 0)
      return `${fraseDaChavePresa(nome, permitidos)} O bloco tentaria ${host ?? "outro endereço"}`;
  }
  // Na falha, o motivo já abre a linha do evento (`effect_failed`): aqui só o que foi chamado.
  if (d.ok === false) return `${chamada}${resposta}`;
  const campos = Array.isArray(d.campos) ? (d.campos as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const ausentes = Array.isArray(d.ausentes) ? (d.ausentes as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const guardou = campos.length > 0 ? `; guardou: ${campos.join(", ")}` : "";
  const faltou = ausentes.length > 0 ? `; não veio na resposta: ${ausentes.join(", ")}` : "";
  return `${chamada}${resposta}${guardou}${faltou}`;
}

/** Por que o aviso aceito não chegou, pelo código que a plataforma devolveu. */
function fraseDoAvisoNaoEntregue(codigo: string | null): string {
  if (!codigo) return "o WhatsApp não informou o motivo";
  return fraseDaFalha(codigo, null) ?? `o WhatsApp devolveu o erro ${codigo}`;
}

/** "Avisar atendente no WhatsApp": quantos receberam e, sem citar ninguém, por que os outros não. */
function fraseDoAvisoNoWhatsapp(d: Record<string, unknown>): string {
  const nome = ACOES_DE_CRM.notify_whatsapp;
  const lista = Array.isArray(d.resultados) ? (d.resultados as Array<Record<string, unknown>>) : [];
  if (lista.length === 0) return `${nome}: ${d.ok === false ? fraseDoErro(texto(d.erro) ?? undefined) : "feito"}`;
  const de = (resultado: string) => lista.filter((r) => r.resultado === resultado);
  const motivos = (rs: Array<Record<string, unknown>>) =>
    [...new Set(rs.map((r) => fraseDoErro(texto(r.motivo) ?? undefined)))].join("; ");
  const partes: string[] = [];
  const [enviados, pulados, falhas] = [de("enviado"), de("pulado"), de("falhou")];
  // Com referência, a entrega chega depois, em linha própria: aqui só se sabe que foi aceito.
  const aceitos = enviados.filter((r) => texto(r.aviso));
  const semRetorno = enviados.length - aceitos.length;
  if (aceitos.length > 0) partes.push(`${aceitos.length} ${aceitos.length === 1 ? "aceito" : "aceitos"} pelo WhatsApp`);
  if (semRetorno > 0) partes.push(`${semRetorno} ${semRetorno === 1 ? "enviado" : "enviados"}`);
  if (pulados.length > 0) {
    partes.push(`${pulados.length} ${pulados.length === 1 ? "pulado" : "pulados"} (${motivos(pulados)})`);
  }
  if (falhas.length > 0) {
    partes.push(`${falhas.length} ${falhas.length === 1 ? "não enviado" : "não enviados"} (${motivos(falhas)})`);
  }
  return `${nome}: ${partes.join(", ")}`;
}

/** O canal social do bloco de conversa (`detalhe.canal`), nas duas preposições do histórico. */
const CANAIS_DA_CONVERSA: Record<string, { no: string; pelo: string }> = {
  direct: { no: "no Direct", pelo: "pelo Direct" },
  messenger: { no: "no Messenger", pelo: "pelo Messenger" },
  rede_social: { no: "na rede social", pelo: "pela rede social" },
};

/** O que cada ação do bloco fez, numa linha ("Adicionar tags: ok; Criar negócio: criado"). */
function detalhesDoEfeito(p: Record<string, unknown>): string | null {
  const lista = Array.isArray(p.detalhes) ? (p.detalhes as Array<Record<string, unknown>>) : [];
  if (lista.length === 0) return null;
  return lista
    .map((d) => {
      const tipo = texto(d.tipo);
      // Bloco de conversa: o que saiu (mensagem, nova tentativa, aviso) ou a resposta registrada.
      const envio = texto(d.envio);
      if (envio) {
        const nomeDoEnvio = ENVIOS_DA_CONVERSA[envio as keyof typeof ENVIOS_DA_CONVERSA] ?? envio;
        // Rede social (Direct do comentário, Messenger ou Direct da mensagem
        // recebida): diz por onde saiu e por onde veio. WhatsApp não leva canal.
        const rotuloDoCanal = texto(d.canal) ?? "";
        const social = Object.hasOwn(CANAIS_DA_CONVERSA, rotuloDoCanal) ? CANAIS_DA_CONVERSA[rotuloDoCanal] : undefined;
        if (d.ok === false) return `${nomeDoEnvio}: ${fraseDoErro(texto(d.erro) ?? undefined)}`;
        if (envio === "resposta") {
          const escolha = texto(d.opcao_rotulo)
            ? `escolheu “${texto(d.opcao_rotulo)}”`
            : texto(d.opcao_id)
              ? "escolheu uma opção"
              : "registrada";
          if (social) return escolha === "registrada" ? `Respondeu ${social.no}` : `Respondeu ${social.no}: ${escolha}`;
          return `${nomeDoEnvio}: ${escolha}`;
        }
        return `${nomeDoEnvio}: ${social ? `enviada ${social.pelo}` : "enviada"}`;
      }
      // Blocos do Instagram: o desfecho numa frase (nunca o texto do comentário).
      if (tipo && Object.hasOwn(DESFECHOS_DO_INSTAGRAM, tipo)) {
        const frases = DESFECHOS_DO_INSTAGRAM[tipo as keyof typeof DESFECHOS_DO_INSTAGRAM] as Record<string, string>;
        if (d.ok === false) return `${frases.erro}: ${fraseDoErro(texto(d.erro) ?? undefined)}`;
        return frases[texto(d.resultado) ?? ""] ?? frases.feito ?? "feito";
      }
      // Requisição HTTP: método, host, caminho, status e o que guardou — nunca a chave nem a resposta.
      if (tipo === "http_request") return fraseDaRequisicao(d);
      if (tipo === "notify_whatsapp") return fraseDoAvisoNoWhatsapp(d);
      const nome = tipo === "field_op" ? "Campos" : tipo ? (ACOES_DE_CRM[tipo as keyof typeof ACOES_DE_CRM] ?? tipo) : "Ação";
      if (d.ok === false) return `${nome}: ${fraseDoErro(texto(d.erro) ?? undefined)}`;
      if (tipo === "start_automation") return fraseDoInicioDeOutra(d);
      if (tipo === "field_op" && Array.isArray(d.campos)) {
        // Evento novo traz o rótulo do campo; o antigo só a chave.
        const rotulos = Array.isArray(d.rotulos) && d.rotulos.length === d.campos.length ? d.rotulos : d.campos;
        return `${nome}: ${(rotulos as string[]).join(", ")}`;
      }
      const r = texto(d.resultado);
      const resultado =
        r === "criado" ? "negócio criado" : r === "ja_existia" ? "já existia" : r === "movido" ? "movido" : r === "sem_mudanca" ? "já estava assim" : r === "mantido" ? "mantido o dono atual" : "feito";
      return `${nome}: ${resultado}`;
    })
    .join("; ");
}
