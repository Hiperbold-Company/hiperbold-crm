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
 * Mensagem com mais de 10 minutos não ganha resposta da IA: vira aviso na Central
 * (`./entrada-reprocessada.ts`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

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
import { ehContatoDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { origemDaRedeSocial } from "@/lib/leads/nascimento-do-lead";
import { logger } from "@/lib/logger";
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
async function jaPediuResposta(db: SupabaseClient, organizationId: string, messageId: string): Promise<boolean> {
  const { data, error } = await db
    .from("event_log")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("entity_kind", "message")
    .eq("entity_id", messageId)
    .eq("event_type", "ai_agent.dispatch_requested")
    .limit(1);
  if (error) throw new Error(`event_log: ${error.message}`);
  return (data ?? []).length > 0;
}

/** `true` se alguém (gente ou IA) já escreveu nesta conversa depois da mensagem. */
async function jaRespondida(db: SupabaseClient, organizationId: string, m: Mensagem): Promise<boolean> {
  const { data, error } = await db
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("conversation_id", m.conversation_id)
    .eq("direction", "outbound")
    .gt("created_at", m.created_at)
    .limit(1);
  if (error) throw new Error(`messages: ${error.message}`);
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
  if (marca.pendentes === null && (await jaPediuResposta(db, org, m.id))) return;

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

export async function refazerEfeitosPendentes(admin: Admin, now: Date, requestId: string): Promise<ResultadoDosEfeitos> {
  const db = admin as unknown as SupabaseClient;
  const r: ResultadoDosEfeitos = { efeitos_refeitos: 0, efeitos_ainda_falhando: 0 };
  const { data, error } = await db
    .from("efeitos_da_entrada")
    .select("message_id, organization_id, pendentes, tentativas")
    .is("concluido_em", null)
    .lt("iniciado_em", new Date(now.getTime() - ESPERA_DA_MARCA_MS).toISOString())
    .lt("tentativas", MAX_TENTATIVAS_DA_MARCA)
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
      if (erroDaLeitura) throw new Error(`messages: ${erroDaLeitura.message}`);
      mensagem = lida as unknown as Mensagem | null;
      if (mensagem) await refazerDaMensagem(admin, marca, mensagem, requestId, now.getTime());
      if (!(await encerrarEfeitos(db, marca.organization_id, marca.message_id, []))) throw new Error("marca não fechada");
      seguidas = 0;
      r.efeitos_refeitos += 1;
    } catch (err) {
      seguidas += 1;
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
        await avisarClienteSemResposta(db, {
          organizationId: marca.organization_id,
          conversationId: mensagem.conversation_id,
          contactId: mensagem.contact_id,
        });
      }
    }
  }
  return r;
}

/** Abaixo disso a entrega original pode ainda estar entre o INSERT e a marca dela. */
const IDADE_MINIMA_DA_REPETIDA_MS = 20_000;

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
      .select("id, created_at, direction")
      .eq("organization_id", alvo.organizationId)
      .eq("channel_session_id", alvo.channelSessionId)
      .in("external_id", [alvo.externalId, `${alvo.externalId}~${alvo.channelSessionId}`])
      .limit(1)
      .maybeSingle();
    const m = data as { id: string; created_at: string; direction: string } | null;
    if (error || !m || m.direction !== "inbound") return;
    if (Date.now() - Date.parse(m.created_at) < IDADE_MINIMA_DA_REPETIDA_MS) return;
    // Mensagem de antes da marca existir já pediu resposta, e não pode pedir outra.
    if (await jaPediuResposta(admin, alvo.organizationId, m.id)) return;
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
 * Leva a conversa à hora de uma SAÍDA tardia, só para a frente: a mensagem mais nova que já
 * chegou ao vivo continua valendo. A IA não é pausada, porque ninguém assumiu a conversa agora.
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
