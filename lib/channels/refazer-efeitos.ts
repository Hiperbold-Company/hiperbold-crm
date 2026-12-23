/**
 * REFAZ OS EFEITOS que faltaram numa mensagem recebida que JÁ está gravada.
 *
 * Um passo do cron `webhook-replay`. Lê as marcas abertas de `./efeitos-da-entrada.ts` e
 * faz só o que falta. O que impede a repetição:
 *
 *   - pedido de resposta que já existe em `event_log` para a mensagem: o despacho é o
 *     último passo com efeito para o cliente, então nada mais é refeito;
 *   - resposta já enviada na conversa depois da mensagem: ninguém pede outra;
 *   - o avanço do follow-up nunca é refeito aqui (não é idempotente; o evento
 *     `message.received` do banco já o faz);
 *   - o UPDATE de `tentativas` é condicional: duas rodadas não pegam a mesma marca.
 *
 * O pedido para sair vem ANTES do primeiro desses atalhos: ele não envia nada, e a marca pode
 * ter ficado aberta com a resposta já pedida e o "PARE" sem gravar.
 *
 * Mensagem com mais de 10 minutos não ganha resposta da IA: vira aviso na Central
 * (`./entrada-reprocessada.ts`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { avisarPedidoDeSaidaPendente } from "@/lib/channels/avisos-da-retomada";
import { ehBancoFora } from "@/lib/channels/banco-fora";
import { idsDosCanaisDesativados } from "@/lib/channels/desativado";
import { anotarPendentes, encerrarEfeitos, reivindicarEfeitos, type EfeitoPendente } from "@/lib/channels/efeitos-da-entrada";
import { velhaDemaisParaAIa } from "@/lib/channels/entrada-reprocessada";
import { avisarClienteSemResposta } from "@/lib/channels/historico/avisos-da-queda";
import { marcarConversaComMensagem } from "@/lib/channels/marcar-conversa";
import { marcaDeNaoSuportado } from "@/lib/channels/meta/webhook";
import {
  abrirDemanda,
  aplicarEfeitosDaRecuperacao,
  aplicarOptOutPendente,
  avaliarCampanha,
  ehContatoPessoal,
  guardarOrigemDaPagina,
  pedirDespachoDoAgente,
  type EntradaDaRecuperacao,
  type EntradaDeMensagem,
} from "@/lib/channels/pos-entrada";
import { pausarIaPorAtendimentoManual, type PausaPorAtendimentoManualInput } from "@/lib/escalacao/atendimento-manual";
import { ehContatoDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { origemDaRedeSocial } from "@/lib/leads/nascimento-do-lead";
import { logger } from "@/lib/logger";
import { ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";
import type { createAdminClient } from "@/lib/supabase/admin";
import { FalhaTransitoriaDeIngestao } from "@/lib/waha/falha-transitoria";

type Admin = ReturnType<typeof createAdminClient>;

/** Tempo para a entrega original terminar antes de alguém concluir que ela caiu. */
export const ESPERA_DA_MARCA_MS = 2 * 60 * 1000;
export const MAX_TENTATIVAS_DA_MARCA = 20;
const LOTE = 50;
const FALHAS_SEGUIDAS_PARA_PARAR = 3;

export interface ResultadoDosEfeitos {
  efeitos_refeitos: number;
  efeitos_ainda_falhando: number;
}

interface Marca {
  message_id: string;
  organization_id: string;
  pendentes: EfeitoPendente[] | null;
  tentativas: number;
}

interface Mensagem {
  id: string;
  conversation_id: string;
  contact_id: string | null;
  channel_session_id: string | null;
  direction: string;
  type: string | null;
  body: string | null;
  sent_at: string | null;
  created_at: string;
  metadata: Record<string, unknown> | null;
  conversations: { is_group?: boolean | null; channel?: string | null } | null;
}

const COLUNAS =
  "id, conversation_id, contact_id, channel_session_id, direction, type, body, sent_at, created_at, metadata, conversations:conversation_id(is_group, channel)";

/** `true` se o pedido de resposta desta mensagem já entrou na fila de eventos. */
export async function jaPediuResposta(db: SupabaseClient, organizationId: string, messageId: string): Promise<boolean> {
  const { data, error } = await db
    .from("event_log")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("entity_kind", "message")
    .eq("entity_id", messageId)
    .eq("event_type", "ai_agent.dispatch_requested")
    .limit(1);
  if (error) throw new FalhaTransitoriaDeIngestao("event_log", error);
  return (data ?? []).length > 0;
}

/**
 * `true` se alguém (gente ou IA) já escreveu nesta conversa depois da mensagem. Envio que falhou não chegou.
 *
 * Depois nos DOIS relógios: gravada depois (quem escreveu antes de a mensagem aparecer não a leu) e
 * escrita depois (a resposta antiga retomada após a pergunta também é gravada depois dela).
 */
export async function jaRespondida(
  db: SupabaseClient,
  organizationId: string,
  m: Pick<Mensagem, "conversation_id" | "created_at" | "sent_at">,
): Promise<boolean> {
  let consulta = db
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("conversation_id", m.conversation_id)
    .eq("direction", "outbound")
    .neq("status", "failed")
    .gt("created_at", m.created_at);
  if (m.sent_at) consulta = consulta.or(`sent_at.is.null,sent_at.gt."${new Date(m.sent_at).toISOString()}"`);
  const { data, error } = await consulta.limit(1);
  if (error) throw new FalhaTransitoriaDeIngestao("messages", error);
  return (data ?? []).length > 0;
}

/** Refaz o que falta de UMA mensagem. LANÇA se algo não pôde ser gravado. */
async function refazerDaMensagem(admin: Admin, marca: Marca, m: Mensagem, requestId: string, agora: number): Promise<void> {
  const db = admin as unknown as SupabaseClient;
  const org = marca.organization_id;
  // Grupo, reação e linha de saída nunca passam por estes efeitos.
  if (m.direction !== "inbound" || m.type === "reaction" || m.conversations?.is_group) return;
  if (!m.contact_id || !m.channel_session_id) return;

  const tipoOriginal = m.metadata?.tipo_original;
  const canal = m.conversations?.channel;
  const entrada: EntradaDeMensagem = {
    organizationId: org,
    contactId: m.contact_id,
    conversationId: m.conversation_id,
    messageId: m.id,
    channelSessionId: m.channel_session_id,
    // O aviso de tipo não suportado está em `body` para quem atende ler, e não é do cliente.
    texto: typeof tipoOriginal === "string" && m.body === marcaDeNaoSuportado(tipoOriginal) ? null : m.body,
    nomeDoContato: null,
    requestId,
    origem: "retomada",
    ...(canal ? { canal, canalDoNascimento: origemDaRedeSocial(canal) } : {}),
  };

  const falta = (e: EfeitoPendente) => marca.pendentes === null || marca.pendentes.includes(e);
  if (falta("opt_out")) await aplicarOptOutPendente(admin, entrada);
  if (!falta("despacho")) return;

  // As mesmas guardas da entrada ao vivo, e na mesma ordem.
  if (await ehContatoDoNumeroInterno(admin, org, m.contact_id)) return;
  if (await ehContatoPessoal(admin, entrada)) return;
  if ((await idsDosCanaisDesativados(db, org)).includes(m.channel_session_id)) return;
  if (await jaPediuResposta(db, org, m.id)) return;

  const tardia = m.metadata?.entrada_tardia === true || velhaDemaisParaAIa(m.sent_at ?? m.created_at, agora);
  if (tardia) {
    if (await jaRespondida(db, org, m)) return;
    await avisarClienteSemResposta(db, { organizationId: org, conversationId: m.conversation_id, contactId: m.contact_id });
    return;
  }

  if (marca.pendentes === null) {
    await guardarOrigemDaPagina(admin, entrada);
    await abrirDemanda(admin, entrada);
    await avaliarCampanha(admin, entrada);
  }
  if (await jaRespondida(db, org, m)) return;
  if (!(await pedirDespachoDoAgente(admin, entrada))) throw new Error("pedido de resposta não gravado");
}

/** O cliente pediu para sair e o contato ainda não está bloqueado? Na dúvida, sim. */
async function pedidoDeSaidaSegueAberto(db: SupabaseClient, marca: Marca, m: Mensagem): Promise<boolean> {
  if (marca.pendentes !== null && !marca.pendentes.includes("opt_out")) return false;
  if (!m.contact_id || !ehPedidoDeOptOut(m.body)) return false;
  const { data, error } = await db
    .from("contacts")
    .select("is_blocked")
    .eq("organization_id", marca.organization_id)
    .eq("id", m.contact_id)
    .maybeSingle();
  return !!error || (data as { is_blocked?: boolean | null } | null)?.is_blocked !== true;
}

export async function refazerEfeitosPendentes(admin: Admin, now: Date, requestId: string): Promise<ResultadoDosEfeitos> {
  const db = admin as unknown as SupabaseClient;
  const r: ResultadoDosEfeitos = { efeitos_refeitos: 0, efeitos_ainda_falhando: 0 };
  const { data, error } = await db
    .from("efeitos_da_entrada")
    .select("message_id, organization_id, pendentes, tentativas")
    .is("concluido_em", null)
    .lt("iniciado_em", new Date(now.getTime() - ESPERA_DA_MARCA_MS).toISOString())
    .lt("tentativas", MAX_TENTATIVAS_DA_MARCA)
    // Quem já falhou mais vai para o fim: linha ruim não segura a das outras empresas.
    .order("tentativas", { ascending: true })
    .order("iniciado_em", { ascending: true })
    .limit(LOTE);
  if (error?.code === "42P01" || error?.code === "PGRST205") return r;
  if (error) throw new Error(`efeitos_da_entrada: ${error.message}`);

  let seguidas = 0;
  for (const marca of (data ?? []) as Marca[]) {
    if (seguidas >= FALHAS_SEGUIDAS_PARA_PARAR) break;
    const { data: minha, error: erroDaTrava } = await db
      .from("efeitos_da_entrada")
      .update({ tentativas: marca.tentativas + 1 })
      .eq("organization_id", marca.organization_id)
      .eq("message_id", marca.message_id)
      .eq("tentativas", marca.tentativas)
      .is("concluido_em", null)
      .select("message_id");
    if (erroDaTrava) {
      seguidas += 1;
      r.efeitos_ainda_falhando += 1;
      continue;
    }
    if ((minha ?? []).length === 0) continue;

    let mensagem: Mensagem | null = null;
    try {
      const { data: lida, error: erroDaLeitura } = await db
        .from("messages")
        .select(COLUNAS)
        .eq("organization_id", marca.organization_id)
        .eq("id", marca.message_id)
        .maybeSingle();
      if (erroDaLeitura) throw new FalhaTransitoriaDeIngestao("messages", erroDaLeitura);
      mensagem = lida as unknown as Mensagem | null;
      if (mensagem) await refazerDaMensagem(admin, marca, mensagem, requestId, now.getTime());
      if (!(await encerrarEfeitos(db, marca.organization_id, marca.message_id, []))) throw new Error("marca não fechada");
      seguidas = 0;
      r.efeitos_refeitos += 1;
    } catch (err) {
      // Só o banco fora do ar para a rodada; a mensagem que falha sozinha não segura as outras.
      seguidas = ehBancoFora(err) ? seguidas + 1 : 0;
      r.efeitos_ainda_falhando += 1;
      const ultima = marca.tentativas + 1 >= MAX_TENTATIVAS_DA_MARCA;
      logger[ultima ? "error" : "warn"]("[efeitos] retomada falhou", {
        organization_id: marca.organization_id,
        message_id: marca.message_id,
        tentativas: marca.tentativas + 1,
        desistiu: ultima,
        detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
      });
      // Desistir calado recriaria o defeito: alguém precisa ver a conversa.
      if (ultima && mensagem?.contact_id) {
        const alvo = {
          organizationId: marca.organization_id,
          conversationId: mensagem.conversation_id,
          contactId: mensagem.contact_id,
        };
        if (await pedidoDeSaidaSegueAberto(db, marca, mensagem)) await avisarPedidoDeSaidaPendente(db, alvo);
        else await avisarClienteSemResposta(db, alvo);
      }
    }
  }
  return r;
}

/** Mensagem mais velha que isso não reabre um "PARE": o contato pode ter sido desbloqueado por alguém. */
const IDADE_MAXIMA_DO_PEDIDO_DE_SAIDA_MS = 72 * 60 * 60 * 1000;

/** Abaixo disso a entrega original pode ainda estar entre o INSERT e a marca dela. */
export const IDADE_MINIMA_DA_REPETIDA_MS = 20_000;

/**
 * A reentrega bateu no `23505`: a mensagem está gravada, mas os efeitos rodaram? Sem marca e
 * sem pedido de resposta, a primeira entrega caiu entre gravar e reivindicar. Abre a marca, e
 * a rodada seguinte do cron refaz o que falta. Nunca lança: é a segunda chance.
 */
export async function conferirEfeitosDaRepetida(
  admin: SupabaseClient,
  alvo: { organizationId: string; channelSessionId: string; externalId: string },
): Promise<void> {
  try {
    const { data, error } = await admin
      .from("messages")
      .select("id, created_at, direction, body")
      .eq("organization_id", alvo.organizationId)
      .eq("channel_session_id", alvo.channelSessionId)
      .in("external_id", [alvo.externalId, `${alvo.externalId}~${alvo.channelSessionId}`])
      .limit(1)
      .maybeSingle();
    const m = data as { id: string; created_at: string; direction: string; body: string | null } | null;
    if (error || !m || m.direction !== "inbound") return;
    const idade = Date.now() - Date.parse(m.created_at);
    if (idade < IDADE_MINIMA_DA_REPETIDA_MS) return;
    // Mensagem de antes da marca existir já pediu resposta, e não pode pedir outra. O pedido
    // para sair ainda vale: se a marca já existe, quem decide é ela (o INSERT não a reabre).
    if (await jaPediuResposta(admin, alvo.organizationId, m.id)) {
      if (idade < IDADE_MAXIMA_DO_PEDIDO_DE_SAIDA_MS && ehPedidoDeOptOut(m.body)) {
        await reivindicarEfeitos(admin, alvo.organizationId, m.id, ["opt_out"]);
      }
      return;
    }
    await reivindicarEfeitos(admin, alvo.organizationId, m.id);
  } catch (err) {
    logger.warn("[efeitos] conferência da mensagem repetida falhou", {
      organization_id: alvo.organizationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/**
 * A mensagem que entrou pelo reprocessamento com mais de 10 minutos: vale o pedido de sair, a
 * conversa vai para a hora dela sem voltar atrás, e a equipe é avisada. Nada responde sozinho.
 */
export async function aplicarEfeitosDaEntradaTardia(
  admin: SupabaseClient,
  entrada: EntradaDaRecuperacao & { messageId: string },
): Promise<void> {
  const marca = await reivindicarEfeitos(admin, entrada.organizationId, entrada.messageId);
  if (marca === "de_outro") return;
  let pendentes: EfeitoPendente[] = [];
  try {
    await aplicarOptOutPendente(admin as unknown as Admin, entrada);
  } catch (err) {
    pendentes = ["opt_out"];
    logger.warn("[efeitos] pedido de sair não gravado na entrada tardia", {
      organization_id: entrada.organizationId,
      message_id: entrada.messageId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
  const esperaResposta = await aplicarEfeitosDaRecuperacao(admin as unknown as Admin, { ...entrada, optOutJaTratado: true });
  if (esperaResposta) {
    await avisarClienteSemResposta(admin, {
      organizationId: entrada.organizationId,
      conversationId: entrada.conversationId,
      contactId: entrada.contactId,
    });
  }
  if (marca === "minha") await encerrarEfeitos(admin, entrada.organizationId, entrada.messageId, pendentes);
  else if (pendentes.length > 0 && !(await anotarPendentes(admin, entrada.organizationId, entrada.messageId, pendentes))) {
    throw new FalhaTransitoriaDeIngestao("efeitos_da_entrada", { message: "sem gravar: opt_out" });
  }
}

/**
 * Leva a conversa à hora de uma SAÍDA retomada, só para a frente: a mensagem mais nova que já
 * chegou ao vivo continua valendo, e com ela as não lidas (o carimbo de saída as zera).
 */
export async function marcarConversaTardia(
  admin: SupabaseClient,
  alvo: Parameters<typeof marcarConversaComMensagem>[1],
): Promise<void> {
  const { data } = await admin
    .from("conversations")
    .select("last_message_at")
    .eq("organization_id", alvo.organizationId)
    .eq("id", alvo.conversationId)
    .maybeSingle();
  const ultima = (data as { last_message_at?: string | null } | null)?.last_message_at;
  if (ultima && Date.parse(ultima) >= Date.parse(alvo.at)) return;
  await marcarConversaComMensagem(admin, alvo);
}

/**
 * A resposta que a equipe deu pelo celular durante a queda pausa a IA pelo prazo que SOBRA,
 * contado da hora em que ela foi escrita. Se depois disso alguém devolveu a conversa à IA, vale a
 * devolução.
 */
export async function pausarPelaSaidaRetomada(
  admin: SupabaseClient,
  alvo: Omit<PausaPorAtendimentoManualInput, "agora"> & { em: string },
): Promise<void> {
  const { em, ...pausa } = alvo;
  const { data } = await admin
    .from("conversations")
    .select("retomada_em:metadata->ia_retomada->>em, confirmada_em:metadata->ia_retomada->>confirmada_em")
    .eq("organization_id", alvo.organizationId)
    .eq("id", alvo.conversationId)
    .maybeSingle();
  const marca = data as { retomada_em?: string | null; confirmada_em?: string | null } | null;
  const depois = (instante: string | null | undefined) => !!instante && Date.parse(instante) >= Date.parse(em);
  if (depois(marca?.retomada_em) || depois(marca?.confirmada_em)) return;
  await pausarIaPorAtendimentoManual(admin, { ...pausa, agora: new Date(em) });
}
