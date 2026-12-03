/**
 * Execução da IA → frase em linguagem natural do que ela fez ("Moveu o negócio para Proposta").
 *
 * Função PURA: recebe o `ai_agent_runs.tool_calls` (jsonb) e devolve o texto, já traduzido
 * por `contexto.t`. A escolha é "efeito > leitura": uma ferramenta que mudou algo vence uma que
 * só consultou; várias ações viram a principal + "e mais N ações".
 *
 * Os valores são o texto em português, que também é a chave do dicionário de i18n (mesma
 * convenção de `lib/audit/frases.ts`). Placeholders `{etapa}`, `{quando}`, `{nome}`, `{n}` e
 * `{frase}` são trocados DEPOIS de traduzir.
 *
 * Nomes (etapa) só se resolvem pelo mapa que o chamador passa (uma consulta por página); sem o
 * nome a frase degrada para a versão sem ele, nunca inventa.
 *
 */

export interface ContextoDaFrase {
  /** Traduz a frase-modelo para o idioma da pessoa. */
  t: (texto: string) => string;
  /** id da etapa → nome, resolvido em UMA consulta pelo chamador. */
  etapas?: ReadonlyMap<string, string>;
  /** Fuso da empresa, para a data de agendamento. */
  fuso?: string;
  /** Tag BCP 47 do idioma da pessoa (`tagDeIdioma`), para a ordem da data. */
  tagDeData?: string;
}

interface Chamada {
  nome: string;
  args: Record<string, unknown>;
}

export const FRASE_SEM_FERRAMENTA = "Respondeu sem usar ferramentas";
export const FRASE_SO_CONSULTA = "Consultou informações do CRM";
export const FRASE_FERRAMENTA_DESCONHECIDA = "Usou a ferramenta {nome}";
export const FRASE_E_MAIS_UMA = "{frase} e mais {n} ação";
export const FRASE_E_MAIS_VARIAS = "{frase} e mais {n} ações";

interface Regra {
  /** Quanto maior, mais relevante quando há várias ações. */
  prioridade: number;
  frase: (a: Record<string, unknown>, c: ContextoDaFrase) => string;
}

const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** "12/12 14:00" no fuso da empresa e na ordem do idioma; `null` se a data não for válida. */
function dataCurta(v: unknown, fuso: string | undefined, tag: string | undefined): string | null {
  const s = texto(v);
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(tag ?? "pt-BR", {
      timeZone: fuso ?? "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .format(d)
      .replace(", ", " ");
  } catch {
    return null;
  }
}

function fraseDoAgendamento(a: Record<string, unknown>, c: ContextoDaFrase): string {
  const quando = dataCurta(a.starts_at, c.fuso, c.tagDeData);
  return quando ? c.t("Agendou consulta para {quando}").replace("{quando}", quando) : c.t("Agendou um atendimento");
}

/** Ferramentas com efeito que o CRM expõe ao agente, e a frase de cada uma. */
const REGRAS: Readonly<Record<string, Regra>> = {
  crm_request_human_handoff: { prioridade: 90, frase: (_a, c) => c.t("Passou para atendimento humano") },
  crm_move_lead_stage: {
    prioridade: 80,
    frase: (a, c) => {
      const id = texto(a.to_stage_id);
      const nome = id ? c.etapas?.get(id) : undefined;
      return nome ? c.t("Moveu o negócio para {etapa}").replace("{etapa}", nome) : c.t("Moveu o negócio de etapa");
    },
  },
  crm_book_appointment: { prioridade: 75, frase: fraseDoAgendamento },
  crm_find_and_book_appointment: { prioridade: 75, frase: fraseDoAgendamento },
  crm_reschedule_appointment: {
    prioridade: 74,
    frase: (a, c) => {
      const quando = dataCurta(a.new_starts_at, c.fuso, c.tagDeData);
      return quando
        ? c.t("Remarcou o atendimento para {quando}").replace("{quando}", quando)
        : c.t("Remarcou um atendimento");
    },
  },
  crm_cancel_appointment: { prioridade: 73, frase: (_a, c) => c.t("Cancelou um atendimento") },
  crm_confirm_appointment: { prioridade: 72, frase: (_a, c) => c.t("Confirmou um atendimento") },
  crm_create_lead: { prioridade: 60, frase: (_a, c) => c.t("Criou um negócio") },
  crm_update_lead: { prioridade: 55, frase: (_a, c) => c.t("Atualizou o negócio") },
  crm_assign_conversation: { prioridade: 50, frase: (_a, c) => c.t("Atribuiu a conversa a um atendente") },
  crm_schedule_followup: { prioridade: 45, frase: (_a, c) => c.t("Programou um acompanhamento") },
  crm_create_task: { prioridade: 44, frase: (_a, c) => c.t("Criou uma tarefa para a equipe") },
  crm_complete_task: { prioridade: 43, frase: (_a, c) => c.t("Concluiu uma tarefa") },
  crm_send_whatsapp_message: { prioridade: 40, frase: (_a, c) => c.t("Respondeu o cliente") },
};

const PRIORIDADE_DA_DESCONHECIDA = 10;

/** Só consulta: o nome diz. Qualquer outra coisa fora da tabela é "desconhecida", não leitura. */
const ehLeitura = (nome: string): boolean => /^crm_(get|list|find|search|consultar|read|check)(_|$)/.test(nome);

/**
 * Achata o jsonb de `ai_agent_runs.tool_calls`. Aceita as duas formas que existem:
 * passos (`[{ step, tool_calls: [{ tool_name, args }] }]`, o que `serializeSteps` grava) e a
 * lista já plana (`[{ tool_name, args }]`). Entrada fora disso vira lista vazia.
 */
export function chamadasDaExecucao(toolCalls: unknown): Chamada[] {
  if (!Array.isArray(toolCalls)) return [];
  const saida: Chamada[] = [];
  const adicionar = (c: unknown) => {
    if (typeof c !== "object" || c === null) return;
    const o = c as Record<string, unknown>;
    const nome = texto(o.tool_name) ?? texto(o.toolName);
    if (!nome) return;
    const args =
      typeof o.args === "object" && o.args !== null && !Array.isArray(o.args) ? (o.args as Record<string, unknown>) : {};
    saida.push({ nome, args });
  };
  for (const item of toolCalls) {
    if (typeof item === "object" && item !== null && Array.isArray((item as Record<string, unknown>).tool_calls)) {
      for (const c of (item as { tool_calls: unknown[] }).tool_calls) adicionar(c);
    } else {
      adicionar(item);
    }
  }
  return saida;
}

/** Os ids de etapa citados, para o chamador resolver os nomes de uma vez só. */
export function idsDeEtapaDasExecucoes(toolCalls: unknown): string[] {
  return chamadasDaExecucao(toolCalls)
    .filter((c) => c.nome === "crm_move_lead_stage")
    .map((c) => texto(c.args.to_stage_id))
    .filter((id): id is string => id !== null);
}

export function fraseDaExecucao(toolCalls: unknown, contexto: ContextoDaFrase): string {
  const chamadas = chamadasDaExecucao(toolCalls);
  if (chamadas.length === 0) return contexto.t(FRASE_SEM_FERRAMENTA);

  // Só entra na disputa o que não é leitura; as leituras só falam quando são tudo o que houve.
  const acoes = chamadas.filter((c) => Object.hasOwn(REGRAS, c.nome) || !ehLeitura(c.nome));
  if (acoes.length === 0) return contexto.t(FRASE_SO_CONSULTA);

  const prioridade = (c: Chamada) =>
    (Object.hasOwn(REGRAS, c.nome) ? REGRAS[c.nome]?.prioridade : undefined) ?? PRIORIDADE_DA_DESCONHECIDA;
  // `sort` é estável: empate fica na ordem em que aconteceu.
  const [principal] = [...acoes].sort((a, b) => prioridade(b) - prioridade(a));
  if (!principal) return contexto.t(FRASE_SO_CONSULTA);
  const regra = Object.hasOwn(REGRAS, principal.nome) ? REGRAS[principal.nome] : undefined;
  const frase = regra
    ? regra.frase(principal.args, contexto)
    : contexto.t(FRASE_FERRAMENTA_DESCONHECIDA).replace("{nome}", principal.nome);

  const outras = acoes.length - 1;
  if (outras === 0) return frase;
  return contexto
    .t(outras === 1 ? FRASE_E_MAIS_UMA : FRASE_E_MAIS_VARIAS)
    .replace("{frase}", frase)
    .replace("{n}", String(outras));
}
