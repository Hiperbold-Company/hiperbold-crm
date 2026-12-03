/**
 * `crm_close_conversation` — o agente de IA encerra a conversa RESOLVIDA.
 *
 * Decisão do dono do produto (02/12/2026): o agente pode fechar a conversa que
 * ele mesmo resolveu. Pausar, retomar e REABRIR continuam só com pessoas — por
 * isso este arquivo não tem irmãs. No repositório oficial a ferramenta existe
 * (#4517) mas recusa o agente; aqui ela é SÓ do agente, e o resto da regra é a
 * do botão Encerrar da tela, pela MESMA função (`fecharAtendimentoDaConversa`).
 *
 * O ALVO NÃO É ARGUMENTO. A conversa vem de `ctx.conversaDoTurno` e o cliente de
 * `ctx.contatoDoTurno`, que só o runtime injeta (`lib/ai/runtime/tools.ts`);
 * fora de um turno de conversa (rota HTTP, MCP externo por chave de API) a
 * ferramenta recusa. Uma chave de API não fecha conversa por aqui: a rota de
 * fechamento da tela também não aceita chave.
 *
 * RECUSAS, antes de qualquer escrita:
 *  - conversa com PESSOA responsável ou contato travado em atendimento humano:
 *    a mesma régua do envio (`iaVetadaNoEnvio`, "a IA não age depois que uma
 *    pessoa assume"), sem a exceção do próprio turno — fechar o que acabou de
 *    ser transferido nunca é o gesto certo;
 *  - caso aberto para a equipe (`agent_cases` aguardando pessoa ou cliente): a
 *    tela não bloqueia, mas o agente não encerra o que espera alguém. Decisão
 *    deste porte, registrada aqui;
 *  - já encerrada: não escreve nada e diz que já estava.
 *
 * O que NÃO faz: não devolve ao automático (`devolver_ao_automatico` é escolha
 * de pessoa na tela) e não mexe na reabertura — a próxima mensagem do cliente
 * reabre pela regra que já existe.
 */
import { z } from "zod";

import { iaVetadaNoEnvio } from "@/lib/agent-engine/agent/human-handoff";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { colunasDeAtorNoAudit } from "@/lib/audit/ator";
import { fecharAtendimentoDaConversa } from "@/lib/inbox/fechar-conversa";

import type { McpToolDefinition } from "../types";

const ENCERRADAS: ReadonlySet<string> = new Set(["closed", "resolved", "archived"]);
const CASO_ABERTO = ["awaiting_human", "awaiting_lead"] as const;

/**
 * O motivo é uma LISTA FECHADA de códigos: vai para a auditoria, e texto livre do modelo ali
 * seria conteúdo da conversa (dado do cliente) num registro que a anonimização não alcança.
 */
export const MOTIVOS_DE_FECHAMENTO = ["resolvido", "cliente_agradeceu", "sem_resposta", "outro"] as const;
export type MotivoDeFechamento = (typeof MOTIVOS_DE_FECHAMENTO)[number];

/** Rótulo para a tela (chave pt-BR do dicionário; traduzido nas 5 línguas). */
export const ROTULO_DO_MOTIVO_DE_FECHAMENTO: Readonly<Record<MotivoDeFechamento, string>> = {
  resolvido: "Assunto resolvido",
  cliente_agradeceu: "Cliente agradeceu e encerrou",
  sem_resposta: "Cliente parou de responder",
  outro: "Outro motivo",
};

const fecharShape = {
  motivo: z
    .enum(MOTIVOS_DE_FECHAMENTO)
    .describe(
      "Por que a conversa está encerrada: resolvido (o assunto foi resolvido), cliente_agradeceu (o cliente " +
        "agradeceu e se despediu), sem_resposta (o cliente parou de responder) ou outro.",
    ),
};

/**
 * A recusa no formato que a execução de uma confirmação aprovada reconhece
 * (`codigoDaRecusa`, `permitido: false`), mantendo `encerrada`/`motivo`/`mensagem`.
 */
function recusa(motivo: string, mensagem: string) {
  return { permitido: false as const, encerrada: false, motivo, mensagem };
}

type LinhaDaConversa = {
  id: string;
  contact_id: string | null;
  status: string;
  service_revision: number;
  assignee_kind: string | null;
  assigned_to_user_id: string | null;
};

const COLUNAS_DA_CONVERSA = "id, organization_id, contact_id, status, service_revision, assignee_kind, assigned_to_user_id";

export const crmCloseConversation: McpToolDefinition<typeof fecharShape> = {
  name: "crm_close_conversation",
  description:
    "Encerra ESTA conversa quando o assunto do cliente foi resolvido — a mesma ação do botão Encerrar da tela. " +
    "Mande antes a sua última mensagem (a despedida) e só depois encerre. Não encerre se o cliente ainda " +
    "espera algo, se você prometeu retorno ou se uma pessoa da equipe está cuidando da conversa: nesses casos " +
    "a chamada é recusada. Se o cliente voltar a escrever, a conversa reabre sozinha. Só o retorno " +
    "`encerrada: true` permite dizer que o atendimento foi encerrado.",
  inputSchema: fecharShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  // Só o código da lista fechada chega à auditoria; qualquer outra coisa vira marcador.
  redigirParaAuditoria: (args) => ({
    motivo: (MOTIVOS_DE_FECHAMENTO as readonly unknown[]).includes(args.motivo) ? args.motivo : "[redigido]",
  }),
  handler: async (input, ctx) => {
    const contato = ctx.contatoDoTurno;
    const conversa = ctx.conversaDoTurno;
    // O schema já fecha a lista; a conferência aqui é para o caminho que não passa pelo schema
    // (confirmação aprovada, chamada direta): texto livre nunca chega à auditoria.
    if (!(MOTIVOS_DE_FECHAMENTO as readonly string[]).includes(input.motivo)) {
      return recusa("motivo_invalido", `use um destes motivos: ${MOTIVOS_DE_FECHAMENTO.join(", ")}.`);
    }
    if (!contato || !conversa) {
      return recusa("sem_conversa", "esta ferramenta só encerra a conversa em atendimento, durante a conversa com o cliente.");
    }

    const lerConversa = async (): Promise<LinhaDaConversa | null | "erro"> => {
      const { data, error } = await ctx.supabase
        .from("conversations")
        .select(COLUNAS_DA_CONVERSA)
        .eq("organization_id", ctx.organizationId)
        .eq("id", conversa)
        .maybeSingle();
      return error ? "erro" : ((data as LinhaDaConversa | null) ?? null);
    };
    const pessoaCuida = async (l: LinhaDaConversa): Promise<boolean> =>
      l.assignee_kind === "user" ||
      l.assigned_to_user_id !== null ||
      (await iaVetadaNoEnvio(getRequestPool(), ctx.organizationId, contato, conversa));

    const lida = await lerConversa();
    if (lida === "erro") return recusa("indisponivel", "não consegui ler a conversa agora; não diga que encerrou.");
    const linha = lida;
    if (!linha || linha.contact_id?.toLowerCase() !== contato.toLowerCase()) {
      return recusa("fora_da_conversa", "esta conversa não é a do cliente com quem você está falando; nada foi encerrado.");
    }
    if (ENCERRADAS.has(linha.status)) {
      return { encerrada: true, ja_estava_encerrada: true, mensagem: "a conversa já estava encerrada." };
    }

    let vetada: boolean;
    try {
      vetada = await pessoaCuida(linha);
    } catch {
      return recusa("indisponivel", "não consegui conferir quem cuida da conversa agora; não diga que encerrou.");
    }
    if (vetada) {
      return recusa(
        "pessoa_cuidando",
        "uma pessoa da equipe está cuidando desta conversa (ou o cliente pediu atendimento humano): quem encerra é ela. Não encerre e não diga que encerrou.",
      );
    }

    const casos = await ctx.supabase
      .from("agent_cases")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("conversation_id", conversa)
      .in("status", [...CASO_ABERTO])
      .limit(1);
    if (casos.error) return recusa("indisponivel", "não consegui conferir os casos desta conversa agora; não diga que encerrou.");
    if ((casos.data ?? []).length > 0) {
      return recusa(
        "caso_aberto",
        "há um caso aberto esperando a equipe ou o cliente nesta conversa: ela não pode ser encerrada agora. Siga a conversa.",
      );
    }

    // ── A RECONFERÊNCIA, logo antes de fechar ──────────────────────────────
    // "Assumir" não sobe `service_revision`, então o CAS do fechamento não pega
    // uma pessoa que assumiu entre as conferências acima e o RPC (e fechar não
    // se desfaz). Relê a conversa e as travas AGORA, e a revisão esperada sai
    // desta mesma leitura. Fica uma janela mínima (esta leitura → o RPC) que só
    // uma migration fecha de verdade (o RPC aceitar o dono esperado); débito.
    const agora = await lerConversa();
    if (agora === "erro" || agora === null) {
      return recusa("indisponivel", "não consegui reconferir a conversa agora; não diga que encerrou.");
    }
    if (agora.contact_id?.toLowerCase() !== contato.toLowerCase()) {
      return recusa("fora_da_conversa", "esta conversa não é a do cliente com quem você está falando; nada foi encerrado.");
    }
    if (ENCERRADAS.has(agora.status)) {
      return { encerrada: true, ja_estava_encerrada: true, mensagem: "a conversa já estava encerrada." };
    }
    let vetadaAgora: boolean;
    try {
      vetadaAgora = await pessoaCuida(agora);
    } catch {
      return recusa("indisponivel", "não consegui conferir quem cuida da conversa agora; não diga que encerrou.");
    }
    if (vetadaAgora) {
      return recusa(
        "pessoa_cuidando",
        "uma pessoa da equipe acabou de assumir esta conversa: quem encerra é ela. Não encerre e não diga que encerrou.",
      );
    }

    const agenteId = ctx.actor.type === "ai_agent" ? (ctx.actor.agent_id ?? ctx.actor.id) : null;
    const fechamento = await fecharAtendimentoDaConversa(ctx.supabase, {
      organizationId: ctx.organizationId,
      conversationId: conversa,
      expectedRevision: agora.service_revision,
      requestId: ctx.requestId,
      autoria: {
        actorUserId: null,
        actorApiTokenId: colunasDeAtorNoAudit(ctx.actor).actorApiTokenId,
        metadata: {
          actor_type: ctx.actor.type,
          actor_id: ctx.actor.id,
          ...(agenteId ? { agent_id: agenteId } : {}),
          origem: "crm_close_conversation",
          motivo: input.motivo,
        },
      },
    });
    if (!fechamento.ok) {
      return fechamento.motivo === "conflito"
        ? recusa("conversa_mudou", "a conversa mudou enquanto você decidia (chegou mensagem ou alguém mexeu); não encerre agora.")
        : recusa("indisponivel", "não consegui encerrar agora; não diga que encerrou.");
    }
    return { encerrada: true, conversa: { id: fechamento.conversa.id, status: fechamento.conversa.status } };
  },
};
