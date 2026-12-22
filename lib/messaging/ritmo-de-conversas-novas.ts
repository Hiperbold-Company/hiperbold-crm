import type { SupabaseClient } from "@supabase/supabase-js";

import { numeroJaAquecido } from "@/lib/ai/pacing-knobs";
import { canalTemRiscoDeBanimento } from "@/lib/channels/capabilities";

/**
 * O SINAL DE RITMO PARA CONVERSAS NOVAS: avisa, nunca bloqueia.
 *
 * O que faz o WhatsApp restringir um número não é a velocidade de digitação, é o
 * volume de contatos NOVOS. O motor e as campanhas têm freio; a tela não media
 * nada. Este módulo conta e devolve um nível, e quem o lê é só a faixa da Inbox:
 * nenhum caminho de envio o consulta.
 *
 * A contagem é da CONEXÃO e lê `messages.abre_conversa`, gravada por
 * `sendMessageHandler` para toda origem (tela, token, MCP, IA e campanha). O que
 * sai digitado no aparelho não passa por lá e não entra na conta.
 *
 * As janelas são móveis (60 min e 24 h): uma rajada das 10h50 às 11h10 não pode
 * parecer duas metades inofensivas.
 */
interface LimitesDeConversasNovas {
  porHora: number;
  porDia: number;
}

/** Os degraus do oficial. O número ainda em aquecimento aguenta menos. */
const LIMITES: Record<"aquecendo" | "aquecido", LimitesDeConversasNovas> = {
  aquecendo: { porHora: 5, porDia: 20 },
  aquecido: { porHora: 15, porDia: 60 },
};
/** Avisar só no limite seria avisar tarde. */
const LIMIAR_DE_ATENCAO = 0.8;

const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;

export interface AvisoDeRitmo {
  nivel: "atencao" | "limite";
  /** A janela mais apertada; empate fica com a da hora, o sinal mais cedo. */
  janela: "hora" | "dia";
  usadas: number;
  limite: number;
  aquecendo: boolean;
}

/** A conta, pura. `null` = abaixo de 80% nas duas janelas. */
export function avaliarRitmo(p: {
  hora: number;
  dia: number;
  aquecido: boolean;
}): AvisoDeRitmo | null {
  const { porHora, porDia } = LIMITES[p.aquecido ? "aquecido" : "aquecendo"];
  const janela = p.hora / porHora >= p.dia / porDia ? "hora" : "dia";
  const [usadas, limite] = janela === "hora" ? [p.hora, porHora] : [p.dia, porDia];
  const uso = usadas / limite;
  if (uso < LIMIAR_DE_ATENCAO) return null;
  return { nivel: uso >= 1 ? "limite" : "atencao", janela, usadas, limite, aquecendo: !p.aquecido };
}

/**
 * O aviso desta conversa, ou `null` quando não há o que dizer: canal que não é
 * restringido por volume, ou conversa que não é nova. "Nova" = o cliente ainda não
 * escreveu e ela nasceu nas últimas 24 h; quem só RESPONDE um cliente não está
 * abrindo conversa.
 *
 * `admin` porque a conta é da conexão, e a RLS esconderia as conversas dos colegas.
 * Toda leitura filtra `organization_id`. Erro de leitura LANÇA: quem chama decide,
 * e a rota decide por não mostrar nada.
 */
export async function ritmoDaConversa(
  admin: SupabaseClient,
  p: { organizationId: string; conversationId: string },
  agora: Date = new Date(),
): Promise<AvisoDeRitmo | null> {
  const { data, error } = await admin
    .from("conversations")
    .select("channel_session_id, last_inbound_at, created_at, is_group, channel_sessions:channel_session_id(provider)")
    .eq("organization_id", p.organizationId)
    .eq("id", p.conversationId)
    .maybeSingle();
  if (error) throw error;
  const conversa = data as unknown as {
    channel_session_id: string | null;
    last_inbound_at: string | null;
    created_at: string;
    is_group: boolean | null;
    channel_sessions: { provider: string | null } | null;
  } | null;
  if (!conversa?.channel_session_id || conversa.is_group || conversa.last_inbound_at) return null;
  if (agora.getTime() - new Date(conversa.created_at).getTime() > DIA_MS) return null;
  if (!canalTemRiscoDeBanimento(conversa.channel_sessions?.provider)) return null;

  const sessao = conversa.channel_session_id;
  const contar = async (janelaMs: number) => {
    const { count, error: erro } = await admin
      .from("messages")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", p.organizationId)
      .eq("channel_session_id", sessao)
      .eq("abre_conversa", true)
      .gte("sent_at", new Date(agora.getTime() - janelaMs).toISOString());
    if (erro) throw erro;
    return count ?? 0;
  };
  const [hora, dia, knobs] = await Promise.all([
    contar(HORA_MS),
    contar(DIA_MS),
    admin
      .from("channel_knobs")
      .select("number_activated_at, warmup_daily_caps")
      .eq("organization_id", p.organizationId)
      .eq("channel_session_id", sessao)
      .maybeSingle(),
  ]);
  if (knobs.error) throw knobs.error;
  // A MESMA régua do teto de aquecimento do motor: sem idade declarada, aquecendo.
  const aquecido = numeroJaAquecido(knobs.data as Parameters<typeof numeroJaAquecido>[0], agora);
  return avaliarRitmo({ hora, dia, aquecido });
}

/**
 * Esta saída é a PRIMEIRA mensagem da conversa? Perguntado antes do insert.
 *
 * Falha de leitura responde `false`: um aviso que exagera é um aviso que se aprende
 * a ignorar, e o envio nunca pode parar por causa dele. Dois envios simultâneos
 * numa conversa virgem marcam os dois (uma conversa a mais na conta, aceito).
 */
export async function conversaSemMensagem(
  db: Pick<SupabaseClient, "from">,
  p: { organizationId: string; conversationId: string },
): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("messages")
      .select("id")
      .eq("organization_id", p.organizationId)
      .eq("conversation_id", p.conversationId)
      .limit(1)
      .maybeSingle();
    return !error && !data;
  } catch {
    return false;
  }
}
