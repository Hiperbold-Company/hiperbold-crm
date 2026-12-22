/**
 * A IA RESPONDE O QUE FICOU SEM RESPOSTA QUANDO UMA PESSOA DEVOLVE A CONVERSA.
 *
 * Decisão do dono do produto (22/12/2026): ao receber a conversa de volta, a IA responde a
 * última mensagem do cliente se ela tem até 10 minutos e ninguém respondeu. Mais antiga: não
 * responde, e espera o cliente escrever de novo. A mensagem chegou com a pessoa no comando,
 * então o pedido de resposta dela já foi consumido sem turno: sem um pedido novo, a IA só
 * voltava a falar na mensagem seguinte.
 *
 * NÃO é um segundo caminho de resposta: emite o MESMO evento da ingestão
 * (`pedirDespachoDoAgente`), e quem decide é o drain e o turno de sempre: agente publicado,
 * `ai_opt_out`, bloqueado, allowlist, automação em curso, rajada, janela, 24 h, saldo.
 *
 * Uma resposta só: a segunda devolução seguida encontra a conversa com a IA e não chega aqui
 * (`retomada.ts`); o pedido ainda pendente da mesma mensagem não é repetido; e o que escapar
 * disso cai na rajada do drain ou na guarda `ultimaInboundJaRespondida` do turno.
 *
 * Chame DEPOIS da devolução gravada, com o client de SERVIÇO: o carimbo da mensagem e a
 * fronteira do atendimento não são da sessão. Nunca lança: a devolução já aconteceu.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { MARCA_DO_AVISO } from "@/lib/agent-engine/agent/aviso-fora-do-horario";
import { velhaDemaisParaAIa } from "@/lib/channels/entrada-reprocessada";
import { ehContatoPessoal, pedirDespachoDoAgente, type EntradaDeMensagem } from "@/lib/channels/pos-entrada";
import { lerComandoDeControle } from "@/lib/escalacao/comando-de-canal";
import { semRespostasAutomaticas } from "@/lib/escalacao/resposta-automatica-do-app";
import { ehContatoDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { parseServiceBoundary, type CurrentServiceBoundary } from "@/lib/atendimento/fronteira";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

export type DesfechoDaRespostaAoDevolver =
  | "pedida"
  | "conversa_nao_atendida_pela_ia"
  | "sem_mensagem"
  | "mensagem_antiga"
  | "ja_respondida"
  | "contato_fora_da_ia"
  | "ja_na_fila"
  | "falhou";

const ENCERRADA = new Set(["closed", "resolved", "archived"]);
/** Saídas lidas depois da mensagem do cliente: em 10 minutos, sobra. */
const SAIDAS_LIDAS = 50;
/** Mensagens do cliente lidas para achar a mais nova pelo relógio do aparelho. */
const ENTRADAS_LIDAS = 50;

interface Mensagem {
  id: string;
  body: string | null;
  sent_at: string | null;
  created_at: string;
  service_revision: number | null;
  demanda_id: string | null;
  demanda_revision: number | null;
  metadata: Record<string, unknown> | null;
}

export async function responderAoDevolver(
  /** Fábrica: sem a chave de serviço ela lança, e isso não pode desfazer a devolução. */
  servico: () => SupabaseClient,
  alvo: {
    organizationId: string;
    conversationId: string;
    requestId: string;
    /** A linha do próprio comando `#on`, que está na conversa e não é resposta ao cliente. */
    ignorarMensagemId?: string | null;
  },
): Promise<DesfechoDaRespostaAoDevolver> {
  let desfecho: DesfechoDaRespostaAoDevolver;
  try {
    desfecho = await pedirSePendente(servico(), alvo);
  } catch (err) {
    desfecho = "falhou";
    logger.warn("[responder-ao-devolver] a mensagem pendente não foi conferida", {
      organization_id: alvo.organizationId,
      conversation_id: alvo.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
  logger.info("[responder-ao-devolver] conversa devolvida à IA", {
    organization_id: alvo.organizationId,
    conversation_id: alvo.conversationId,
    desfecho,
  });
  return desfecho;
}

function lido<T>(r: { data: unknown; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

async function pedirSePendente(
  db: SupabaseClient,
  alvo: { organizationId: string; conversationId: string; requestId: string; ignorarMensagemId?: string | null },
): Promise<DesfechoDaRespostaAoDevolver> {
  const org = alvo.organizationId;
  const conversa = lido<{
    contact_id: string | null;
    channel_session_id: string | null;
    status: string | null;
    is_group: boolean | null;
    bot_silenced_until: string | null;
    updated_at: string;
  } | null>(
    await db
      .from("conversations")
      .select("contact_id, channel_session_id, status, is_group, bot_silenced_until, updated_at")
      .eq("organization_id", org)
      .eq("id", alvo.conversationId)
      .maybeSingle(),
  );
  // `updated_at` é o relógio do BANCO: a devolução acabou de gravar esta linha
  // (`trg_conversations_updated_at`).
  const agora = Date.parse(conversa?.updated_at ?? "");
  if (!conversa?.contact_id || !conversa.channel_session_id || !Number.isFinite(agora)) {
    return "conversa_nao_atendida_pela_ia";
  }
  if (conversa.is_group || ENCERRADA.has(conversa.status ?? "")) return "conversa_nao_atendida_pela_ia";
  // "Liberar" depois de uma escalação mantém o silêncio, e `infinity` não é data.
  const silencio = conversa.bot_silenced_until;
  if (silencio !== null && !(Date.parse(silencio) <= agora)) return "conversa_nao_atendida_pela_ia";

  const entradas = lido<Mensagem[] | null>(
    await db
      .from("messages")
      .select("id, body, sent_at, created_at, service_revision, demanda_id, demanda_revision, metadata")
      .eq("organization_id", org)
      .eq("conversation_id", alvo.conversationId)
      .eq("direction", "inbound")
      .not("type", "in", "(reaction,system)")
      // Histórico importado e entrada tardia não acordam a IA (`METADATA_DA_ENTRADA_TARDIA`), nem
      // escondem a mensagem de verdade por terem sido gravados depois dela.
      .or("metadata->>historico_importado.is.null,metadata->>historico_importado.neq.true")
      .order("created_at", { ascending: false })
      .limit(ENTRADAS_LIDAS),
  );
  const m = maisNova(entradas ?? []);
  if (!m) return "sem_mensagem";
  if (velhaDemaisParaAIa(m.sent_at ?? m.created_at, agora)) return "mensagem_antiga";
  if (await jaRespondida(db, org, alvo.conversationId, m, alvo.ignorarMensagemId ?? null)) return "ja_respondida";

  const admin = db as unknown as Admin;
  const entrada: EntradaDeMensagem = {
    organizationId: org,
    contactId: conversa.contact_id,
    conversationId: alvo.conversationId,
    messageId: m.id,
    channelSessionId: conversa.channel_session_id,
    texto: m.body,
    nomeDoContato: null,
    requestId: alvo.requestId,
    origem: "devolucao",
  };
  // Quem pediu para sair: o turno seria vetado no envio, depois de gastar o modelo.
  // O anonimizado também: a cadeia de envio veta sempre.
  const contato = lido<{ is_blocked: boolean | null; is_anonymized: boolean | null } | null>(
    await db
      .from("contacts")
      .select("is_blocked, is_anonymized")
      .eq("organization_id", org)
      .eq("id", conversa.contact_id)
      .maybeSingle(),
  );
  if (!contato || contato.is_blocked || contato.is_anonymized) return "contato_fora_da_ia";
  // As guardas que a ingestão faz ANTES do pedido e que o drain não repete.
  if (await ehContatoDoNumeroInterno(db, org, conversa.contact_id)) return "contato_fora_da_ia";
  if (await ehContatoPessoal(admin, entrada)) return "contato_fora_da_ia";

  // O carimbo vai ANTES da leitura dos pendentes: o drain que pegar o pedido no meio já copia
  // a fronteira de agora, em vez de nascer com a velha e morrer calado.
  if (!(await carimbarAtendimentoAtual(db, org, alvo.conversationId, m))) return "conversa_nao_atendida_pela_ia";

  // Pedido ainda por processar: o drain vai lê-lo já com a conversa devolvida.
  const pendentes = lido<unknown[] | null>(
    await db
      .from("event_log")
      .select("id")
      .eq("organization_id", org)
      .eq("entity_kind", "message")
      .eq("entity_id", m.id)
      .eq("event_type", "ai_agent.dispatch_requested")
      .eq("status", "pending")
      .limit(1),
  );
  if ((pendentes ?? []).length > 0) return "ja_na_fila";
  return (await pedirDespachoDoAgente(admin, entrada)) ? "pedida" : "falhou";
}

/** A mais nova pela mesma ordem do drain: `sent_at` (ou `created_at`), com desempate pela gravação. */
function maisNova(mensagens: Mensagem[]): Mensagem | undefined {
  const escrita = (m: Mensagem) => Date.parse(m.sent_at ?? m.created_at);
  return [...mensagens].sort(
    (a, b) => escrita(b) - escrita(a) || Date.parse(b.created_at) - Date.parse(a.created_at),
  )[0];
}

/**
 * Alguém (gente ou IA) escreveu depois da mensagem? Nos dois relógios, como em
 * `lib/channels/refazer-efeitos.ts`: a fala antiga que só entrou agora não respondeu a ela.
 * Envio que falhou não chegou; saudação do app e aviso de fora do horário não respondem.
 * O `#off`/`#on` digitado no celular é ordem para o CRM, não fala com o cliente.
 */
async function jaRespondida(
  db: SupabaseClient,
  org: string,
  conversationId: string,
  m: Mensagem,
  ignorarId: string | null,
): Promise<boolean> {
  const saidas = lido<Array<{
    id: string;
    body: string | null;
    sent_via: string | null;
    sent_at: string | null;
    metadata: Record<string, unknown> | null;
  }> | null>(
    await db
      .from("messages")
      .select("id, body, sent_via, sent_at, metadata")
      .eq("organization_id", org)
      .eq("conversation_id", conversationId)
      .eq("direction", "outbound")
      .neq("status", "failed")
      .not("type", "in", "(reaction,system)")
      .gt("created_at", m.created_at)
      .order("created_at", { ascending: true })
      .limit(SAIDAS_LIDAS),
  );
  const escritaEm = Date.parse(m.sent_at ?? m.created_at);
  return semRespostasAutomaticas(saidas ?? []).some(
    (s) =>
      s.id !== ignorarId &&
      s.metadata?.[MARCA_DO_AVISO] !== true &&
      !(s.sent_via === "external_device" && lerComandoDeControle(s.body) !== null) &&
      (s.sent_at === null || Date.parse(s.sent_at) >= escritaEm),
  );
}

/**
 * O turno nasce com a fronteira CARIMBADA NA MENSAGEM (`fn_job_service_boundary`). Se a equipe
 * mexeu na demanda enquanto atendia (próximo passo, troca de assunto), o carimbo da chegada
 * ficou velho e o turno morreria calado como `service_boundary_stale`. Quem devolve está
 * dizendo que a mensagem é DESTE atendimento: ela passa a carregar o carimbo de agora.
 *
 * `false` = não há atendimento aberto para a IA continuar.
 */
async function carimbarAtendimentoAtual(
  db: SupabaseClient,
  org: string,
  conversationId: string,
  m: Mensagem,
): Promise<boolean> {
  const bruta = lido<unknown>(
    await db.rpc("fn_service_boundary", { p_org: org, p_conversation: conversationId }),
  );
  const atual = parseServiceBoundary(bruta) as CurrentServiceBoundary | null;
  // Mensagem sem carimbo chegou antes do encerramento anterior: não é deste atendimento.
  if (!atual || atual.demanda_fechada_em || ENCERRADA.has(atual.status) || m.service_revision === null) return false;
  if (
    m.service_revision === atual.service_revision &&
    m.demanda_id === atual.demanda_id &&
    m.demanda_revision === atual.demanda_revision
  ) {
    return true;
  }
  const { error } = await db
    .from("messages")
    .update({
      service_revision: atual.service_revision,
      demanda_id: atual.demanda_id,
      demanda_revision: atual.demanda_revision,
    })
    .eq("organization_id", org)
    .eq("id", m.id);
  if (error) throw new Error(error.message);
  return true;
}
